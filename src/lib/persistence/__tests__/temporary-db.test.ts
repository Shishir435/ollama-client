import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest"
import {
  createTemporaryChatId,
  createTurnId,
  isTemporaryId,
  isTemporaryRowId
} from "@/lib/temporary-chat"
import { type ChatDbEngine, createChatDbEngine } from "../chat-db-engine"
import { deleteLegacyBlob, readLegacyBlob } from "../legacy-blob-db"
import type { CountsResult, QueryRow, RunResult, SqlValue } from "../protocol"

const require = createRequire(import.meta.url)
let wasmBinary: ArrayBuffer
let engine: ChatDbEngine

beforeAll(() => {
  const wasm = readFileSync(
    require.resolve("@sqlite.org/sqlite-wasm/sqlite3.wasm")
  )
  wasmBinary = wasm.buffer.slice(
    wasm.byteOffset,
    wasm.byteOffset + wasm.byteLength
  )
})

beforeEach(async () => {
  await deleteLegacyBlob()
  engine = createChatDbEngine({ wasmBinary: Promise.resolve(wasmBinary) })
  await engine.submit({ op: "setBackend", backend: "legacy" })
})

/** A save still waiting here would reach the disk during the next test. */
afterEach(() => engine.submit({ op: "flush" }))

const MARKER = "marker-7f3a-only-in-memory"

const run = (sql: string, bind: SqlValue[], tx?: string) =>
  engine.submit({
    op: "run",
    sql,
    bind,
    ...(tx ? { tx } : {})
  }) as Promise<RunResult>
const query = (sql: string, bind: SqlValue[] = [], tx?: string) =>
  engine.submit({
    op: "query",
    sql,
    bind,
    ...(tx ? { tx } : {})
  }) as Promise<QueryRow[]>

const addSession = (id: string, tx?: string) =>
  run("INSERT INTO sessions (id, title) VALUES (?, ?)", [id, MARKER], tx)
const addMessage = (sessionId: string, tx?: string) =>
  run(
    "INSERT INTO messages (sessionId, role, content, timestamp) VALUES (?, 'user', ?, 1)",
    [sessionId, MARKER],
    tx
  )
const messagesOf = (sessionId: string) =>
  query("SELECT id, content FROM messages WHERE sessionId = ? ORDER BY id", [
    sessionId
  ])

/** The stored image after a flush, and the bytes an export or backup takes. */
const diskBytes = async () => {
  await engine.submit({ op: "flush" })
  const exported = new Uint8Array(
    (await engine.submit({ op: "exportDb" })) as ArrayBuffer
  )
  const stored = (await readLegacyBlob()) ?? new Uint8Array()
  return Buffer.concat([Buffer.from(exported), Buffer.from(stored)])
}

describe("temporary chats in the database owner", () => {
  it("answers for the chat while nothing reaches disk", async () => {
    const chat = createTemporaryChatId()
    await addSession(chat)
    const { lastInsertRowid } = await addMessage(chat)
    const turn = createTurnId(chat)
    await run(
      "INSERT INTO turn_runs (id, sessionId, mode, model, status, request, createdAt, updatedAt) VALUES (?, ?, 'new', 'm', 'running', ?, 1, 1)",
      [turn, chat, MARKER]
    )
    /** Later writes name only the turn or only the message. */
    await run("UPDATE turn_runs SET contextReceipt = ? WHERE id = ?", [
      MARKER,
      turn
    ])
    await run("UPDATE messages SET thinking = ? WHERE id = ?", [
      MARKER,
      lastInsertRowid
    ])
    await run(
      "INSERT INTO tool_loop_runs (requestId, sessionId, model, mode, status, state, updatedAt) VALUES (?, ?, 'm', 'native', 'running', ?, 1)",
      [turn, chat, MARKER]
    )

    expect(isTemporaryRowId(lastInsertRowid)).toBe(true)
    expect(await messagesOf(chat)).toEqual([
      { id: lastInsertRowid, content: MARKER }
    ])
    expect(
      await query("SELECT contextReceipt AS r FROM turn_runs WHERE id = ?", [
        turn
      ])
    ).toEqual([{ r: MARKER }])

    expect(await query("SELECT id FROM sessions")).toEqual([])
    expect(await query("SELECT id FROM turn_runs")).toEqual([])
    const counts = (await engine.submit({ op: "counts" })) as CountsResult
    expect(counts.messages).toBe(0)
    expect((await diskBytes()).includes(MARKER)).toBe(false)
  })

  it("finds the same marker on disk for an ordinary chat", async () => {
    await addSession("11111111-1111-4111-8111-111111111111")
    expect((await diskBytes()).includes(MARKER)).toBe(true)
  })

  it("moves a whole transaction to memory, including writes that name no chat", async () => {
    const chat = createTemporaryChatId()
    await engine.submit({ op: "txBegin", token: "t" })
    await addSession(chat, "t")
    await run(
      "INSERT INTO kv_store (key, value) VALUES (?, ?)",
      ["k", MARKER],
      "t"
    )
    await engine.submit({ op: "txCommit", token: "t" })

    expect(await query("SELECT * FROM kv_store")).toEqual([])
    expect((await diskBytes()).includes(MARKER)).toBe(false)
    expect(
      await query("SELECT id FROM sessions WHERE id = ?", [chat])
    ).toHaveLength(1)
  })

  it("rolls a temporary transaction back without touching saved chats", async () => {
    const chat = createTemporaryChatId()
    await addSession("saved")
    await engine.submit({ op: "txBegin", token: "t" })
    await addSession(chat, "t")
    await engine.submit({ op: "txRollback", token: "t" })

    expect(await query("SELECT id FROM sessions WHERE id = ?", [chat])).toEqual(
      []
    )
    expect(await query("SELECT id FROM sessions")).toEqual([{ id: "saved" }])
  })

  it("refuses a transaction that already changed the disk", async () => {
    await engine.submit({ op: "txBegin", token: "t" })
    await addSession("saved", "t")
    await expect(addSession(createTemporaryChatId(), "t")).rejects.toThrow(
      "cannot share a transaction"
    )
    await engine.submit({ op: "txRollback", token: "t" })
    expect(await query("SELECT id FROM sessions")).toEqual([])
  })

  it("forgets an ended chat and refuses writes that arrive late", async () => {
    const ended = createTemporaryChatId()
    const other = createTemporaryChatId()
    await addSession(ended)
    const { lastInsertRowid } = await addMessage(ended)
    await addSession(other)
    await addMessage(other)

    await engine.submit({ op: "endTemporaryChat", chatId: ended })

    expect(await messagesOf(ended)).toEqual([])
    expect(await messagesOf(other)).toHaveLength(1)
    await expect(addSession(ended)).rejects.toThrow("has ended")
    expect(
      await run("UPDATE messages SET content = 'late' WHERE id = ?", [
        lastInsertRowid
      ])
    ).toMatchObject({ changes: 0 })

    await engine.submit({ op: "endTemporaryChat", chatId: other })
    await expect(addSession(ended)).rejects.toThrow("has ended")
    expect((await diskBytes()).includes(MARKER)).toBe(false)
  })

  it("clears temporary chats when chat history is reset", async () => {
    const chat = createTemporaryChatId()
    await addSession(chat)
    await engine.submit({ op: "reset", preserveSettings: true })
    expect(await query("SELECT id FROM sessions WHERE id = ?", [chat])).toEqual(
      []
    )
  })

  it("matches ids only as whole values", () => {
    const chat = createTemporaryChatId("workspace")
    expect(isTemporaryId(chat)).toBe(true)
    expect(isTemporaryId(createTurnId(chat))).toBe(true)
    expect(isTemporaryId(createTurnId("saved"))).toBe(false)
    expect(isTemporaryId(`what is ${chat}?`)).toBe(false)
    expect(isTemporaryId(Date.now())).toBe(false)
    expect(isTemporaryId(null)).toBe(false)
  })
})
