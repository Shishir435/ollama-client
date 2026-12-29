import type { ImportedChat, ImportedMessage } from "@/lib/chat-import/types"
import { permitSessionVectors } from "@/lib/embeddings/message-revisions"
import { logger } from "@/lib/logger"
import { query, type SqlExecutor, withTransaction } from "@/lib/sqlite/db"

type Transaction = Pick<SqlExecutor, "query" | "run">

export const listSessionIds = async (): Promise<Set<string>> =>
  new Set((await query("SELECT id FROM sessions")).map(({ id }) => String(id)))

/**
 * Whether a message came with an imported chat rather than being written here
 * later. Only an import gives a chat a version 8 id, and it writes all of the
 * chat's messages first and without `updatedAt`, which every other insert sets.
 * A later row without one therefore marks this one too, even when edited since.
 */
export const isImportedMessage = async (messageId: number): Promise<boolean> =>
  (
    await query(
      `SELECT 1 FROM messages AS message
        WHERE message.id = ? AND substr(message.sessionId, 15, 1) = '8'
          AND EXISTS (
            SELECT 1 FROM messages
             WHERE sessionId = message.sessionId
               AND id >= message.id AND updatedAt IS NULL
          )`,
      [messageId]
    )
  ).length > 0

const ROWS_PER_STATEMENT = 500
const CHARS_PER_STATEMENT = 8_000_000

/** Split so that no single request to the database owner grows too large. */
const statementBatches = (
  messages: ImportedMessage[]
): { from: number; to: number }[] => {
  const batches: { from: number; to: number }[] = []
  let from = 0
  let chars = 0
  messages.forEach((message, index) => {
    const size = message.content.length + (message.thinking?.length ?? 0)
    if (
      index > from &&
      (index - from >= ROWS_PER_STATEMENT || chars + size > CHARS_PER_STATEMENT)
    ) {
      batches.push({ from, to: index })
      from = index
      chars = 0
    }
    chars += size
  })
  batches.push({ from, to: messages.length })
  return batches
}

const insertChat = async (
  chat: ImportedChat,
  memory: boolean,
  transaction: Transaction
): Promise<void> => {
  /**
   * Ids are handed out here instead of read back row by row, so a reply can
   * name its parent in the same statement. The sequence, not the highest row,
   * is the floor: an id once used by a deleted message is never used again.
   */
  const [row] = await transaction.query(
    "SELECT seq FROM sqlite_sequence WHERE name = 'messages'"
  )
  const firstId = Number(row?.seq ?? 0) + 1
  await transaction.run(
    `INSERT INTO sessions (id, title, currentLeafId, createdAt, updatedAt, titleSource)
     VALUES (?, ?, ?, ?, ?, 'manual')`,
    [chat.id, chat.title, firstId + chat.leaf, chat.createdAt, chat.updatedAt]
  )
  for (const { from, to } of statementBatches(chat.messages)) {
    const rows = chat.messages.slice(from, to)
    await transaction.run(
      `INSERT INTO messages (id, sessionId, role, content, model, timestamp, parentId, done, thinking)
       VALUES ${rows.map(() => "(?, ?, ?, ?, ?, ?, ?, 1, ?)").join(", ")}`,
      rows.flatMap((message, index) => [
        firstId + from + index,
        chat.id,
        message.role,
        message.content,
        message.model ?? null,
        message.timestamp,
        message.parent === null ? null : firstId + message.parent,
        message.thinking ?? null
      ])
    )
  }
  /**
   * Inserting a message queues it for embedding. A few thousand old messages
   * would keep the embedding model busy for hours, so they leave the queue
   * before it can be seen unless the user asked for them.
   */
  if (!memory)
    await transaction.run(
      "DELETE FROM message_index_jobs WHERE messageId BETWEEN ? AND ?",
      [firstId, firstId + chat.messages.length - 1]
    )
}

/**
 * Add chats that are not in the history yet and return the ids that were
 * added. Rows are only ever inserted: a chat whose id exists is left exactly
 * as it is, including anything the user wrote in it since.
 */
export const addImportedChats = async (
  chats: ImportedChat[],
  { memory }: { memory: boolean }
): Promise<Set<string>> => {
  const added = new Set<string>()
  await withTransaction(async (transaction) => {
    for (const chat of chats) {
      const existing = await transaction.query(
        "SELECT 1 FROM sessions WHERE id = ?",
        [chat.id]
      )
      if (existing.length > 0) continue
      await insertChat(chat, memory, transaction)
      added.add(chat.id)
    }
  })
  /** One deleted here earlier is still fenced off from the memory index. */
  try {
    for (const id of added) await permitSessionVectors(id)
  } catch (error) {
    logger.warn("Imported chats stay out of memory", "ImportedChats", { error })
  }
  return added
}
