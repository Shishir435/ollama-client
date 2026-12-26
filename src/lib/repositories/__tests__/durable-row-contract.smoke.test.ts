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
import { SQLITE_DB_KEY, SQLITE_DB_NAME, SQLITE_DB_STORE } from "@/lib/constants"
import { createChatDbEngine } from "@/lib/persistence/chat-db-engine"

/**
 * Writer/reader alignment for every durable job repository.
 *
 * Each of these modules writes rows with one SQL statement and decodes them with
 * a Zod schema written by hand beside it. Nothing makes the two agree — a column
 * renamed in the INSERT, a value stored as text that the schema calls a number,
 * or an enum member added to the writer and not the reader all typecheck fine
 * and fail only at runtime, where the symptom is a job that silently vanishes
 * from recovery.
 *
 * So this drives the real engine: save through the repository, read back through
 * the repository, and require the value to survive. A schema that disagrees with
 * its own writer decodes to null, and every assertion here fails.
 */

const TIMEOUT = 25_000

const require = createRequire(import.meta.url)
const wasmPath = require.resolve("@sqlite.org/sqlite-wasm/sqlite3.wasm")
let wasmBuffer: ArrayBuffer

beforeAll(() => {
  const wasm = readFileSync(wasmPath)
  wasmBuffer = wasm.buffer.slice(
    wasm.byteOffset,
    wasm.byteOffset + wasm.byteLength
  )
})

let owner: ReturnType<typeof createChatDbEngine> | undefined

/** Stand in for the database owner; see chat-durability.smoke.test.ts. */
const installOwner = () => {
  const engine = createChatDbEngine({ wasmBinary: Promise.resolve(wasmBuffer) })
  owner = engine
  const ready = engine.submit({ op: "setBackend", backend: "legacy" })
  globalThis.__persistenceHostCall = async (request) => {
    await ready
    return engine.submit(request)
  }
}

const clearSqliteStore = (): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    const request = indexedDB.open(SQLITE_DB_NAME, 1)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(SQLITE_DB_STORE)) {
        db.createObjectStore(SQLITE_DB_STORE)
      }
    }
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(SQLITE_DB_STORE)) {
        db.close()
        resolve()
        return
      }
      const tx = db.transaction([SQLITE_DB_STORE], "readwrite")
      tx.objectStore(SQLITE_DB_STORE).delete(SQLITE_DB_KEY)
      tx.oncomplete = () => {
        db.close()
        resolve()
      }
      tx.onerror = () => {
        db.close()
        reject(tx.error)
      }
    }
  })

beforeEach(async () => {
  await clearSqliteStore()
}, TIMEOUT)

afterEach(async () => {
  try {
    // Drain the legacy debounce before the next test deletes the stored image.
    // Otherwise this owner can restore its old sessions after that deletion.
    await owner?.submit({ op: "flush" })
  } finally {
    owner = undefined
    globalThis.__persistenceHostCall = undefined
  }
}, TIMEOUT)

const boot = async () => {
  vi.resetModules()
  installOwner()
  const facade = await import("@/lib/repositories/chat-history")
  await facade.addSession({
    id: "s-rows",
    title: "Row contract",
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    messages: []
  })
  return facade
}

describe("durable job rows decode as their writers wrote them", () => {
  it(
    "reads old results and removes only the deleted chat or branch's receipts",
    async () => {
      const chat = await boot()
      const { run, query } = await import("@/lib/sqlite/db")
      const ids: number[] = []
      for (const key of ["left", "right"]) {
        const id = await chat.addMessage({
          sessionId: "s-rows",
          role: "assistant",
          timestamp: 1,
          content: key,
          agentRunId: key
        })
        ids.push(id)
        await run(
          "INSERT INTO agent_runs (id, status, checkpoint, createdAt, updatedAt, sessionId, resultMessageId) VALUES (?, 'completed', '{}', 1, 1, 's-rows', ?)",
          [key, id]
        )
        await run(
          "INSERT INTO agent_steps (runId, stepId, status, receipt, createdAt) VALUES (?, 'step', 'completed', '{}', 1)",
          [key]
        )
      }
      expect(await chat.getMessagesByIds(ids)).toMatchObject([
        { content: "left", agentRunId: "left" },
        { content: "right", agentRunId: "right" }
      ])
      await chat.deleteMessageSubtree(ids[0])
      expect(await query("SELECT runId FROM agent_steps")).toEqual([
        { runId: "right" }
      ])
      expect(await chat.getMessagesByIds(ids)).toMatchObject([
        { content: "right" }
      ])
      await chat.deleteMessagesBySession("s-rows")
      expect(await query("SELECT id FROM agent_runs")).toEqual([])
      expect(await query("SELECT runId FROM agent_steps")).toEqual([])
    },
    TIMEOUT
  )

  it(
    "resumes a compact tool-loop checkpoint after the writer is recreated",
    async () => {
      await boot()
      const repo = await import("../tool-loop-runs")
      const writer = repo.makeToolLoopRunWriter()
      const state = {
        iteration: 0,
        phase: "model" as const,
        workingMessages: [
          { role: "user" as const, content: "original evidence" }
        ],
        toolRuns: []
      }
      const run = {
        requestId: "compact-loop",
        sessionId: "s-rows",
        model: "model",
        mode: "native" as const,
        status: "running" as const,
        state,
        updatedAt: Date.now()
      }
      await writer(run)
      state.workingMessages.push({ role: "user", content: "tool result" })
      await writer({ ...run, status: "awaiting-confirmation" })
      const rows = (await owner!.submit({
        op: "query",
        sql: "SELECT state, baseMessages FROM tool_loop_runs WHERE requestId = 'compact-loop'"
      })) as { state: string; baseMessages: string }[]
      expect(rows[0].state).not.toContain("original evidence")
      expect(rows[0].baseMessages).toContain("original evidence")
      const resumed = await repo.getToolLoopRun("compact-loop")
      expect(resumed?.state.workingMessages).toEqual(state.workingMessages)
      expect(resumed?.status).toBe("awaiting-confirmation")
      const restarted = repo.makeToolLoopRunWriter()
      await restarted(resumed!)
      expect((await repo.getToolLoopRun("compact-loop"))?.state).toEqual(
        resumed?.state
      )
      await repo.deleteToolLoopRun("compact-loop")
      expect(await repo.getToolLoopRun("compact-loop")).toBeNull()
    },
    TIMEOUT
  )

  it(
    "loads an ancestor page in order and never crosses into another session",
    async () => {
      const repo = await boot()
      await repo.addSession({
        id: "other-chat",
        title: "Other",
        createdAt: 1,
        updatedAt: 1,
        messages: []
      })
      const foreign = await repo.addMessage({
        sessionId: "other-chat",
        role: "user",
        content: "foreign",
        done: true
      })
      let parentId = foreign
      const ids: number[] = []
      for (let index = 0; index < 5; index++) {
        parentId = await repo.addMessage({
          sessionId: "s-rows",
          role: "user",
          content: String(index),
          parentId,
          done: true
        })
        ids.push(parentId)
      }
      expect(
        (await repo.getMessageAncestorPage("s-rows", parentId, 3)).map(
          (message) => message.id
        )
      ).toEqual(ids.slice(-3))
      expect(
        (await repo.getMessageAncestorPage("s-rows", parentId, 50)).map(
          (message) => message.id
        )
      ).toEqual(ids)
    },
    TIMEOUT
  )

  it(
    "finds files attached anywhere on a branch, and none from its siblings",
    async () => {
      const repo = await boot()
      const say = (content: string, parentId?: number) =>
        repo.addMessage({
          sessionId: "s-rows",
          role: "user",
          content,
          ...(parentId !== undefined && { parentId }),
          done: true
        })
      const attach = (messageId: number, fileId: string, fileType: string) =>
        repo.bulkAddFiles([
          {
            fileId,
            sessionId: "s-rows",
            messageId,
            fileType,
            fileName: fileId,
            fileSize: 1,
            processedAt: 1,
            data: new Uint8Array([1])
          }
        ])
      const root = await say("root")
      await attach(root, "report", "application/pdf")
      await attach(root, "photo", "image/png")
      const other = await say("another reply", root)
      await attach(other, "sibling", "application/pdf")
      let leaf = root
      for (let index = 0; index < 60; index++)
        leaf = await say(String(index), leaf)
      await attach(leaf, "notes", "text/plain")

      expect(await repo.getAttachedFileIds("s-rows", leaf)).toEqual([
        "report",
        "notes"
      ])
      expect(await repo.getAttachedFileIds("other-chat", leaf)).toEqual([])
    },
    TIMEOUT
  )

  it(
    "finds pages used anywhere on a branch, and none from its siblings",
    async () => {
      const repo = await boot()
      const { run } = await import("@/lib/sqlite/db")
      const { getPagesUsedFromTabs, getUsedPages } =
        await import("@/lib/repositories/turn-runs")
      const say = (content: string, parentId?: number) =>
        repo.addMessage({
          sessionId: "s-rows",
          role: "user",
          content,
          ...(parentId !== undefined && { parentId }),
          done: true
        })
      const tab = (id: string) => ({
        id,
        title: `Tab ${id}`,
        revision: "r",
        page: { address: `address-${id}`, view: `view-${id}` }
      })
      const ask = async (messageId: number, receipt: unknown) =>
        run(
          `INSERT INTO turn_runs(id, sessionId, mode, model, status, request,
             contextReceipt, userMessageId, createdAt, updatedAt)
           VALUES (?, 's-rows', 'new', 'm', 'completed', '{}', ?, ?, 1, 1)`,
          [
            `turn-${messageId}`,
            receipt === null ? null : JSON.stringify(receipt),
            messageId
          ]
        )
      const root = await say("root")
      await ask(root, { selection: { tabs: [tab("7")] } })
      await ask(await say("another reply", root), {
        selection: { tabs: [tab("8")] }
      })
      let leaf = await say("no page", root)
      await ask(leaf, { selection: { tabs: [] } })
      for (const receipt of [null, { sources: [] }]) {
        leaf = await say("older turn", leaf)
        await ask(leaf, receipt)
      }
      for (let index = 0; index < 60; index++)
        leaf = await say(String(index), leaf)
      await ask(leaf, { selection: { tabs: [tab("9")] } })

      expect(await getUsedPages("s-rows", leaf)).toEqual([tab("9"), tab("7")])
      expect(await getUsedPages("other-chat", leaf)).toEqual([])
      expect(
        await getPagesUsedFromTabs("s-rows", ["8", "9", "12"]),
        "an untick covers every branch"
      ).toEqual(expect.arrayContaining([tab("8").page, tab("9").page]))
      expect(await getPagesUsedFromTabs("s-rows", ["8", "9"])).toHaveLength(2)
      expect(await getPagesUsedFromTabs("other-chat", ["8"])).toEqual([])
    },
    TIMEOUT
  )

  it(
    "rebuilds cleared live messages while refusing pre-clear and deleted-message writers",
    async () => {
      const facade = await boot()
      const { vectorDb } = await import("@/lib/embeddings/db")
      const { storeVector, clearAllVectors } =
        await import("@/lib/embeddings/storage")
      const { fenceMessageVectors, reopenClearedMessages } =
        await import("@/lib/embeddings/message-revisions")
      await vectorDb.messageState.clear()
      await vectorDb.deletedSessions.clear()
      const id = await facade.addMessage({
        sessionId: "s-rows",
        role: "user",
        content: "A useful remembered preference",
        timestamp: 1,
        done: true
      })
      const old = (await facade.getMessageForIndexing(id))!
      const metadata = {
        type: "chat" as const,
        source: "chat",
        sessionId: "s-rows",
        messageId: id,
        messageRevision: old.revision,
        messageIndexToken: old.token,
        timestamp: 1,
        embeddingModel: "test",
        embeddingProviderId: "ollama",
        embeddingDim: 2
      }
      expect(await storeVector("old chunk", [1, 0], metadata)).toBeGreaterThan(
        0
      )
      await clearAllVectors("chat")
      // A job still queued from before the clear asks for the message here.
      expect(await facade.getMessageForIndexing(id)).toBeUndefined()
      await reopenClearedMessages()
      const rebuilt = (await facade.getMessageForIndexing(id))!
      expect(rebuilt.token).not.toBe(old.token)
      expect(await storeVector("held before clear", [1, 0], metadata)).toBe(0)
      expect(
        await storeVector("rebuilt chunk", [1, 0], {
          ...metadata,
          messageIndexToken: rebuilt.token
        })
      ).toBeGreaterThan(0)
      // A deletion can be fenced before its SQLite delete reaches the owner.
      await fenceMessageVectors([id])
      await clearAllVectors("chat")
      await reopenClearedMessages()
      expect(await facade.getMessageForIndexing(id)).toBeUndefined()
      await facade.deleteMessageSubtree(id)
      expect(
        await storeVector("held before delete", [1, 0], {
          ...metadata,
          messageIndexToken: rebuilt.token
        })
      ).toBe(0)
    },
    TIMEOUT
  )

  it(
    "repairs an edit fence after its canonical transaction rolled back",
    async () => {
      const facade = await boot()
      const db = await import("@/lib/sqlite/db")
      const { vectorDb } = await import("@/lib/embeddings/db")
      const { fenceMessageVectors } =
        await import("@/lib/embeddings/message-revisions")
      await vectorDb.messageState.clear()
      const id = await facade.addMessage({
        sessionId: "s-rows",
        role: "user",
        content: "original preference",
        timestamp: 1,
        done: true
      })
      const original = (await facade.getMessageForIndexing(id))!
      await expect(
        db.withTransaction(async (tx) => {
          await fenceMessageVectors([id], "editing")
          await tx.run("UPDATE messages SET content = ? WHERE id = ?", [
            "rolled back preference",
            id
          ])
          throw new Error("rollback")
        })
      ).rejects.toThrow("rollback")
      const recovered = (await facade.getMessageForIndexing(id))!
      expect(recovered.message.content).toBe("original preference")
      expect(recovered.revision).toBe(original.revision)
      expect(recovered.token).not.toBe(original.token)
    },
    TIMEOUT
  )

  it(
    "keeps saved agent results out of memory indexing",
    async () => {
      const facade = await boot()
      const jobs = await import("@/lib/repositories/message-index-jobs")
      const id = await facade.addMessage({
        sessionId: "s-rows",
        role: "assistant",
        content: "AGENT-RESULT-CANARY",
        timestamp: 1,
        done: true,
        agentRunId: "run-memory"
      })
      expect(await jobs.listAgentResultMessageIds()).toContain(id)
      expect(await facade.getMessageForIndexing(id)).toBeUndefined()
      for (const job of await jobs.listMessageIndexJobs())
        await jobs.acknowledgeMessageIndexJob(job)
      await jobs.queueMessageIndexJobs([id])
      await jobs.queueMessageIndexJobs([], true)
      expect(
        (await jobs.listMessageIndexJobs()).map((job) => job.messageId)
      ).not.toContain(id)
      await facade.deleteMessageSubtree(id)
    },
    TIMEOUT
  )

  it(
    "recovers id-only indexing jobs and preserves newer edits during acknowledgement",
    async () => {
      const facade = await boot()
      const jobs = await import("@/lib/repositories/message-index-jobs")
      const db = await import("@/lib/sqlite/db")
      const messageId = await facade.addMessage({
        sessionId: "s-rows",
        role: "assistant",
        content: "INDEX-CANARY",
        timestamp: 1,
        done: false
      })
      expect(await jobs.listMessageIndexJobs()).toEqual([])
      await facade.updateMessage(messageId, {
        content: "INDEX-CANARY final",
        done: true
      })
      const [original] = await jobs.listMessageIndexJobs()
      expect(original.messageId).toBe(messageId)
      await db.flushSave()
      installOwner()
      expect(await jobs.listMessageIndexJobs()).toEqual([original])
      await facade.updateMessage(messageId, { content: "corrected preference" })
      await jobs.acknowledgeMessageIndexJob(original)
      const [edited] = await jobs.listMessageIndexJobs()
      expect(edited.messageId).toBe(messageId)
      expect(edited.token).not.toBe(original.token)
      await jobs.acknowledgeMessageIndexJob(edited)
      expect(await jobs.listMessageIndexJobs()).toEqual([])
      await jobs.queueMessageIndexJobs([], true)
      expect(await jobs.listMessageIndexJobs()).toHaveLength(1)
      await facade.deleteMessageSubtree(messageId)
      expect(await jobs.listMessageIndexJobs()).toEqual([])
      expect(
        await db.query(
          "SELECT messageId FROM vector_cleanup_receipts WHERE messageId = ?",
          [messageId]
        )
      ).toEqual([{ messageId }])
    },
    TIMEOUT
  )
  it(
    "round-trips an ingestion run through both of its readers",
    async () => {
      await boot()
      const repo = await import("@/lib/repositories/ingestion-runs")
      const value = {
        id: "ing-1",
        fileId: "file-1",
        knowledgeSetId: "set-1",
        fileName: "notes.txt",
        status: "running" as const,
        phase: "embedding" as const,
        autoEmbed: true,
        failure: undefined,
        createdAt: 10,
        updatedAt: 11
      }

      await repo.saveIngestionRun(value)

      await expect(repo.getIngestionRun("ing-1")).resolves.toEqual(value)
      // `autoEmbed` is stored as an integer; a schema calling it a boolean would
      // drop the row here rather than at the point some resume path needs it.
      await expect(repo.listIncompleteIngestionRuns()).resolves.toEqual([value])
      await expect(repo.listFailedIndexingFileIds()).resolves.toEqual([])
      const failed = {
        ...value,
        status: "completed" as const,
        phase: "completed" as const,
        failure: "Embedding failed"
      }
      await repo.saveIngestionRun({ ...failed, id: "ing-2", fileId: "file-2" })
      await repo.saveIngestionRun({ ...failed, id: "ing-3", fileId: "file-3" })
      /** A later successful retry clears the failure for that file. */
      await repo.saveIngestionRun({
        ...failed,
        id: "ing-4",
        fileId: "file-3",
        failure: undefined,
        createdAt: 20
      })
      await expect(repo.listFailedIndexingFileIds()).resolves.toEqual([
        "file-2"
      ])
      await expect(repo.hasIngestionRun("missing")).resolves.toBe(false)
      await expect(repo.hasIngestionRun("ing-1")).resolves.toBe(true)
      await owner!.submit({
        op: "run",
        sql: "UPDATE ingestion_runs SET phase = ? WHERE id = ?",
        bind: ["unreadable-phase", "ing-1"]
      })
      await expect(repo.getIngestionRun("ing-1")).resolves.toBeNull()
      // Corruption cannot make owned staging look safe for a page to discard.
      await expect(repo.hasIngestionRun("ing-1")).resolves.toBe(true)
    },
    TIMEOUT
  )

  it(
    "round-trips a model pull run, including its structured failure",
    async () => {
      await boot()
      const repo = await import("@/lib/repositories/model-pull-runs")
      const value = {
        id: "pull-1",
        model: "llama3",
        providerId: "ollama",
        status: "running" as const,
        statusText: "downloading",
        progress: 0.5,
        failure: undefined,
        createdAt: 20,
        updatedAt: 21
      }

      await repo.saveModelPullRun(value)

      await expect(repo.getModelPullRun("pull-1")).resolves.toEqual(value)
      await expect(repo.listActiveModelPullRuns()).resolves.toEqual([value])
      await expect(
        repo.findActiveModelPullRun("llama3", "ollama")
      ).resolves.toEqual(value)

      const failed = {
        ...value,
        status: "failed" as const,
        failure: {
          status: 500,
          message: "Provider unavailable",
          kind: "provider" as const
        }
      }
      await repo.saveModelPullRun(failed)
      await expect(repo.getModelPullRun("pull-1")).resolves.toEqual(failed)
    },
    TIMEOUT
  )

  it(
    "round-trips a tool-loop checkpoint at an approval boundary",
    async () => {
      await boot()
      const repo = await import("@/lib/repositories/tool-loop-runs")
      const value = {
        requestId: "req-1",
        sessionId: "s-rows",
        model: "llama3",
        providerId: "ollama",
        mode: "native" as const,
        status: "awaiting-confirmation" as const,
        state: {
          iteration: 2,
          phase: "tools",
          workingMessages: [{ role: "user", content: "hi" }],
          toolRuns: []
        },
        updatedAt: 30
      }

      await repo.saveToolLoopRun(value as never)

      const restored = await repo.getToolLoopRun("req-1")
      expect(restored).toMatchObject({
        requestId: "req-1",
        mode: "native",
        status: "awaiting-confirmation",
        updatedAt: 30
      })
      expect(restored?.state).toMatchObject({ iteration: 2 })
    },
    TIMEOUT
  )

  it(
    "restores checkpoint attachment bytes as a real typed array",
    async () => {
      await boot()
      const repo = await import("@/lib/repositories/tool-loop-runs")
      const attachment = {
        fileId: "f-1",
        fileName: "notes.txt",
        fileType: "text/plain",
        fileSize: 3,
        processedAt: 1,
        data: Uint8Array.from([7, 8, 9])
      }

      await repo.saveToolLoopRun({
        requestId: "req-bytes",
        sessionId: "s-rows",
        model: "llama3",
        mode: "native",
        status: "running",
        state: {
          iteration: 1,
          phase: "model",
          workingMessages: [
            { role: "user", content: "see attached", attachments: [attachment] }
          ],
          toolRuns: []
        },
        updatedAt: 50
      } as never)

      const restored = await repo.getToolLoopRun("req-bytes")
      const data = restored?.state.workingMessages[0]?.attachments?.[0]?.data

      // A checkpoint is stored with JSON.stringify, which turns a Uint8Array
      // into `{"0":7,"1":8,"2":9}`. The old cast asserted it was still a typed
      // array, so a resumed loop handed a plain object to everything reading
      // `.byteLength` or building a Blob from it.
      expect(data).toBeInstanceOf(Uint8Array)
      expect(Array.from(data as Uint8Array)).toEqual([7, 8, 9])
    },
    TIMEOUT
  )

  it(
    "reports a checkpoint whose stored shape is wrong instead of losing it",
    async () => {
      await boot()
      const repo = await import("@/lib/repositories/tool-loop-runs")
      const db = await import("@/lib/sqlite/db")
      await repo.saveToolLoopRun({
        requestId: "req-bad",
        sessionId: "s-rows",
        model: "llama3",
        mode: "native",
        status: "running",
        state: {
          iteration: 1,
          phase: "model",
          workingMessages: [],
          toolRuns: []
        },
        updatedAt: 40
      } as never)
      // A mode this build has never heard of, as a newer version would leave.
      await db.run("UPDATE tool_loop_runs SET mode = ? WHERE requestId = ?", [
        "parallel-native",
        "req-bad"
      ])

      // Raised, not skipped: the caller is mid-resume and has to be told the
      // turn cannot be continued rather than handed a silent null.
      await expect(repo.getToolLoopRun("req-bad")).rejects.toThrow(
        /tool-loop checkpoint is invalid/
      )
    },
    TIMEOUT
  )

  it(
    "quarantines a turn row whose columns do not decode",
    async () => {
      await boot()
      const turns = await import("@/lib/repositories/turn-runs")
      const db = await import("@/lib/sqlite/db")
      await db.run(
        `INSERT INTO turn_runs
           (id, sessionId, mode, model, providerId, status, request, createdAt, updatedAt)
         VALUES ('t-bad', 's-rows', 'new', 'llama3', NULL, 'submitted', '{}', 1, 1)`
      )
      // `createdAt` is declared INTEGER but SQLite stores what it is given.
      await db.run("UPDATE turn_runs SET createdAt = ? WHERE id = ?", [
        "not-a-number",
        "t-bad"
      ])

      await expect(turns.getIncompleteTurnRuns()).resolves.toEqual([])

      // Settled rather than skipped, or recovery would re-read and re-reject it
      // on every boot forever.
      const rows = (await db.query(
        "SELECT status FROM turn_runs WHERE id = 't-bad'"
      )) as Array<{ status: string }>
      expect(rows[0]?.status).toBe("failed")
    },
    TIMEOUT
  )
})
