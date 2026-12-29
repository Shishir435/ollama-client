import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from "vitest"
import type { ImportedChat } from "@/lib/chat-import/types"
import { SQLITE_DB_KEY, SQLITE_DB_NAME, SQLITE_DB_STORE } from "@/lib/constants"
import { createChatDbEngine } from "@/lib/persistence/chat-db-engine"

const TIMEOUT = 25_000
const T = Date.UTC(2024, 0, 1)

const wasmPath = createRequire(import.meta.url).resolve(
  "@sqlite.org/sqlite-wasm/sqlite3.wasm"
)
let wasmBuffer: ArrayBuffer
let owner: ReturnType<typeof createChatDbEngine> | undefined

beforeAll(() => {
  const wasm = readFileSync(wasmPath)
  wasmBuffer = wasm.buffer.slice(
    wasm.byteOffset,
    wasm.byteOffset + wasm.byteLength
  )
})

const clearSqliteStore = (): Promise<void> =>
  new Promise((resolve, reject) => {
    const request = indexedDB.open(SQLITE_DB_NAME, 1)
    request.onupgradeneeded = () =>
      request.result.createObjectStore(SQLITE_DB_STORE)
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result
      const tx = db.transaction([SQLITE_DB_STORE], "readwrite")
      tx.objectStore(SQLITE_DB_STORE).delete(SQLITE_DB_KEY)
      tx.oncomplete = () => {
        db.close()
        resolve()
      }
      tx.onerror = () => reject(tx.error)
    }
  })

beforeEach(clearSqliteStore, TIMEOUT)
afterEach(async () => {
  await owner?.submit({ op: "flush" })
  owner = undefined
  globalThis.__persistenceHostCall = undefined
}, TIMEOUT)

const boot = async () => {
  vi.resetModules()
  const engine = createChatDbEngine({ wasmBinary: Promise.resolve(wasmBuffer) })
  owner = engine
  const ready = engine.submit({ op: "setBackend", backend: "legacy" })
  globalThis.__persistenceHostCall = async (request) => {
    await ready
    return engine.submit(request)
  }
  const history = await import("@/lib/repositories/chat-history")
  await history.addSession({
    id: "mine",
    title: "My own chat",
    createdAt: T,
    updatedAt: T,
    messages: []
  })
  const ownMessage = await history.addMessage({
    sessionId: "mine",
    role: "user",
    content: "my own words",
    timestamp: T
  })
  const { addImportedChats, isImportedMessage, listSessionIds } =
    await import("@/lib/repositories/imported-chats")
  const { query, run } = await import("@/lib/sqlite/db")
  return {
    history,
    addImportedChats,
    isImportedMessage,
    listSessionIds,
    query,
    run,
    ownMessage
  }
}

const chat = (id: string, more: Partial<ImportedChat> = {}): ImportedChat => ({
  id,
  title: `Imported ${id}`,
  createdAt: T,
  updatedAt: T + 10,
  messages: [
    { role: "user", content: `quokka ${id}`, timestamp: T, parent: null },
    {
      role: "assistant",
      content: "first answer",
      thinking: "hm",
      model: "gardener:8b",
      timestamp: T + 1,
      parent: 0
    },
    { role: "assistant", content: "second", timestamp: T + 2, parent: 0 },
    { role: "user", content: "and then?", timestamp: T + 3, parent: 1 }
  ],
  leaf: 3,
  ...more
})

describe("addImportedChats on the real engine", () => {
  it(
    "stores the tree, the dates and the open branch, and touches nothing else",
    async () => {
      const db = await boot()
      const before = await db.query(
        "SELECT * FROM messages WHERE sessionId = 'mine'"
      )
      expect(
        await db.addImportedChats([chat("a"), chat("b")], { memory: false })
      ).toEqual(new Set(["a", "b"]))
      expect(await db.listSessionIds()).toEqual(new Set(["mine", "a", "b"]))

      const rows = await db.query(
        "SELECT id, role, content, model, thinking, timestamp, parentId, done FROM messages WHERE sessionId = 'b' ORDER BY id"
      )
      const [q, first, second, next] = rows
      expect(q).toMatchObject({ content: "quokka b", parentId: null, done: 1 })
      expect(first).toMatchObject({
        parentId: q.id,
        model: "gardener:8b",
        thinking: "hm",
        timestamp: T + 1
      })
      expect(second.parentId).toBe(q.id)
      expect(next.parentId).toBe(first.id)
      expect(
        await db.query(
          "SELECT title, currentLeafId, createdAt, updatedAt, modelId FROM sessions WHERE id = 'b'"
        )
      ).toEqual([
        {
          title: "Imported b",
          currentLeafId: next.id,
          createdAt: T,
          updatedAt: T + 10,
          modelId: null
        }
      ])
      expect(
        await db.query("SELECT * FROM messages WHERE sessionId = 'mine'")
      ).toEqual(before)
    },
    TIMEOUT
  )

  it(
    "leaves a chat that is already here alone, with what was written since",
    async () => {
      const db = await boot()
      await db.addImportedChats([chat("a")], { memory: false })
      await db.history.addMessage({
        sessionId: "a",
        role: "user",
        content: "written after the import",
        timestamp: T + 99
      })
      await db.run("UPDATE sessions SET title = 'Renamed' WHERE id = 'a'")
      const added = await db.addImportedChats(
        [chat("a", { title: "Changed" }), chat("new")],
        { memory: false }
      )
      expect(added).toEqual(new Set(["new"]))
      expect(
        await db.query("SELECT title FROM sessions WHERE id = 'a'")
      ).toEqual([{ title: "Renamed" }])
      expect(
        await db.query(
          "SELECT COUNT(*) AS n FROM messages WHERE sessionId = 'a'"
        )
      ).toEqual([{ n: 5 }])
    },
    TIMEOUT
  )

  it(
    "queues no embedding work unless asked, and keyword search finds the text",
    async () => {
      const db = await boot()
      const queued = async () =>
        (
          await db.query("SELECT messageId FROM message_index_jobs ORDER BY 1")
        ).map(({ messageId }) => messageId)
      const before = await queued()
      expect(before).toContain(db.ownMessage)

      await db.addImportedChats([chat("a")], { memory: false })
      expect(await queued()).toEqual(before)
      expect(
        await db.query(
          "SELECT m.sessionId FROM messages_fts f JOIN messages m ON m.id = f.rowid WHERE messages_fts MATCH 'quokka'"
        )
      ).toEqual([{ sessionId: "a" }])

      await db.addImportedChats([chat("b")], { memory: true })
      expect(await queued()).toHaveLength(before.length + 4)
    },
    TIMEOUT
  )

  it(
    "tells imported messages from the ones written here",
    async () => {
      const db = await boot()
      const id = "0c5e2a1b-7d3f-8a4c-9b6e-1f2d3c4b5a69"
      await db.addImportedChats([chat(id)], { memory: false })
      const later = await db.history.addMessage({
        sessionId: id,
        role: "user",
        content: "written after the import",
        timestamp: T + 99
      })
      const [question] = await db.query(
        "SELECT MIN(id) AS id FROM messages WHERE sessionId = ?",
        [id]
      )
      const imported = Number(question.id)
      expect(await db.isImportedMessage(imported)).toBe(true)
      await db.history.updateMessage(imported, { content: "edited" })
      expect(await db.isImportedMessage(imported)).toBe(true)
      expect(await db.isImportedMessage(later)).toBe(false)

      /** Rows from before `updatedAt` existed lack it as well. */
      await db.run("UPDATE messages SET updatedAt = NULL WHERE id = ?", [
        db.ownMessage
      ])
      expect(await db.isImportedMessage(db.ownMessage)).toBe(false)
    },
    TIMEOUT
  )

  it(
    "never hands out the id of a deleted message again",
    async () => {
      const db = await boot()
      const last = await db.history.addMessage({
        sessionId: "mine",
        role: "user",
        content: "gone",
        timestamp: T + 1
      })
      await db.run("DELETE FROM messages WHERE id = ?", [last])
      await db.addImportedChats([chat("a")], { memory: false })
      const [{ first }] = await db.query(
        "SELECT MIN(id) AS first FROM messages WHERE sessionId = 'a'"
      )
      expect(first).toBeGreaterThan(last)
      expect(
        await db.history.addMessage({
          sessionId: "a",
          role: "user",
          content: "next",
          timestamp: T + 50
        })
      ).toBe(Number(first) + 4)
    },
    TIMEOUT
  )

  it(
    "stores a chat of thousands of messages, and nothing of a batch that fails",
    async () => {
      const db = await boot()
      const messages = Array.from({ length: 3000 }, (_, i) => ({
        role: i % 2 ? ("assistant" as const) : ("user" as const),
        content: `m${i}`,
        timestamp: T + i,
        parent: i ? i - 1 : null
      }))
      await db.addImportedChats([chat("long", { messages, leaf: 2999 })], {
        memory: false
      })
      expect(
        await db.query(
          "SELECT COUNT(*) AS n, SUM(parentId = id - 1) AS linked FROM messages WHERE sessionId = 'long'"
        )
      ).toEqual([{ n: 3000, linked: 2999 }])

      await db.run(
        "CREATE TRIGGER refuse BEFORE INSERT ON messages WHEN NEW.sessionId = 'bad' BEGIN SELECT RAISE(ABORT, 'refused'); END"
      )
      await expect(
        db.addImportedChats([chat("good"), chat("bad")], { memory: false })
      ).rejects.toThrow()
      expect(await db.listSessionIds()).toEqual(new Set(["mine", "long"]))
    },
    TIMEOUT
  )
})
