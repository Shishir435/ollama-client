import type { Database } from "@sqlite.org/sqlite-wasm"
import { isTemporaryId, TEMPORARY_ROW_ID_MIN } from "@/lib/temporary-chat"
import type { SqlValue } from "./protocol"

/**
 * Where temporary chats live: a `:memory:` database with the ordinary schema,
 * beside the one on disk.
 *
 * Every statement about a chat binds its id, a turn id or a message id, so the
 * binds decide the database. That puts the rule below every repository: a new
 * table or a new query for chats is covered without knowing this file exists.
 * Statements that name no chat (the chat list, search, counts, recovery,
 * backups) run on disk and therefore never see a temporary chat either.
 */
export interface TemporaryDb {
  /** Opened on first use; a session without temporary chats never pays for it. */
  open: () => Promise<Database>
  /** Refuse to write to a chat that has ended, however late the write arrives. */
  assertLive: (bind: SqlValue[] | undefined) => void
  /** Forget one chat for good. */
  end: (chatId: string) => void
  /** Forget every chat. */
  clear: () => void
}

export const namesTemporaryChat = (bind: SqlValue[] | undefined): boolean =>
  bind?.some(isTemporaryId) ?? false

/**
 * A random start inside the reserved range, so an id left over from a closed
 * database never names a row of the next one.
 */
const firstRowId = (): number =>
  TEMPORARY_ROW_ID_MIN + Math.floor(Math.random() * 2 ** 31) * 2 ** 20

export const createTemporaryDb = (
  create: () => Promise<Database>
): TemporaryDb => {
  let db: Database | null = null
  const ended = new Set<string>()

  const clear = (): void => {
    db?.close()
    db = null
  }

  return {
    open: async () => {
      if (db) return db
      const opened = await create()
      for (const table of ["messages", "files"])
        opened.exec({
          sql: "INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)",
          bind: [table, firstRowId()]
        })
      db = opened
      return opened
    },
    assertLive: (bind) => {
      if (bind?.some((value) => typeof value === "string" && ended.has(value)))
        throw new Error("This temporary chat has ended")
    },
    end: (chatId) => {
      ended.add(chatId)
      if (!db) return
      /** Messages, files and turns go with the session row. */
      db.exec({
        sql: "DELETE FROM tool_loop_runs WHERE sessionId = ?",
        bind: [chatId]
      })
      db.exec({ sql: "DELETE FROM sessions WHERE id = ?", bind: [chatId] })
      if (!db.selectValue("SELECT COUNT(*) FROM sessions")) clear()
    },
    clear
  }
}
