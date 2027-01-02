import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import initSqlJs from "sql.js/dist/sql-wasm.js"
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from "vitest"
import { type ChatDbEngine, createChatDbEngine } from "../chat-db-engine"
import type { IntegrityReport } from "../durable-tables"
import {
  deleteLegacyBlob,
  legacySaveDelay,
  readLegacyBlob,
  writeLegacyBlob
} from "../legacy-blob-db"
import type { CountsResult, ImportResult, QueryRow } from "../protocol"

/**
 * The legacy blob backend, driven through the real engine.
 *
 * This is the suite that used to live at `src/lib/sqlite/__tests__/sqlite-module.test.ts`
 * and assert against a mock of sql.js's module surface — that `prepare` was
 * called, that `export` was called. It could have kept passing while the module
 * lost the ability to open a database at all. What it checks now is what the
 * engine *does* to the stored image.
 *
 * Only the legacy backend is exercised here. OPFS needs a browser; that path is
 * covered by `pnpm verify:opfs-migration`. Legacy needs an in-memory database
 * and IndexedDB, both of which vitest has.
 */

const require = createRequire(import.meta.url)
const wasmPath = require.resolve("@sqlite.org/sqlite-wasm/sqlite3.wasm")
let wasmBinary: ArrayBuffer

beforeAll(() => {
  const wasm = readFileSync(wasmPath)
  wasmBinary = wasm.buffer.slice(
    wasm.byteOffset,
    wasm.byteOffset + wasm.byteLength
  )
})

const errors: string[] = []
const engines: ChatDbEngine[] = []

/** A fresh owner. Creating one models a browser session starting. */
const bootEngine = async (
  integrity?: IntegrityReport
): Promise<ChatDbEngine> => {
  const engine = createChatDbEngine({
    wasmBinary: Promise.resolve(wasmBinary),
    onError: (message) => errors.push(message)
  })
  engines.push(engine)
  await engine.submit({ op: "setBackend", backend: "legacy", integrity })
  return engine
}

const addSession = (engine: ChatDbEngine, id: string) =>
  engine.submit({
    op: "run",
    sql: "INSERT INTO sessions (id, title, modelId, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?)",
    bind: [id, `Session ${id}`, "llama3.2:3b", 1, 1]
  })

const sessionIds = async (engine: ChatDbEngine): Promise<string[]> => {
  const rows = (await engine.submit({
    op: "query",
    sql: "SELECT id FROM sessions ORDER BY id"
  })) as QueryRow[]
  return rows.map((row) => String(row.id))
}

const bytesOf = (buffer: unknown): Uint8Array =>
  new Uint8Array(buffer as ArrayBuffer)

/**
 * Wait out the save debounce in real time.
 *
 * Deliberately not `vi.useFakeTimers()`. fake-indexeddb drives its own
 * transactions through the timer queue, so faking timers stops IndexedDB
 * answering at all — every read in the test hangs, and so does the next hook.
 * A handful of real seconds across three tests is the cheaper trade.
 */
const afterDebounce = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, 1100))

beforeEach(async () => {
  errors.length = 0
  await deleteLegacyBlob()
})

afterEach(async () => {
  // Cancel every backend's pending debounce before the next test clears the
  // shared fake IndexedDB store. Without this, an earlier engine can wake a
  // second later and overwrite the next fixture, especially under coverage.
  await Promise.all(
    engines
      .splice(0)
      .map((engine) => engine.submit({ op: "flush" }).catch(() => undefined))
  )
})

describe("legacy blob backend", () => {
  it("rejects stale transaction statements after lease expiry without autocommitting", async () => {
    const engine = await bootEngine()
    const realSetTimeout = globalThis.setTimeout
    let expire!: () => void
    const timer = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
      callback: () => void,
      delay?: number
    ) => {
      if (delay === 15_000) expire = callback
      return realSetTimeout(callback, delay)
    }) as typeof setTimeout)
    try {
      await engine.submit({ op: "txBegin", token: "expired" })
      await engine.submit({
        op: "run",
        tx: "expired",
        sql: "INSERT INTO sessions (id, title, createdAt, updatedAt) VALUES ('rolled-back', 'x', 1, 1)"
      })
      expire()
      await expect(
        engine.submit({
          op: "run",
          tx: "expired",
          sql: "INSERT INTO sessions (id, title, createdAt, updatedAt) VALUES ('must-not-commit', 'x', 1, 1)"
        })
      ).rejects.toThrow("no longer active")
      await expect(
        engine.submit({
          op: "query",
          tx: "expired",
          sql: "SELECT * FROM sessions"
        })
      ).rejects.toThrow("no longer active")
      await expect(
        engine.submit({ op: "txCommit", token: "expired" })
      ).rejects.toThrow("no longer active")
      expect(await sessionIds(engine)).toEqual([])
      await addSession(engine, "unrelated")
      expect(await sessionIds(engine)).toEqual(["unrelated"])
    } finally {
      timer.mockRestore()
    }
  })

  it("skips unchanged flushes and retries a failed legacy save", async () => {
    const engine = await bootEngine()
    await engine.submit({ op: "flush" })
    const put = vi.spyOn(IDBObjectStore.prototype, "put")
    try {
      await engine.submit({ op: "flush" })
      await engine.submit({ op: "flush" })
      expect(put).not.toHaveBeenCalled()
      await addSession(engine, "saved")
      put.mockImplementationOnce(() => {
        throw new Error("transient storage failure")
      })
      await expect(engine.submit({ op: "flush" })).rejects.toThrow(
        "transient storage failure"
      )
      await engine.submit({ op: "flush" })
      expect(put).toHaveBeenCalledTimes(2)
      await engine.submit({ op: "flush" })
      expect(put).toHaveBeenCalledTimes(2)
    } finally {
      put.mockRestore()
    }
  })

  it("resolves a blob write only after its transaction commits", async () => {
    const putRequest = {} as IDBRequest
    const transaction = {
      error: null,
      objectStore: vi.fn(() => ({ put: vi.fn(() => putRequest) })),
      onabort: null,
      oncomplete: null,
      onerror: null
    } as unknown as IDBTransaction
    const database = {
      close: vi.fn(),
      transaction: vi.fn(() => transaction)
    } as unknown as IDBDatabase
    const openRequest = {
      result: database,
      onerror: null,
      onupgradeneeded: null,
      onsuccess: null
    } as unknown as IDBOpenDBRequest
    const open = vi.spyOn(indexedDB, "open").mockReturnValue(openRequest)

    try {
      let resolved = false
      const write = writeLegacyBlob(new Uint8Array([1, 2, 3])).then(() => {
        resolved = true
      })

      openRequest.onsuccess?.(new Event("success"))
      await Promise.resolve()
      expect(resolved).toBe(false)

      transaction.oncomplete?.(new Event("complete"))
      await write
      expect(resolved).toBe(true)
      expect(database.close).toHaveBeenCalledOnce()
    } finally {
      open.mockRestore()
    }
  })

  it("creates the full schema when IndexedDB holds no database", async () => {
    const engine = await bootEngine()

    const tables = (
      (await engine.submit({
        op: "query",
        sql: "SELECT name FROM sqlite_master WHERE type = 'table'"
      })) as QueryRow[]
    ).map((row) => String(row.name))

    expect(tables).toEqual(
      expect.arrayContaining(["sessions", "messages", "chunk_feedback"])
    )
    // The fresh database is persisted immediately, not left only in memory.
    await expect(readLegacyBlob()).resolves.not.toBeNull()
  })

  it("loads existing rows from the stored image", async () => {
    const first = await bootEngine()
    await addSession(first, "seed")
    await first.submit({ op: "flush" })

    const second = await bootEngine()

    await expect(sessionIds(second)).resolves.toEqual(["seed"])
  })

  it("returns rows as objects and rejects a malformed statement", async () => {
    const engine = await bootEngine()
    await engine.submit({ op: "run", sql: "CREATE TABLE probe (id, name)" })
    await engine.submit({
      op: "run",
      sql: "INSERT INTO probe VALUES (?, ?)",
      bind: [1, "test"]
    })

    await expect(
      engine.submit({ op: "query", sql: "SELECT * FROM probe" })
    ).resolves.toEqual([{ id: 1, name: "test" }])
    await expect(
      engine.submit({ op: "query", sql: "SELECT * FROM missing_table" })
    ).rejects.toThrow(/missing_table/)
  })

  it("rejects a malformed operation without stalling the scheduler", async () => {
    const engine = await bootEngine()

    await expect(
      engine.submit({ op: "query", sql: 42, injected: true })
    ).rejects.toThrow("Invalid persistence operation")
    await expect(engine.submit({ op: "ping" })).resolves.toEqual({ ok: true })
  })

  it("reports lastInsertRowid and changes from inside the same op", async () => {
    const engine = await bootEngine()
    await addSession(engine, "counted")

    const result = (await engine.submit({
      op: "run",
      sql: "INSERT INTO messages (sessionId, role, content, timestamp) VALUES (?, ?, ?, ?)",
      bind: ["counted", "user", "hello", 1]
    })) as { lastInsertRowid: number; changes: number }

    expect(result).toEqual({ lastInsertRowid: 1, changes: 1 })
  })

  // -------------------------------------------------------------------------
  // Durability
  // -------------------------------------------------------------------------

  it("debounces the image write and forces it on flush", async () => {
    const engine = await bootEngine()
    await engine.submit({ op: "flush" })
    const before = await readLegacyBlob()

    await addSession(engine, "debounced")
    // Not written on the statement — that is the whole point of the debounce,
    // so streaming a long reply does not rewrite the file on every token.
    expect(await readLegacyBlob()).toEqual(before)

    await afterDebounce()
    expect(await readLegacyBlob()).not.toEqual(before)
    // And a second boot sees it, which is the only thing the debounce is for.
    await expect(sessionIds(await bootEngine())).resolves.toEqual(["debounced"])
  })

  it("forces the pending write on flush without waiting for the debounce", async () => {
    const engine = await bootEngine()
    await engine.submit({ op: "flush" })
    const before = await readLegacyBlob()

    await addSession(engine, "flushed")
    await engine.submit({ op: "flush" })

    expect(await readLegacyBlob()).not.toEqual(before)
  })

  it("does not persist a partial transaction before COMMIT", async () => {
    const engine = await bootEngine()
    await engine.submit({ op: "flush" })
    const before = await readLegacyBlob()

    await engine.submit({ op: "txBegin", token: "t1" })
    await engine.submit({
      op: "run",
      sql: "INSERT INTO sessions (id, title, modelId, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?)",
      bind: ["in-tx", "In tx", "llama3.2:3b", 1, 1],
      tx: "t1"
    })
    await afterDebounce()

    expect(await readLegacyBlob()).toEqual(before)

    await engine.submit({ op: "txCommit", token: "t1" })
    await afterDebounce()

    expect(await readLegacyBlob()).not.toEqual(before)
  })

  it("schedules no write for a rolled-back transaction", async () => {
    const engine = await bootEngine()
    await engine.submit({ op: "flush" })
    const before = await readLegacyBlob()

    await engine.submit({ op: "txBegin", token: "t1" })
    await engine.submit({
      op: "run",
      sql: "INSERT INTO sessions (id, title, modelId, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?)",
      bind: ["discarded", "Discarded", "llama3.2:3b", 1, 1],
      tx: "t1"
    })
    await engine.submit({ op: "txRollback", token: "t1" })
    await afterDebounce()

    expect(await readLegacyBlob()).toEqual(before)
  })

  // -------------------------------------------------------------------------
  // Export
  // -------------------------------------------------------------------------

  it("exports an image byte-identical to the stored blob", async () => {
    const engine = await bootEngine()
    await addSession(engine, "round-trip")
    await engine.submit({ op: "flush" })

    const exported = bytesOf(await engine.submit({ op: "exportDb" }))
    const stored = await readLegacyBlob()

    // A round trip that reorganized pages would still pass a row-count check
    // while making the rollback blob a different file from the one that was
    // verified.
    expect(Array.from(exported)).toEqual(Array.from(stored as Uint8Array))
  })

  it("exports an image a later boot can read back", async () => {
    const first = await bootEngine()
    await addSession(first, "exported")
    await first.submit({ op: "flush" })
    const exported = bytesOf(await first.submit({ op: "exportDb" }))

    await deleteLegacyBlob()
    await writeLegacyBlob(exported)

    await expect(sessionIds(await bootEngine())).resolves.toEqual(["exported"])
  })

  // -------------------------------------------------------------------------
  // Backup restore
  // -------------------------------------------------------------------------

  /**
   * The upgrade every existing user makes, on the one backend vitest can run.
   * OPFS is the backend that broke — it runs the schema script before the
   * migrations on every open — and the schema test covers that ordering; this
   * one proves the legacy path lands in the same shape.
   */
  it("opens and migrates a profile from before the Agent chat linkage", async () => {
    const source = await bootEngine()
    await addSession(source, "before-linkage")
    for (const sql of [
      "DROP INDEX IF EXISTS idx_messages_agent_run",
      "DROP INDEX IF EXISTS idx_agent_runs_session",
      "ALTER TABLE messages DROP COLUMN agentRunId",
      "ALTER TABLE messages DROP COLUMN agentHandoff",
      "ALTER TABLE agent_runs DROP COLUMN sessionId",
      "ALTER TABLE agent_runs DROP COLUMN requestMessageId",
      "ALTER TABLE agent_runs DROP COLUMN resultMessageId",
      "ALTER TABLE agent_runs DROP COLUMN parentRunId",
      "PRAGMA user_version = 17"
    ]) {
      await source.submit({ op: "run", sql })
    }
    await source.submit({ op: "flush" })
    const profile = bytesOf(await source.submit({ op: "exportDb" }))

    await deleteLegacyBlob()
    await writeLegacyBlob(profile)
    const upgraded = await bootEngine()

    await expect(sessionIds(upgraded)).resolves.toEqual(["before-linkage"])
    const indexes = (await upgraded.submit({
      op: "query",
      sql: `SELECT name FROM sqlite_master
             WHERE type = 'index'
               AND name IN ('idx_messages_agent_run', 'idx_agent_runs_session')
             ORDER BY name`
    })) as QueryRow[]
    expect(indexes.map((row) => row.name)).toEqual([
      "idx_agent_runs_session",
      "idx_messages_agent_run"
    ])
  })

  /**
   * The image is saved only when the open repaired something. An index made
   * in memory and not counted would be rebuilt on every open and never land.
   */
  it("saves a repaired linkage index into the stored image", async () => {
    const source = await bootEngine()
    await source.submit({ op: "run", sql: "DROP INDEX idx_messages_agent_run" })
    await source.submit({ op: "flush" })
    const image = bytesOf(await source.submit({ op: "exportDb" }))

    await deleteLegacyBlob()
    await writeLegacyBlob(image)
    await bootEngine()

    const stored = await readLegacyBlob()
    if (!stored) throw new Error("no stored image")
    const SQL = await initSqlJs({
      locateFile: () => require.resolve("sql.js/dist/sql-wasm.wasm")
    })
    const reopened = new SQL.Database(stored)
    expect(
      reopened.exec(
        "SELECT name FROM sqlite_master WHERE name = 'idx_messages_agent_run'"
      )[0]?.values
    ).toEqual([["idx_messages_agent_run"]])
    reopened.close()
  })

  it("gives a fresh database the linkage indexes too", async () => {
    const engine = await bootEngine()
    const indexes = (await engine.submit({
      op: "query",
      sql: `SELECT name FROM sqlite_master
             WHERE type = 'index'
               AND name IN ('idx_messages_agent_run', 'idx_agent_runs_session')
             ORDER BY name`
    })) as QueryRow[]
    expect(indexes.map((row) => row.name)).toEqual([
      "idx_agent_runs_session",
      "idx_messages_agent_run"
    ])
  })

  it("replaces the blob with a verified backup", async () => {
    const source = await bootEngine()
    await addSession(source, "from-backup")
    await source.submit({ op: "flush" })
    const backup = bytesOf(await source.submit({ op: "exportDb" }))

    await deleteLegacyBlob()
    const target = await bootEngine()
    await addSession(target, "replaced")
    await target.submit({ op: "flush" })

    const result = (await target.submit({
      op: "importDb",
      bytes: backup.buffer.slice(
        backup.byteOffset,
        backup.byteOffset + backup.byteLength
      ) as ArrayBuffer
    })) as ImportResult

    expect(result.sessions).toBe(1)
    await expect(sessionIds(target)).resolves.toEqual(["from-backup"])
    // The stored blob moved with it, so the next boot agrees.
    await expect(sessionIds(await bootEngine())).resolves.toEqual([
      "from-backup"
    ])
  })

  it.each([
    { restored: true, left: 0 },
    { restored: undefined, left: 1 }
  ])(
    "drops unfinished work only from a backup (restored: $restored)",
    async ({ restored, left }) => {
      const engine = await bootEngine()
      await engine.submit({
        op: "run",
        sql: "INSERT INTO tool_loop_runs (requestId, model, mode, status, state, updatedAt) VALUES ('live', 'm', 'native', 'running', '{}', 1)"
      })
      const bytes = (await engine.submit({ op: "exportDb" })) as ArrayBuffer

      const result = (await engine.submit({
        op: "importDb",
        bytes,
        restored
      })) as ImportResult

      expect(result.tables.tool_loop_runs).toBe(left)
      await expect(
        engine.submit({ op: "query", sql: "SELECT * FROM tool_loop_runs" })
      ).resolves.toHaveLength(left)
    }
  )

  /**
   * A restored chat that lost its runs, or kept them unlinked, would draw
   * every card as "record no longer available" — the backup would have
   * carried the words and dropped the thing they were about.
   */
  it("round-trips a chat holding an Agent card with the run it reports", async () => {
    const source = await bootEngine()
    await addSession(source, "with-agent")
    await source.submit({
      op: "run",
      sql: `INSERT INTO messages (id, sessionId, role, content, timestamp, done, agentRunId)
            VALUES (1, 'with-agent', 'user', 'Find the hours', 1, 1, NULL),
                   (2, 'with-agent', 'assistant', 'Open 9 to 5.', 2, 1, 'run-1')`
    })
    await source.submit({
      op: "run",
      sql: `INSERT INTO agent_runs (id, status, checkpoint, createdAt, updatedAt,
              sessionId, requestMessageId, resultMessageId)
            VALUES ('run-1', 'completed', '{}', 1, 2, 'with-agent', 1, 2)`
    })
    await source.submit({ op: "flush" })
    const backup = bytesOf(await source.submit({ op: "exportDb" }))

    await deleteLegacyBlob()
    const target = await bootEngine()
    await target.submit({
      op: "importDb",
      bytes: backup.buffer.slice(
        backup.byteOffset,
        backup.byteOffset + backup.byteLength
      ) as ArrayBuffer
    })

    await expect(
      target.submit({
        op: "query",
        sql: "SELECT id, agentRunId FROM messages WHERE agentRunId IS NOT NULL"
      })
    ).resolves.toEqual([{ id: 2, agentRunId: "run-1" }])
    await expect(
      target.submit({
        op: "query",
        sql: "SELECT id, sessionId, requestMessageId, resultMessageId FROM agent_runs"
      })
    ).resolves.toEqual([
      {
        id: "run-1",
        sessionId: "with-agent",
        requestMessageId: 1,
        resultMessageId: 2
      }
    ])
  })

  it("refuses a payload that is not a sound database and keeps the old one", async () => {
    const engine = await bootEngine()
    await addSession(engine, "kept")
    await engine.submit({ op: "flush" })
    const before = await readLegacyBlob()

    await expect(
      engine.submit({
        op: "importDb",
        bytes: new Uint8Array(4096).fill(0x7a).buffer as ArrayBuffer
      })
    ).rejects.toThrow(/integrity_check/)

    await expect(sessionIds(engine)).resolves.toEqual(["kept"])
    expect(await readLegacyBlob()).toEqual(before)
  })

  // -------------------------------------------------------------------------
  // Reset
  // -------------------------------------------------------------------------

  it("clears history atomically while keeping settings durable across a restart", async () => {
    const engine = await bootEngine()
    await addSession(engine, "wiped")
    await engine.submit({
      op: "run",
      sql: "INSERT INTO model_preferences VALUES ('config', 'p::m', '{}', 1)"
    })
    await engine.submit({
      op: "run",
      sql: "INSERT INTO kv_store VALUES ('model-preferences:import:source', '{}')"
    })
    await engine.submit({
      op: "run",
      sql: "INSERT INTO prompt_templates (id, title, userPrompt, createdAt, sortOrder) VALUES ('kept', 'Title', 'Prompt', 1, 0)"
    })
    await engine.submit({ op: "reset", preserveSettings: true })
    const reopened = await bootEngine()
    await expect(sessionIds(reopened)).resolves.toEqual([])
    for (const table of ["model_preferences", "kv_store", "prompt_templates"]) {
      expect(
        await reopened.submit({
          op: "query",
          sql: `SELECT COUNT(*) AS n FROM ${table}`
        })
      ).toEqual([{ n: 1 }])
    }
  })

  it("rolls back a chat reset if deletion fails", async () => {
    const engine = await bootEngine()
    await addSession(engine, "kept")
    await engine.submit({
      op: "run",
      sql: "INSERT INTO model_preferences VALUES ('config', 'p::m', '{}', 1)"
    })
    await engine.submit({
      op: "run",
      sql: "INSERT INTO messages (sessionId, role, content, timestamp) VALUES ('kept', 'user', 'Keep me', 1)"
    })
    await engine.submit({
      op: "run",
      sql: "CREATE TRIGGER refuse_chat_reset BEFORE DELETE ON messages BEGIN SELECT RAISE(ABORT, 'refused'); END"
    })
    await expect(
      engine.submit({ op: "reset", preserveSettings: true })
    ).rejects.toThrow("refused")
    await expect(sessionIds(engine)).resolves.toEqual(["kept"])
    expect(
      await engine.submit({
        op: "query",
        sql: "SELECT key FROM model_preferences"
      })
    ).toEqual([{ key: "p::m" }])
  })

  it("drops the blob on reset and starts from an empty database", async () => {
    const engine = await bootEngine()
    await addSession(engine, "wiped")
    await engine.submit({ op: "flush" })

    await engine.submit({ op: "reset" })

    await expect(sessionIds(engine)).resolves.toEqual([])
    const counts = (await engine.submit({ op: "counts" })) as CountsResult
    expect(counts.sessions).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// Damaged images
// ---------------------------------------------------------------------------

describe("legacy blob backend, damaged image", () => {
  const unsound: IntegrityReport = {
    integrityCheck: "*** in database main *** Page 4 is never used",
    foreignKeyViolations: 0
  }

  /** A real, populated image, so the damage is the only thing under test. */
  const seedImage = async (): Promise<Uint8Array> => {
    const engine = await bootEngine()
    await addSession(engine, "seed")
    await engine.submit({ op: "flush" })
    return bytesOf(await engine.submit({ op: "exportDb" }))
  }

  it("serves reads and refuses writes when the migration reported damage", async () => {
    await seedImage()
    const engine = await bootEngine(unsound)

    await expect(sessionIds(engine)).resolves.toEqual(["seed"])
    await expect(addSession(engine, "blocked")).rejects.toThrow(/read-only/)
  })

  it("never writes a damaged image back over the blob", async () => {
    await seedImage()
    const before = await readLegacyBlob()
    const engine = await bootEngine(unsound)

    await engine.submit({ op: "flush" })

    expect(await readLegacyBlob()).toEqual(before)
  })

  it("still exports the image for backup", async () => {
    const image = await seedImage()
    const engine = await bootEngine(unsound)

    const exported = bytesOf(await engine.submit({ op: "exportDb" }))

    expect(Array.from(exported)).toEqual(Array.from(image))
  })

  it("recovers damaged chat history while preserving settings in an atomic replacement", async () => {
    const seed = await bootEngine()
    await addSession(seed, "wiped")
    await seed.submit({
      op: "run",
      sql: "INSERT INTO model_preferences VALUES ('config', 'p::m', '{\"num_ctx\":4096}', 1)"
    })
    await seed.submit({
      op: "run",
      sql: "INSERT INTO kv_store VALUES ('receipt', '{}')"
    })
    await seed.submit({
      op: "run",
      sql: "INSERT INTO prompt_templates (id, title, userPrompt, createdAt, sortOrder) VALUES ('kept', 'Title', 'Prompt', 1, 0)"
    })
    await seed.submit({ op: "flush" })
    const damaged = bytesOf(await seed.submit({ op: "exportDb" }))
    const pageSize = (damaged[16] << 8) | damaged[17]
    damaged.fill(0xff, pageSize, pageSize * 2)
    await writeLegacyBlob(damaged)
    const engine = await bootEngine()
    await expect(addSession(engine, "blocked")).rejects.toThrow(/read-only/)
    await engine.submit({ op: "reset", preserveSettings: true })
    await expect(sessionIds(engine)).resolves.toEqual([])
    for (const table of ["model_preferences", "kv_store", "prompt_templates"]) {
      expect(
        await engine.submit({
          op: "query",
          sql: `SELECT COUNT(*) AS n FROM ${table}`
        })
      ).toEqual([{ n: 1 }])
    }
    await expect(addSession(engine, "recovered")).resolves.toBeDefined()
    await engine.submit({ op: "flush" })
    const reopened = await bootEngine()
    await expect(sessionIds(reopened)).resolves.toEqual(["recovered"])
    expect(
      await reopened.submit({
        op: "query",
        sql: "SELECT value FROM model_preferences"
      })
    ).toEqual([{ value: '{"num_ctx":4096}' }])
  })

  it("keeps the damaged source if its settings cannot be copied", async () => {
    const seed = await bootEngine()
    await addSession(seed, "kept")
    await seed.submit({
      op: "run",
      sql: "ALTER TABLE model_preferences ADD COLUMN futureSetting TEXT"
    })
    await seed.submit({
      op: "run",
      sql: "INSERT INTO model_preferences VALUES ('config', 'p::m', '{}', 1, 'kept')"
    })
    await seed.submit({ op: "flush" })
    const before = await readLegacyBlob()
    const engine = await bootEngine(unsound)
    await expect(
      engine.submit({ op: "reset", preserveSettings: true })
    ).rejects.toThrow()
    expect(await readLegacyBlob()).toEqual(before)
    await expect(sessionIds(engine)).resolves.toEqual(["kept"])
  })

  it("clears the refusal after a reset", async () => {
    await seedImage()
    const engine = await bootEngine(unsound)

    await engine.submit({ op: "reset" })

    await expect(addSession(engine, "recovered")).resolves.toBeDefined()
  })

  it("runs its own integrity check when the migration reported nothing", async () => {
    const image = await seedImage()
    // Overwrite a b-tree page with a byte pattern that is structurally invalid
    // while leaving the header intact, so the file still opens and the pragma
    // is what rejects it. This is the operator-override path: no migration ran,
    // so there is no verdict to inherit.
    const damaged = new Uint8Array(image)
    const pageSize = (damaged[16] << 8) | damaged[17]
    damaged.fill(0xff, pageSize, pageSize * 2)
    await writeLegacyBlob(damaged)

    const engine = await bootEngine()

    await expect(addSession(engine, "blocked")).rejects.toThrow(/read-only/)
  })

  it("keeps a payload that is not a database at all exportable", async () => {
    // `deserialize` accepts these bytes — SQLite validates the header lazily,
    // on first read — so the failure surfaces at the integrity check rather
    // than the open. The gate has to hold here too.
    const notADatabase = new Uint8Array(4096).fill(0x7a)
    await writeLegacyBlob(notADatabase)

    const engine = await bootEngine()

    await expect(addSession(engine, "blocked")).rejects.toThrow(/read-only/)
    expect(
      Array.from(bytesOf(await engine.submit({ op: "exportDb" })))
    ).toEqual(Array.from(notADatabase))
  })
})

describe("legacy save scheduling", () => {
  it("keeps the debounce for a fresh change", () => {
    expect(legacySaveDelay(1_000, 1_000)).toBe(1_000)
    expect(legacySaveDelay(1_000, 5_000)).toBe(1_000)
  })

  it("shortens the wait as a continuous stream of writes approaches the maximum", () => {
    expect(legacySaveDelay(0, 9_500)).toBe(500)
    expect(legacySaveDelay(0, 10_000)).toBe(0)
    expect(legacySaveDelay(0, 60_000)).toBe(0)
  })
})
