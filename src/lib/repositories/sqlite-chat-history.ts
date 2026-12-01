import { AgentConversationHandoffSchema } from "@ollama-client/contracts/agent-handoff"
import {
  ChatMessageErrorSchema,
  ChatMessageMetricsSchema
} from "@ollama-client/contracts/chat"
import { TURN_OWNED_ASSISTANT_STATUSES } from "@ollama-client/contracts/turns"
import { z } from "zod"
import { vectorDb } from "@/lib/embeddings/db"
import {
  activateMessageRevision,
  fenceSessionVectors,
  permitSessionVectors,
  fenceMessageVectors,
  messageRevision
} from "@/lib/embeddings/message-revisions"
import { imageToStoredFile } from "@/lib/image-utils"
import { PERSISTENCE_LIMITS } from "@/lib/persistence/protocol"
import {
  parseStoredReplayArtifact,
  serializeReplayArtifact
} from "@/lib/providers/provider-replay"
import type { SqlExecutor } from "@/lib/sqlite/db"
import {
  flushSave,
  query,
  resetSQLiteDatabase,
  run,
  runWithMeta,
  withTransaction
} from "@/lib/sqlite/db"
import {
  CHAT_CONTEXT_SWITCHES,
  type ChatContextOverrides,
  type ChatContextSwitch,
  type ChatMessage,
  type ChatSession,
  type FileAttachment,
  type ImageAttachment,
  type Role
} from "@/types/chat"
import {
  buildFtsMatch,
  HIGHLIGHT_CLOSE,
  HIGHLIGHT_OPEN,
  highlightTerms,
  likePattern,
  MESSAGE_SCAN_WINDOW,
  needsScan,
  MESSAGE_SEARCH_DEFAULT_LIMIT,
  MESSAGE_SEARCH_MAX_LIMIT,
  type MessageSearchHit,
  parseHighlightedSnippet,
  searchTerms
} from "./message-search"
import { decodeRows } from "./row-decoder"

/**
 * SQLite-backed implementation of the chat-history persistence surface.
 *
 * The migration-time class `SQLiteChatRepository` is kept separately
 * because it has migration-specific helpers (addMessageIfNotExists,
 * addFileIfNotExists) that callers should not see at runtime. This
 * module is the *runtime* surface.
 */

type StoredMessage = ChatMessage & { sessionId: string; id?: number }
type StoredFile = FileAttachment & { sessionId: string; id?: number }

/**
 * Narrow message projection: the columns the message tree is built from.
 *
 * Decoded rather than asserted, unlike the whole-row mappers below. These three
 * values *are* the ancestry — a null id or a timestamp that is not a number
 * does not surface as a rendering glitch, it reorders siblings or detaches a
 * subtree, and the visible branch silently ends early with nothing to point at.
 * A per-field `as` on a bag of `SqlValue`s is unconditionally true and
 * unconditionally unchecked, so the first thing to notice would be the user.
 */
const MessageTreeRowSchema = z.object({
  id: z.number(),
  parentId: z
    .number()
    .nullish()
    .transform((value) => value ?? undefined),
  timestamp: z.number(),
  /**
   * A resolved permission notice: kept as a tree anchor but never shown, so
   * it must not count as a branch the user can step back to. Stepping to it
   * showed an empty conversation.
   */
  hidden: z
    .number()
    .nullish()
    .transform((value) => value === 1)
})

export type MessageTreeRow = z.infer<typeof MessageTreeRowSchema>

type RowValue = string | number | null | Uint8Array
type Row = Record<string, RowValue>

/** Force pending chat-history writes through the SQLite durability boundary. */
export const flushChatHistory = (): Promise<void> => flushSave()

const parseStringList = (raw: RowValue): string[] => {
  if (typeof raw !== "string" || raw.length === 0) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed)
      ? parsed.filter((tag): tag is string => typeof tag === "string")
      : []
  } catch {
    return []
  }
}

/**
 * The stored per-chat context switches. Unknown keys and non-boolean values
 * are dropped; text that is not a JSON object throws, so a caller that must
 * fail closed can, and `sessionFromRow` catches it to show the defaults.
 */
const parseContextOverrides = (raw: RowValue): ChatContextOverrides => {
  if (raw === undefined || raw === null || raw === "") return {}
  const parsed: unknown = JSON.parse(String(raw))
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Stored context switches are not an object")
  }
  const overrides: ChatContextOverrides = {}
  for (const key of CHAT_CONTEXT_SWITCHES) {
    const value = (parsed as Record<string, unknown>)[key]
    if (typeof value === "boolean") overrides[key] = value
  }
  return overrides
}

const serializeContextOverrides = (
  overrides: ChatContextOverrides | undefined
): string | null =>
  overrides && Object.keys(overrides).length > 0
    ? JSON.stringify(overrides)
    : null

const sessionFromRow = (row: Row): ChatSession => {
  const systemPrompt = (row.systemPrompt as string | null) ?? undefined
  const tags = parseStringList(row.tags)
  const disabledConnectorIds = parseStringList(row.disabledConnectorIds)
  let contextOverrides: ChatContextOverrides = {}
  try {
    contextOverrides = parseContextOverrides(row.contextOverrides)
  } catch {
    /** Shown the way the background treats it: every source off for this chat. */
    contextOverrides = { tabs: false, knowledge: false, web: false }
  }
  return {
    id: row.id as string,
    title: (row.title as string) ?? "",
    modelId: (row.modelId as string | null) ?? undefined,
    currentLeafId: (row.currentLeafId as number | null) ?? undefined,
    createdAt: row.createdAt as number,
    updatedAt: row.updatedAt as number,
    pinned: row.pinned === 1,
    ...(systemPrompt ? { systemPrompt } : {}),
    ...(tags.length > 0 ? { tags } : {}),
    ...(disabledConnectorIds.length > 0 ? { disabledConnectorIds } : {}),
    ...(Object.keys(contextOverrides).length > 0 ? { contextOverrides } : {}),
    ...(row.titleSource === "manual" ? { titleSource: "manual" as const } : {}),
    messages: []
  }
}

const parseMetrics = (raw: RowValue): ChatMessage["metrics"] => {
  if (typeof raw !== "string" || raw.length === 0) return undefined
  try {
    const parsed = JSON.parse(raw)
    const result = ChatMessageMetricsSchema.safeParse(parsed)
    return result.success ? (result.data as ChatMessage["metrics"]) : undefined
  } catch {
    return undefined
  }
}

const parseMessageError = (raw: RowValue): ChatMessage["error"] => {
  if (typeof raw !== "string" || raw.length === 0) return undefined
  try {
    const result = ChatMessageErrorSchema.safeParse(JSON.parse(raw))
    return result.success ? result.data : undefined
  } catch {
    return undefined
  }
}

/**
 * A handoff that no longer decodes is dropped rather than half-read. It is
 * page-derived text a later prompt will carry, so a row that fails its own
 * bounds is exactly the one that must not reach one.
 */
const parseAgentHandoff = (raw: RowValue): ChatMessage["agentHandoff"] => {
  if (typeof raw !== "string" || raw.length === 0) return undefined
  try {
    const result = AgentConversationHandoffSchema.safeParse(JSON.parse(raw))
    return result.success ? result.data : undefined
  } catch {
    return undefined
  }
}

const messageFromRow = (row: Row): StoredMessage => ({
  id: row.id as number,
  sessionId: row.sessionId as string,
  role: row.role as Role,
  content: row.content as string,
  model: (row.model as string | null) ?? undefined,
  timestamp: row.timestamp as number,
  parentId: (row.parentId as number | null) ?? undefined,
  done: ((row.done as number | null) ?? 1) !== 0,
  metrics: parseMetrics(row.metrics),
  thinking: (row.thinking as string | null) ?? undefined,
  replayArtifact: parseStoredReplayArtifact(row.replayArtifact),
  error: parseMessageError(row.error),
  agentRunId: (row.agentRunId as string | null) ?? undefined,
  agentHandoff: parseAgentHandoff(row.agentHandoff)
})

const fileFromRow = (row: Row): StoredFile => ({
  id: row.id as number,
  fileId: row.fileId as string,
  sessionId: row.sessionId as string,
  messageId: (row.messageId as number | null) ?? undefined,
  fileType: row.fileType as string,
  fileName: (row.fileName as string | null) ?? "",
  fileSize: (row.fileSize as number | null) ?? 0,
  processedAt: (row.processedAt as number | null) ?? 0,
  data: (row.data as Uint8Array | null) ?? undefined
})

/** Build a `?, ?, ?` placeholder list for an IN clause. */
const placeholders = (n: number) => Array(n).fill("?").join(", ")

const idBatches = (ids: number[]): number[][] => {
  const batches: number[][] = []
  for (
    let offset = 0;
    offset < ids.length;
    offset += PERSISTENCE_LIMITS.bindValues
  ) {
    batches.push(ids.slice(offset, offset + PERSISTENCE_LIMITS.bindValues))
  }
  return batches
}

const normalizeFileData = (data: unknown): Uint8Array | undefined => {
  if (data instanceof Uint8Array) return data
  if (Array.isArray(data)) return new Uint8Array(data)
  // Index-keyed object form ({"0":..,"1":..}) from a JSON-serialized
  // Uint8Array. Integer-like keys iterate in ascending order, preserving bytes.
  if (data && typeof data === "object") {
    return new Uint8Array(Object.values(data as Record<string, number>))
  }
  return undefined
}

const insertImportedMessage = async (
  sessionId: string,
  message: ChatMessage,
  executor: Pick<SqlExecutor, "runWithMeta"> = { runWithMeta }
): Promise<number> => {
  // Always allocate a fresh autoincrement id. messages.id is a GLOBAL primary
  // key (not per-session), so reusing the exported id via INSERT OR REPLACE
  // would silently overwrite a colliding message belonging to a *different*
  // existing session. parentId is written null here and remapped in a second
  // pass once the full old→new id map for this session is known.
  // runWithMeta reports lastInsertRowid from the same owner-side operation,
  // which is the only race-free read on the shared OPFS connection.
  const { lastInsertRowid } = await executor.runWithMeta(
    `INSERT INTO messages
     (sessionId, role, content, model, timestamp, parentId, done, metrics, thinking, replayArtifact, error)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      sessionId,
      message.role,
      message.content,
      message.model ?? null,
      message.timestamp ?? Date.now(),
      null,
      message.done === false ? 0 : 1,
      message.metrics ? JSON.stringify(message.metrics) : null,
      message.thinking ?? null,
      serializeReplayArtifact(message.replayArtifact),
      message.error ? JSON.stringify(message.error) : null
    ]
  )
  return lastInsertRowid
}

const putSessionRow = async (
  session: ChatSession,
  executor: Pick<SqlExecutor, "run"> = { run }
): Promise<void> => {
  await executor.run(
    `INSERT OR REPLACE INTO sessions (id, title, modelId, currentLeafId, createdAt, updatedAt, pinned, systemPrompt, tags, disabledConnectorIds, titleSource, contextOverrides)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      session.id,
      session.title ?? null,
      session.modelId ?? null,
      typeof session.currentLeafId === "number" ? session.currentLeafId : null,
      session.createdAt,
      session.updatedAt,
      session.pinned ? 1 : 0,
      session.systemPrompt ?? null,
      session.tags?.length ? JSON.stringify(session.tags) : null,
      session.disabledConnectorIds?.length
        ? JSON.stringify(session.disabledConnectorIds)
        : null,
      session.titleSource ?? null,
      serializeContextOverrides(session.contextOverrides)
    ]
  )
}

/** ----- Sessions ------------------------------------------------------------ */

export const getAllSessionsOrderedByRecency = async (): Promise<
  ChatSession[]
> => {
  const rows = await query("SELECT * FROM sessions ORDER BY updatedAt DESC")
  return rows.map(sessionFromRow)
}

export const getAllSessions = async (): Promise<ChatSession[]> => {
  const rows = await query("SELECT * FROM sessions")
  return rows.map(sessionFromRow)
}

export const getSession = async (
  id: string
): Promise<ChatSession | undefined> => {
  const rows = await query("SELECT * FROM sessions WHERE id = ?", [id])
  return rows[0] ? sessionFromRow(rows[0]) : undefined
}

/**
 * The context switches a chat set, for the background's retrieval and tool
 * gates. A stored value that does not parse throws, so the caller fails closed
 * instead of reading damage as "follow the defaults".
 */
export const getContextOverrides = async (
  id: string
): Promise<ChatContextOverrides> => {
  const rows = await query(
    "SELECT contextOverrides FROM sessions WHERE id = ?",
    [id]
  )
  return parseContextOverrides(rows[0]?.contextOverrides)
}

/**
 * Set one context switch for a chat, merged into what is stored in a single
 * statement, so two panels on the same chat never overwrite each other's other
 * switches. A damaged stored value is replaced rather than merged into.
 * Resolves the switches as stored afterwards.
 */
export const setContextSwitch = async (
  id: string,
  key: ChatContextSwitch,
  value: boolean
): Promise<ChatContextOverrides> => {
  if (!CHAT_CONTEXT_SWITCHES.includes(key)) {
    throw new Error("Unknown context switch")
  }
  await run(
    `UPDATE sessions SET contextOverrides = json_set(
       CASE WHEN json_valid(contextOverrides) AND json_type(contextOverrides) = 'object'
         THEN contextOverrides ELSE '{}' END,
       '$.' || ?, json(?))
     WHERE id = ?`,
    [key, value ? "true" : "false", id]
  )
  return getContextOverrides(id)
}

/**
 * The connectors a chat switched off, for the background's tool filter. A
 * stored value that does not parse throws, so the caller fails closed instead
 * of reading damage as "none off".
 */
export const getDisabledConnectorIds = async (
  id: string
): Promise<string[]> => {
  const rows = await query(
    "SELECT disabledConnectorIds FROM sessions WHERE id = ?",
    [id]
  )
  const raw = rows[0]?.disabledConnectorIds
  if (raw === undefined || raw === null || raw === "") return []
  const parsed: unknown = JSON.parse(String(raw))
  if (
    !Array.isArray(parsed) ||
    !parsed.every((value): value is string => typeof value === "string")
  ) {
    throw new Error("Stored connector selection is not a list of ids")
  }
  return parsed
}

export const getLatestSession = async (): Promise<ChatSession | undefined> => {
  const rows = await query(
    "SELECT * FROM sessions ORDER BY createdAt DESC LIMIT 1"
  )
  return rows[0] ? sessionFromRow(rows[0]) : undefined
}

export const addSession = async (session: ChatSession): Promise<string> => {
  await run(
    `INSERT INTO sessions (id, title, modelId, currentLeafId, createdAt, updatedAt, pinned, systemPrompt, tags, disabledConnectorIds, titleSource, contextOverrides)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      session.id,
      session.title ?? null,
      session.modelId ?? null,
      typeof session.currentLeafId === "number" ? session.currentLeafId : null,
      session.createdAt,
      session.updatedAt,
      session.pinned ? 1 : 0,
      session.systemPrompt ?? null,
      session.tags?.length ? JSON.stringify(session.tags) : null,
      session.disabledConnectorIds?.length
        ? JSON.stringify(session.disabledConnectorIds)
        : null,
      session.titleSource ?? null,
      serializeContextOverrides(session.contextOverrides)
    ]
  )
  await permitSessionVectors(session.id)
  return session.id
}

const importedMessageFiles = (
  sessionId: string,
  message: ChatMessage,
  messageId: number
) => [
  ...(message.attachments?.map((file) => ({
    ...file,
    data: normalizeFileData(file.data),
    sessionId,
    messageId
  })) ?? []),
  ...(message.images?.map((image) =>
    imageToStoredFile(image, messageId, sessionId)
  ) ?? [])
]

const insertImportedSessionMessages = async (
  session: ChatSession,
  messages: ChatMessage[],
  transaction: Pick<SqlExecutor, "run" | "runWithMeta">
): Promise<Map<number, number>> => {
  const idMap = new Map<number, number>()
  for (const message of messages) {
    const oldId = typeof message.id === "number" ? message.id : undefined
    const messageId = await insertImportedMessage(
      session.id,
      message,
      transaction
    )
    if (oldId !== undefined) idMap.set(oldId, messageId)
    const fileRows = importedMessageFiles(session.id, message, messageId)
    if (fileRows.length > 0) await insertFiles(fileRows, transaction)
  }
  return idMap
}

const remapImportedParents = async (
  messages: ChatMessage[],
  idMap: Map<number, number>,
  transaction: Pick<SqlExecutor, "run">
): Promise<void> => {
  for (const message of messages) {
    if (
      typeof message.id !== "number" ||
      typeof message.parentId !== "number"
    ) {
      continue
    }
    const newId = idMap.get(message.id)
    const newParentId = idMap.get(message.parentId)
    if (newId === undefined || newParentId === undefined) continue
    await transaction.run("UPDATE messages SET parentId = ? WHERE id = ?", [
      newParentId,
      newId
    ])
  }
}

const importSessionWithMessages = async (
  session: ChatSession
): Promise<void> => {
  await fenceSessionVectors(session.id)
  const messages = session.messages ?? []
  await withTransaction(async (transaction) => {
    await putSessionRow(session, transaction)
    const previous = await transaction.query(
      "SELECT id FROM messages WHERE sessionId = ?",
      [session.id]
    )
    await fenceMessageVectors(
      previous.flatMap((row) => (typeof row.id === "number" ? [row.id] : []))
    )
    await transaction.run("DELETE FROM files WHERE sessionId = ?", [session.id])
    await transaction.run("DELETE FROM messages WHERE sessionId = ?", [
      session.id
    ])
    const idMap = await insertImportedSessionMessages(
      session,
      messages,
      transaction
    )
    await remapImportedParents(messages, idMap, transaction)
    const newLeafId =
      typeof session.currentLeafId === "number"
        ? (idMap.get(session.currentLeafId) ?? null)
        : null
    await transaction.run(
      "UPDATE sessions SET currentLeafId = ? WHERE id = ?",
      [newLeafId, session.id]
    )
  })
}

export const bulkPutSessions = async (
  sessions: ChatSession[]
): Promise<void> => {
  for (const session of sessions) {
    if (!session.messages?.length) {
      await putSessionRow(session)
      await permitSessionVectors(session.id)
      continue
    }
    await importSessionWithMessages(session)
    await permitSessionVectors(session.id)
  }
  await flushSave()
}

const updateSessionWithExecutor = async (
  id: string,
  updates: Partial<ChatSession>,
  executor: Pick<SqlExecutor, "run">
): Promise<number> => {
  const fields: string[] = []
  const values: RowValue[] = []

  if (Object.hasOwn(updates, "title")) {
    fields.push("title = ?")
    values.push(updates.title ?? null)
  }
  if (Object.hasOwn(updates, "modelId")) {
    fields.push("modelId = ?")
    values.push(updates.modelId ?? null)
  }
  if (Object.hasOwn(updates, "currentLeafId")) {
    fields.push("currentLeafId = ?")
    values.push(
      typeof updates.currentLeafId === "number" ? updates.currentLeafId : null
    )
  }
  if (Object.hasOwn(updates, "pinned")) {
    fields.push("pinned = ?")
    values.push(updates.pinned ? 1 : 0)
  }
  if (Object.hasOwn(updates, "systemPrompt")) {
    fields.push("systemPrompt = ?")
    values.push(updates.systemPrompt ?? null)
  }
  if (Object.hasOwn(updates, "tags")) {
    fields.push("tags = ?")
    values.push(updates.tags?.length ? JSON.stringify(updates.tags) : null)
  }
  if (Object.hasOwn(updates, "disabledConnectorIds")) {
    fields.push("disabledConnectorIds = ?")
    values.push(
      updates.disabledConnectorIds?.length
        ? JSON.stringify(updates.disabledConnectorIds)
        : null
    )
  }
  if (Object.hasOwn(updates, "contextOverrides")) {
    fields.push("contextOverrides = ?")
    values.push(serializeContextOverrides(updates.contextOverrides))
  }
  if (Object.hasOwn(updates, "titleSource")) {
    fields.push("titleSource = ?")
    values.push(updates.titleSource ?? null)
  }
  if (Object.hasOwn(updates, "updatedAt")) {
    fields.push("updatedAt = ?")
    values.push(updates.updatedAt ?? Date.now())
  }
  if (Object.hasOwn(updates, "createdAt")) {
    fields.push("createdAt = ?")
    values.push(updates.createdAt ?? Date.now())
  }

  if (fields.length === 0) return 0
  values.push(id)
  await executor.run(
    `UPDATE sessions SET ${fields.join(", ")} WHERE id = ?`,
    values
  )
  return 1
}

export const updateSession = (
  id: string,
  updates: Partial<ChatSession>
): Promise<number> => updateSessionWithExecutor(id, updates, { run })

export const deleteSessionRow = async (id: string): Promise<void> => {
  await fenceSessionVectors(id)
  const rows = await query("SELECT id FROM messages WHERE sessionId = ?", [id])
  await fenceMessageVectors(
    rows.flatMap((row) => (typeof row.id === "number" ? [row.id] : []))
  )
  await run("DELETE FROM sessions WHERE id = ?", [id])
}

/** ----- Messages ------------------------------------------------------------ */

export const getMessage = async (
  id: number | string
): Promise<StoredMessage | undefined> => {
  const rows = await query("SELECT * FROM messages WHERE id = ?", [Number(id)])
  return rows[0] ? messageFromRow(rows[0]) : undefined
}

/** Authorize a fresh indexing generation while holding the canonical mutation lock. */
export const getMessageForIndexing = async (
  id: number,
  signal?: AbortSignal
) => {
  signal?.throwIfAborted()
  let prepared:
    | { message: StoredMessage; revision: string; token: string }
    | undefined
  await withTransaction(async (transaction) => {
    const rows = await transaction.query(
      "SELECT * FROM messages WHERE id = ?",
      [id]
    )
    if (!rows[0]) return
    const message = messageFromRow(rows[0])
    if (
      !message.done ||
      message.metrics?.permissionNotice ||
      (message.role !== "user" && message.role !== "assistant")
    )
      return
    signal?.throwIfAborted()
    const state = await vectorDb.messageState.get(id)
    if (
      state?.deleted &&
      state.reason !== "cleared" &&
      state.reason !== "editing"
    )
      return
    const revision = await messageRevision(message)
    signal?.throwIfAborted()
    if (!(await activateMessageRevision(id, revision, state?.token))) return
    const active = await vectorDb.messageState.get(id)
    if (active && !active.deleted && active.revision === revision)
      prepared = { message, revision, token: active.token }
  })
  return prepared
}

export const countMessages = async (): Promise<number> => {
  const rows = await query("SELECT COUNT(*) AS count FROM messages")
  return (rows[0]?.count as number) ?? 0
}

/**
 * Keyword search over finished user and assistant text.
 *
 * Uses the FTS5 index when the database has one (every build that ships
 * FTS5), and otherwise a `LIKE` scan bounded to the newest
 * `MESSAGE_SCAN_WINDOW` messages, which also serves Chinese, Japanese and
 * Thai words the index cannot split out. Both paths return at most `limit` hits and
 * never throw on user input: the query is reduced to words before it reaches
 * SQL. Best matches come first on the index path, newest first on the scan.
 */
export const searchMessages = async (
  input: string,
  limit: number = MESSAGE_SEARCH_DEFAULT_LIMIT
): Promise<MessageSearchHit[]> => {
  const terms = searchTerms(input)
  const match = buildFtsMatch(terms)
  if (!match) return []
  const bounded = Math.max(
    1,
    Math.min(
      Math.trunc(limit) || MESSAGE_SEARCH_DEFAULT_LIMIT,
      MESSAGE_SEARCH_MAX_LIMIT
    )
  )
  const indexed = await query(
    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'messages_fts' LIMIT 1"
  )
  if (indexed.length > 0 && !needsScan(terms)) {
    const rows = await query(
      `SELECT m.id AS messageId, m.sessionId AS sessionId, m.role AS role,
              m.timestamp AS timestamp,
              snippet(messages_fts, 0, ?, ?, '…', 16) AS excerpt
       FROM messages_fts
       JOIN messages m ON m.id = messages_fts.rowid
       WHERE messages_fts MATCH ?
       ORDER BY messages_fts.rank
       LIMIT ?`,
      [HIGHLIGHT_OPEN, HIGHLIGHT_CLOSE, match, bounded]
    )
    return rows.map((row) => ({
      sessionId: row.sessionId as string,
      messageId: row.messageId as number,
      role: row.role as Role,
      timestamp: row.timestamp as number,
      snippet: parseHighlightedSnippet(String(row.excerpt ?? ""))
    }))
  }
  const conditions = terms.map(() => "content LIKE ? ESCAPE '\\'").join(" AND ")
  const rows = await query(
    `SELECT id AS messageId, sessionId, role, timestamp,
            substr(content, max(1, instr(lower(content), ?) - 60), 200) AS excerpt
     FROM (
       SELECT id, sessionId, role, timestamp, content
       FROM messages
       WHERE role IN ('user', 'assistant')
         AND COALESCE(done, 1) = 1
         AND length(content) > 0
         AND (metrics IS NULL OR instr(metrics, '"permissionNotice"') = 0)
       ORDER BY timestamp DESC
       LIMIT ?
     )
     WHERE ${conditions}
     ORDER BY timestamp DESC
     LIMIT ?`,
    [
      terms[0].toLowerCase(),
      MESSAGE_SCAN_WINDOW,
      ...terms.map(likePattern),
      bounded
    ]
  )
  return rows.map((row) => ({
    sessionId: row.sessionId as string,
    messageId: row.messageId as number,
    role: row.role as Role,
    timestamp: row.timestamp as number,
    snippet: highlightTerms(String(row.excerpt ?? ""), terms)
  }))
}

export const getAllMessages = async (): Promise<StoredMessage[]> => {
  const rows = await query("SELECT * FROM messages")
  return rows.map(messageFromRow)
}

export const getMessagesPaginated = async (
  offset: number,
  limit: number
): Promise<StoredMessage[]> => {
  const rows = await query(
    "SELECT * FROM messages ORDER BY id LIMIT ? OFFSET ?",
    [limit, offset]
  )
  return rows.map(messageFromRow)
}

/**
 * Reads the next page of messages after `afterId`, in id order.
 *
 * Keyed on the last id seen rather than an offset, so deleting rows between
 * reads cannot shift the window past messages that still exist.
 */
export const getMessagesAfterId = async (
  afterId: number,
  limit: number
): Promise<StoredMessage[]> => {
  const rows = await query(
    "SELECT * FROM messages WHERE id > ? ORDER BY id LIMIT ?",
    [afterId, limit]
  )
  return rows.map(messageFromRow)
}

/** Read an ancestor page in one owner operation, scoped to the active chat. */
export const getMessageAncestorPage = async (
  sessionId: string,
  startId: number | string,
  limit: number
): Promise<StoredMessage[]> => {
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000)
    throw new Error("Invalid ancestor page size")
  const rows = await query(
    `WITH RECURSIVE ancestors(id, parentId, depth) AS (
      SELECT id, parentId, 0 FROM messages WHERE id = ? AND sessionId = ?
      UNION ALL
      SELECT m.id, m.parentId, a.depth + 1 FROM messages m
      JOIN ancestors a ON m.id = a.parentId
      WHERE m.sessionId = ? AND a.depth + 1 < ?
    ) SELECT m.* FROM ancestors a JOIN messages m ON m.id = a.id ORDER BY a.depth DESC`,
    [startId, sessionId, sessionId, limit]
  )
  return rows.map(messageFromRow)
}

export const getMessagesBySessionOrderedByTimestamp = async (
  sessionId: string
): Promise<StoredMessage[]> => {
  const rows = await query(
    "SELECT * FROM messages WHERE sessionId = ? ORDER BY timestamp ASC",
    [sessionId]
  )
  return rows.map(messageFromRow)
}

/**
 * The `id`/`parentId`/`timestamp` triple every message in a session
 * contributes to the tree: enough to build the siblings map and walk the
 * active path, and nothing else. Reading whole rows to do that shipped every
 * message body, attachment blob and inlined image across the persistence
 * worker's structured clone on each session switch, to keep fifty.
 */
export const getMessageTreeBySession = async (
  sessionId: string
): Promise<MessageTreeRow[]> => {
  const rows = await query(
    "SELECT id, parentId, timestamp, (CASE WHEN json_valid(metrics) THEN json_extract(metrics, '$.permissionNotice.resolvedAt') IS NOT NULL ELSE 0 END) AS hidden FROM messages WHERE sessionId = ? ORDER BY timestamp ASC",
    [sessionId]
  )
  const decoded = decodeRows(MessageTreeRowSchema, rows, {
    table: "messages",
    operation: "getMessageTreeBySession"
  })

  /**
   * Raises rather than dropping, unlike the ingestion and model-pull
   * repositories.
   *
   * Their rows are independent — one unreadable job denies recovery to itself
   * and nothing else. These rows are a single interdependent structure, and a
   * partial tree is not a smaller tree, it is a wrong one: the walk stops at
   * the first missing id, so losing one node silently truncates or empties the
   * branch beneath it, and the leaf the caller then settles on becomes the
   * parent of the next message the user sends. Returning a subset asks every
   * caller to detect an incompleteness the repository already knows about.
   *
   * `decodeRows` has logged each offending row's paths and codes by now, so
   * this carries only the count.
   */
  if (decoded.length !== rows.length) {
    throw new Error(
      `Message tree for a session did not decode: ${rows.length - decoded.length} of ${rows.length} rows unreadable`
    )
  }
  return decoded
}

export const getMessagesByIds = async (
  ids: Array<number | string>
): Promise<StoredMessage[]> => {
  if (ids.length === 0) return []
  const numericIds = ids.map((id) => Number(id))
  const rows = await query(
    `SELECT * FROM messages WHERE id IN (${placeholders(numericIds.length)})`,
    numericIds
  )
  return rows.map(messageFromRow)
}

export const getMessagesBySession = async (
  sessionId: string
): Promise<StoredMessage[]> => {
  const rows = await query("SELECT * FROM messages WHERE sessionId = ?", [
    sessionId
  ])
  return rows.map(messageFromRow)
}

export const getMessagesBySessionAtTimestamp = async (
  sessionId: string,
  timestamp: number
): Promise<StoredMessage[]> => {
  const rows = await query(
    "SELECT * FROM messages WHERE sessionId = ? AND timestamp = ?",
    [sessionId, timestamp]
  )
  return rows.map(messageFromRow)
}

export const getMessagesByParents = async (
  parentIds: Array<number | string>
): Promise<StoredMessage[]> => {
  if (parentIds.length === 0) return []
  const numericIds = parentIds.map((id) => Number(id))
  const rows = await query(
    `SELECT * FROM messages WHERE parentId IN (${placeholders(numericIds.length)})`,
    numericIds
  )
  return rows.map(messageFromRow)
}

export const getRootMessagesForSession = async (
  sessionId: string
): Promise<StoredMessage[]> => {
  const rows = await query(
    "SELECT * FROM messages WHERE sessionId = ? AND parentId IS NULL",
    [sessionId]
  )
  return rows.map(messageFromRow)
}

const insertMessage = async (
  message: Omit<StoredMessage, "id">,
  executor: Pick<SqlExecutor, "runWithMeta">
): Promise<number> => {
  const timestamp = message.timestamp ?? Date.now()
  const { lastInsertRowid } = await executor.runWithMeta(
    `INSERT INTO messages
     (sessionId, role, content, model, timestamp, parentId, done, metrics, thinking, replayArtifact, error, updatedAt, agentRunId)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      message.sessionId,
      message.role,
      message.content,
      message.model ?? null,
      timestamp,
      typeof message.parentId === "number" ? message.parentId : null,
      message.done === false ? 0 : 1,
      message.metrics ? JSON.stringify(message.metrics) : null,
      message.thinking ?? null,
      serializeReplayArtifact(message.replayArtifact),
      message.error ? JSON.stringify(message.error) : null,
      // Seed last-touched at creation so a shell that dies before its first
      // streaming write still ages into "stale" for the interrupted sweep.
      timestamp,
      message.agentRunId ?? null
    ]
  )
  return lastInsertRowid
}

export const addMessage = (
  message: Omit<StoredMessage, "id">
): Promise<number> => insertMessage(message, { runWithMeta })

/**
 * Atomically append a message, its files, and the session's active-leaf
 * pointer. A live session snapshot may be supplied to repair a missing session
 * row — originally for rows lost to a stale or competing per-page database,
 * which a single owner no longer produces. The repair stays because the caller
 * can still reach here with a session the database has not seen: a UI that
 * optimistically created one, or a restore that landed between the two writes.
 */
export const appendMessage = async (
  message: Omit<StoredMessage, "id">,
  files: Array<FileAttachment & { sessionId: string; messageId?: number }> = [],
  session?: ChatSession
): Promise<number> => {
  let messageId: number | undefined

  await withTransaction(async (transaction) => {
    const existing = await transaction.query(
      "SELECT id FROM sessions WHERE id = ?",
      [message.sessionId]
    )
    if (existing.length === 0) {
      if (!session || session.id !== message.sessionId) {
        throw new Error(`Session ${message.sessionId} was not found`)
      }
      await putSessionRow(session, transaction)
    }

    messageId = await insertMessage(message, transaction)
    if (files.length > 0) {
      await insertFiles(
        files.map((file) => ({ ...file, messageId: messageId as number })),
        transaction
      )
    }
    await updateSessionWithExecutor(
      message.sessionId,
      {
        updatedAt: Date.now(),
        currentLeafId: messageId
      },
      transaction
    )
  })

  if (messageId === undefined) {
    throw new Error("Message append completed without an id")
  }
  return messageId
}

const updateMessageWithExecutor = async (
  id: number,
  updates: Partial<ChatMessage>,
  executor: Pick<SqlExecutor, "run" | "query">
): Promise<number> => {
  const fields: string[] = []
  const values: RowValue[] = []

  if (Object.hasOwn(updates, "content")) {
    fields.push("content = ?")
    values.push(updates.content ?? "")
  }
  if (Object.hasOwn(updates, "thinking")) {
    fields.push("thinking = ?")
    values.push(updates.thinking ?? null)
  }
  if (Object.hasOwn(updates, "replayArtifact")) {
    fields.push("replayArtifact = ?")
    values.push(serializeReplayArtifact(updates.replayArtifact))
  }
  if (Object.hasOwn(updates, "error")) {
    fields.push("error = ?")
    values.push(updates.error ? JSON.stringify(updates.error) : null)
  }
  if (Object.hasOwn(updates, "done")) {
    fields.push("done = ?")
    values.push(updates.done ? 1 : 0)
  }
  if (Object.hasOwn(updates, "metrics")) {
    fields.push("metrics = ?")
    values.push(updates.metrics ? JSON.stringify(updates.metrics) : null)
  }
  if (Object.hasOwn(updates, "model")) {
    fields.push("model = ?")
    values.push(updates.model ?? null)
  }
  if (Object.hasOwn(updates, "role")) {
    fields.push("role = ?")
    values.push(updates.role as string)
  }
  if (Object.hasOwn(updates, "timestamp")) {
    fields.push("timestamp = ?")
    values.push(updates.timestamp ?? Date.now())
  }
  if (Object.hasOwn(updates, "parentId")) {
    fields.push("parentId = ?")
    values.push(typeof updates.parentId === "number" ? updates.parentId : null)
  }

  if (fields.length === 0) return 0

  // Stamp last-touched on every write. Streaming partial-content writes land
  // here ~1s apart, keeping a live turn's row fresh so the interrupted sweep
  // (which finalizes only stale rows) never mistakes it for an orphan.
  fields.push("updatedAt = ?")
  values.push(Date.now())

  const fence =
    Object.hasOwn(updates, "content") && updates.done !== false
      ? (await fenceMessageVectors([id], "editing")).get(id)
      : undefined

  values.push(id)
  await executor.run(
    `UPDATE messages SET ${fields.join(", ")} WHERE id = ?`,
    values
  )
  if (fence) {
    const rows = await executor.query("SELECT * FROM messages WHERE id = ?", [
      id
    ])
    if (rows[0])
      await activateMessageRevision(
        id,
        await messageRevision(messageFromRow(rows[0])),
        fence
      )
  }
  return 1
}

export const updateMessage = async (
  id: number,
  updates: Partial<ChatMessage>
): Promise<number> => {
  if (!Object.hasOwn(updates, "content") || updates.done === false)
    return updateMessageWithExecutor(id, updates, { run, query })
  // Serialize the fence and canonical edit with other message mutations.
  let updated = 0
  await withTransaction(async (transaction) => {
    updated = await updateMessageWithExecutor(id, updates, transaction)
  })
  return updated
}

/**
 * Whether the stored image rows already are this list.
 *
 * Compared on identity and shape, in order, without reading a byte of image
 * data: a snapshot written on every flush of a generating turn would otherwise
 * delete and re-insert the same blobs each time.
 */
const storedImagesMatch = (
  stored: ReadonlyArray<Record<string, unknown>>,
  images: ImageAttachment[]
): boolean =>
  stored.length === images.length &&
  stored.every((row, index) => {
    const image = images[index]
    return (
      image !== undefined &&
      row.fileId === image.imageId &&
      row.fileName === image.fileName &&
      row.fileType === image.mimeType &&
      row.fileSize === image.size
    )
  })

/**
 * Persist a generated assistant snapshot and its image bytes in one SQLite
 * transaction. Replacing only image rows preserves ordinary RAG attachments,
 * and the rows are left alone when the image list has not changed.
 */
export const updateMessageWithImages = async (
  id: number,
  updates: Partial<ChatMessage>,
  images: ImageAttachment[]
): Promise<number> => {
  // An image whose bytes were never loaded stands for a row that already
  // exists; writing it back would replace the stored picture with nothing.
  if (images.some((image) => image.base64 === ""))
    throw new Error("Cannot persist an image whose bytes are not loaded")
  let updated = 0
  await withTransaction(async (transaction) => {
    const rows = await transaction.query(
      "SELECT sessionId FROM messages WHERE id = ?",
      [id]
    )
    const sessionId = rows[0]?.sessionId
    if (typeof sessionId !== "string") return

    updated = await updateMessageWithExecutor(id, updates, transaction)
    const stored = await transaction.query(
      "SELECT fileId, fileName, fileType, fileSize FROM files WHERE messageId = ? AND fileType LIKE 'image/%' ORDER BY id",
      [id]
    )
    if (storedImagesMatch(stored, images)) return
    await transaction.run(
      "DELETE FROM files WHERE messageId = ? AND fileType LIKE 'image/%'",
      [id]
    )
    if (images.length > 0) {
      await insertFiles(
        images.map((image) => imageToStoredFile(image, id, sessionId)),
        transaction
      )
    }
  })
  return updated
}

/**
 * Finalize assistant turns left in-flight (`done=0`) by a worker/sidepanel
 * death mid-stream. Marks each done and flags `metrics.interrupted` so the UI
 * can surface the partial answer as interrupted and offer a retry.
 *
 * Ownership is enforced inside the query, so there is no separate liveness
 * check to race:
 *   - Durable-turn ownership: an assistant row referenced by an incomplete
 *     `turn_runs` row is background-owned and never finalized here. Restart
 *     recovery resumes or fails that run explicitly.
 *   - Legacy staleness: a row without a durable owner is finalized only if it
 *     has not been written within `staleMs`. Its UI bridge refreshes
 *     `updatedAt`; a `NULL` value (rows predating the column) is stale.
 *   - Tool-loop ownership: a turn awaiting tool approval can legitimately go
 *     minutes without a message write while its durable `tool_loop_runs`
 *     checkpoint is live. Excluding sessions that have any checkpoint row
 *     keeps those live waits from being finalized (rows are deleted on
 *     completion and pruned when abandoned).
 *   - Agent ownership: a row an Agent run reports into is written once when
 *     the run starts and again when it settles, and nothing in between — a
 *     run lasting longer than `staleMs` looked orphaned. Its run owns it, and
 *     startup reconciliation settles the ones a dead worker left.
 *
 * Returns the count fixed.
 */
/**
 * Statuses whose turn still owns its assistant row. Interpolated from the
 * contract rather than spelled out, because a status added there and missed
 * here is invisible: the sweep just starts finalizing rows it does not own.
 */
const OWNED_ASSISTANT_STATUS_LIST = TURN_OWNED_ASSISTANT_STATUSES.map(
  (status) => `'${status}'`
).join(", ")

export const finalizeInterruptedMessages = async (
  staleMs = 20_000
): Promise<number> => {
  const cutoff = Date.now() - staleMs
  const rows = await query(
    `SELECT id, metrics FROM messages
     WHERE role = 'assistant' AND done = 0
       AND agentRunId IS NULL
       AND (updatedAt IS NULL OR updatedAt < ?)
       AND id NOT IN (
         SELECT assistantMessageId FROM turn_runs
         WHERE assistantMessageId IS NOT NULL
           AND status IN (${OWNED_ASSISTANT_STATUS_LIST})
       )
       AND sessionId NOT IN (
         SELECT sessionId FROM tool_loop_runs WHERE sessionId IS NOT NULL
       )`,
    [cutoff]
  )
  if (rows.length === 0) return 0

  for (const row of rows) {
    const metrics = { ...parseMetrics(row.metrics), interrupted: true }
    await run("UPDATE messages SET done = 1, metrics = ? WHERE id = ?", [
      JSON.stringify(metrics),
      row.id as number
    ])
  }
  await flushSave()
  return rows.length
}

/**
 * Refresh a message's `updatedAt` without changing its content — a per-turn
 * liveness beat. The streaming client calls this on a timer while a turn is in
 * flight (independent of token arrival), so a slow or quiet provider (long
 * time-to-first-token, long gaps between tokens) keeps its row fresh and the
 * interrupted sweep never mistakes a live turn for an orphan. Deliberately not
 * force-flushed: the 1s autosave carries it, and being a beat or two behind is
 * harmless against the multi-second staleness window.
 */
export const touchMessageActivity = async (id: number): Promise<void> => {
  await run("UPDATE messages SET updatedAt = ? WHERE id = ?", [Date.now(), id])
}

export const deleteMessagesBySession = async (
  sessionId: string
): Promise<number> => {
  await fenceSessionVectors(sessionId)
  const ids = await query("SELECT id FROM messages WHERE sessionId = ?", [
    sessionId
  ])
  await fenceMessageVectors(
    ids.flatMap((row) => (typeof row.id === "number" ? [row.id] : []))
  )
  const before = await query(
    "SELECT COUNT(*) AS count FROM messages WHERE sessionId = ?",
    [sessionId]
  )
  await run("DELETE FROM messages WHERE sessionId = ?", [sessionId])
  return (before[0]?.count as number) ?? 0
}

export interface RunTurnStatement {
  sql: string
  params: (string | number | null)[]
}

export interface AppendedRunTurn {
  requestMessageId: number
  resultMessageId: number
}

/**
 * Write a request, the assistant row that will report on it, and the durable
 * job that answers it — in one commit.
 *
 * Separate writes gave every failure between them its own broken shape: a run
 * with no card, a card pointing at a run that was never created, a reload that
 * lost the task, and a retry from the UI that started the work twice. One
 * commit has none of those states because it has no between.
 *
 * `alongside` is handed the two message ids and returns the statement that
 * files the job against them. It is a statement rather than a callback into
 * another repository because this module owns the chat tables and nothing
 * else: the job's own repository composes its INSERT, and neither module has
 * to know what the other stores.
 *
 * A session that is not there resolves `undefined` rather than throwing, so
 * the decision is the caller's and is made once, inside the transaction. A
 * caller that checked first and then called had a window: a chat deleted
 * between the two turned "start this run without linkage" into a failed start.
 *
 * The request hangs off the session's current leaf, read in the same
 * transaction. Inserted with no parent it was a second root: the assistant row
 * became the active leaf, the conversation so far was no longer an ancestor of
 * it, and loading the chat showed the run with everything before it gone.
 */
export const appendRunTurn = async (
  request: Omit<StoredMessage, "id">,
  placeholder: (requestMessageId: number) => Omit<StoredMessage, "id">,
  alongside: (ids: AppendedRunTurn) => RunTurnStatement
): Promise<AppendedRunTurn | undefined> => {
  let appended: AppendedRunTurn | undefined

  await withTransaction(async (transaction) => {
    const existing = await transaction.query(
      "SELECT id, currentLeafId FROM sessions WHERE id = ?",
      [request.sessionId]
    )
    const session = existing[0]
    if (!session) return
    const leafId = session.currentLeafId
    const requestMessageId = await insertMessage(
      {
        ...request,
        ...(request.parentId === undefined && typeof leafId === "number"
          ? { parentId: leafId }
          : {})
      },
      transaction
    )
    const resultMessageId = await insertMessage(
      placeholder(requestMessageId),
      transaction
    )
    const ids = { requestMessageId, resultMessageId }
    const statement = alongside(ids)
    await transaction.run(statement.sql, statement.params)
    await updateSessionWithExecutor(
      request.sessionId,
      { updatedAt: Date.now(), currentLeafId: resultMessageId },
      transaction
    )
    appended = ids
  })

  if (appended) await flushSave()
  return appended
}

/**
 * File a durable job against an assistant row a chat turn already owns, in
 * one commit: the row gains the job's id and the job's own statement runs
 * beside it.
 *
 * The counterpart of {@link appendRunTurn} for work a model delegated from
 * inside a turn. That turn wrote the request and the row, and is still
 * streaming into it, so nothing here inserts a message or moves the leaf.
 * Only an unclaimed assistant row of the named chat qualifies: a row already
 * carrying a job keeps the one it has, and `undefined` leaves the decision to
 * the caller, the same as a missing chat does above.
 */
export const attachRunToMessage = async (
  sessionId: string,
  messageId: number,
  runId: string,
  alongside: RunTurnStatement
): Promise<boolean> => {
  let attached = false

  await withTransaction(async (transaction) => {
    const claimed = await transaction.runWithMeta(
      `UPDATE messages SET agentRunId = ?
        WHERE id = ? AND sessionId = ? AND role = 'assistant'
          AND agentRunId IS NULL`,
      [runId, messageId, sessionId]
    )
    if (claimed.changes === 0) return
    await transaction.run(alongside.sql, alongside.params)
    attached = true
  })

  if (attached) await flushSave()
  return attached
}

export interface DeletedMessageSubtree {
  sessionId: string
  messageIds: number[]
  repairedLeaf: boolean
  replacementLeafId?: number
}

/**
 * Delete one message and every descendant as a single SQLite commit.
 *
 * Descendant discovery belongs inside the transaction: computing the tree in
 * the UI before opening the transaction lets a concurrent append escape the
 * delete. Files have no message foreign key, so they must be removed in the
 * same transaction rather than relying on cascade behavior.
 */
export const deleteMessageSubtree = async (
  messageId: number
): Promise<DeletedMessageSubtree | undefined> => {
  let deleted: DeletedMessageSubtree | undefined

  await withTransaction(async (transaction) => {
    const targetRows = await transaction.query(
      "SELECT sessionId, parentId FROM messages WHERE id = ?",
      [messageId]
    )
    const target = targetRows[0]
    if (!target || typeof target.sessionId !== "string") return

    const sessionId = target.sessionId
    const replacementLeafId =
      typeof target.parentId === "number" ? target.parentId : undefined
    const descendantRows = await transaction.query(
      `WITH RECURSIVE descendants(id) AS (
         SELECT id FROM messages WHERE id = ? AND sessionId = ?
         UNION
         SELECT child.id FROM messages child
         JOIN descendants parent ON child.parentId = parent.id
         WHERE child.sessionId = ?
       )
       SELECT id FROM descendants ORDER BY id`,
      [messageId, sessionId, sessionId]
    )
    const messageIds = descendantRows.flatMap((row) =>
      typeof row.id === "number" ? [row.id] : []
    )
    if (messageIds.length === 0) return

    const sessionRows = await transaction.query(
      "SELECT currentLeafId FROM sessions WHERE id = ?",
      [sessionId]
    )
    const currentLeafId = sessionRows[0]?.currentLeafId
    const repairedLeaf =
      typeof currentLeafId === "number" && messageIds.includes(currentLeafId)

    if (repairedLeaf) {
      await transaction.run(
        "UPDATE sessions SET currentLeafId = ? WHERE id = ?",
        [replacementLeafId ?? null, sessionId]
      )
    }
    const batches = idBatches(messageIds)
    await fenceMessageVectors(messageIds)
    const createdAt = Date.now()
    for (const id of messageIds) {
      await transaction.run(
        `INSERT OR IGNORE INTO vector_cleanup_receipts (messageId, createdAt)
         VALUES (?, ?)`,
        [id, createdAt]
      )
    }
    for (const batch of batches) {
      await transaction.run(
        `DELETE FROM files WHERE messageId IN (${placeholders(batch.length)})`,
        batch
      )
    }
    for (const batch of batches) {
      await transaction.run(
        `DELETE FROM messages WHERE id IN (${placeholders(batch.length)})`,
        batch
      )
    }

    deleted = {
      sessionId,
      messageIds,
      repairedLeaf,
      ...(replacementLeafId === undefined ? {} : { replacementLeafId })
    }
  })

  return deleted
}

/** ----- Files --------------------------------------------------------------- */

export const getFilesByMessageIds = async (
  messageIds: number[]
): Promise<StoredFile[]> => {
  if (messageIds.length === 0) return []
  const rows = await query(
    `SELECT * FROM files WHERE messageId IN (${placeholders(messageIds.length)})`,
    messageIds
  )
  return rows.map(fileFromRow)
}

/**
 * The same rows as {@link getFilesByMessageIds} with `data` left in the file.
 *
 * Opening a chat needs to know which images a message carries, not their
 * bytes: reading every blob in the window before the first paint moved tens of
 * megabytes through the owner and the page for pictures nobody had scrolled to.
 */
export const getFileMetadataByMessageIds = async (
  messageIds: number[]
): Promise<StoredFile[]> => {
  if (messageIds.length === 0) return []
  const rows = await query(
    `SELECT id, fileId, sessionId, messageId, fileType, fileName, fileSize, processedAt
       FROM files WHERE messageId IN (${placeholders(messageIds.length)})`,
    messageIds
  )
  return rows.map(fileFromRow)
}

/**
 * The bytes of specific file rows, keyed by row id; a missing row is absent.
 *
 * Each carries the `fileId` it belongs to. A row id alone names a slot, not a
 * picture: after a backup import or a reset the same id can hold different
 * bytes, so a caller that remembers which image it wanted checks it got that.
 */
export const getFileDataByRowIds = async (
  rowIds: number[]
): Promise<Map<number, { fileId: string; data: Uint8Array }>> => {
  const bytes = new Map<number, { fileId: string; data: Uint8Array }>()
  for (const batch of idBatches([...new Set(rowIds)])) {
    const rows = await query(
      `SELECT id, fileId, data FROM files WHERE id IN (${placeholders(batch.length)})`,
      batch
    )
    for (const row of rows) {
      const data = normalizeFileData(row.data)
      if (typeof row.id === "number" && typeof row.fileId === "string" && data)
        bytes.set(row.id, { fileId: row.fileId, data })
    }
  }
  return bytes
}

const insertFiles = async (
  files: Array<FileAttachment & { sessionId: string; messageId?: number }>,
  executor: Pick<SqlExecutor, "run">
): Promise<void> => {
  for (const file of files) {
    const blob = file.data instanceof Uint8Array ? file.data : null
    await executor.run(
      `INSERT INTO files (fileId, sessionId, messageId, fileType, fileName, fileSize, processedAt, data)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        file.fileId,
        file.sessionId,
        typeof file.messageId === "number" ? file.messageId : null,
        file.fileType,
        file.fileName ?? null,
        file.fileSize ?? 0,
        file.processedAt ?? Date.now(),
        blob
      ]
    )
  }
}

export const bulkAddFiles = (
  files: Array<FileAttachment & { sessionId: string; messageId?: number }>
): Promise<void> => insertFiles(files, { run })

export const deleteFilesBySession = async (
  sessionId: string
): Promise<number> => {
  const before = await query(
    "SELECT COUNT(*) AS count FROM files WHERE sessionId = ?",
    [sessionId]
  )
  await run("DELETE FROM files WHERE sessionId = ?", [sessionId])
  return (before[0]?.count as number) ?? 0
}

/**
 * Drop the SQLite-backed chat database. Used by the user-facing
 * "reset all app data" flow. The next read will recreate the schema
 * via `initSQLite()`'s SCHEMA_SQL run.
 */
export const dropDatabase = (): Promise<void> => resetSQLiteDatabase()
