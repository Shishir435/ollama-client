import sqlite3InitModule, {
  type Database,
  type SAHPoolUtil,
  type Sqlite3Static
} from "@sqlite.org/sqlite-wasm"
import { ensureAgentRunLinkageIndexes } from "@/lib/sqlite/migrations/add-agent-run-chat-linkage"
import { asMigrationDatabase } from "@/lib/sqlite/migrations/database"
import {
  LATEST_SCHEMA_VERSION,
  repairSchemaDrift,
  runMigrations,
  setSchemaVersion
} from "@/lib/sqlite/migrations/migration-runner"
import { SCHEMA_SQL } from "@/lib/sqlite/schema"
import {
  countDurableTables,
  DURABLE_TABLES,
  type DurableTable,
  type IntegrityReport,
  isSoundDatabase,
  readIntegrityReport,
  tableExistsSql
} from "./durable-tables"
import {
  clearRollbackCopy,
  recoverFailedReplacement,
  recoverInterruptedImport,
  stageRollbackCopy
} from "./import-rollback"
import {
  deleteLegacyBlob,
  type LegacyBlobDb,
  openLegacyBlobDb,
  writeLegacyBlob
} from "./legacy-blob-db"
import type {
  CountsResult,
  ImportResult,
  PersistenceBackendMode,
  PersistenceOp,
  QueryRow,
  RunResult,
  SqlValue,
  SurveyResult
} from "./protocol"
import { PersistenceOpSchema } from "./protocol"
import { settleRestoredWork } from "./restored-work"
import { createTemporaryDb, namesTemporaryChat } from "./temporary-db"

type ImportRequest = Extract<PersistenceOp, { op: "importDb" }>

/**
 * The chat-history database engine. One instance exists per browser session,
 * inside the worker the persistence host owns
 * (src/lib/persistence/chat-db-worker.ts) — this module is the engine itself,
 * split out so it can be driven in-process by tests, where no Worker and no
 * OPFS exist.
 *
 * Two backends, one engine, one writer:
 *
 *   "opfs"   — production. One database behind the opfs-sahpool VFS. All writes
 *              are incremental page writes; no full-database export on any hot
 *              path.
 *   "legacy" — the historical blob, in WASM memory and persisted to IndexedDB
 *              as one image (see legacy-blob-db.ts). Only reached by a profile
 *              whose migration has not completed, or one pinned there by the
 *              operator override.
 *
 * Beside either one sits an in-memory database for temporary chats, which holds
 * every statement that names one (see temporary-db.ts). It is not a backend: it
 * is never flushed, exported, counted or migrated.
 *
 * Concurrency model: ops execute strictly serially. A transaction lease
 * (txBegin/txCommit/txRollback with a client token) parks every op that does
 * not carry the active token, so one client's multi-statement transaction can
 * never interleave with another client's statements. Within one op the engine
 * is atomic, which is what makes run's lastInsertRowid race-free.
 */

const DB_PATH = "/chat-history.sqlite"
/**
 * Scratch path an incoming database is verified in before it is allowed to
 * replace DB_PATH. Never opened by anything but the verification probe.
 */
const PROBE_PATH = "/chat-history-import-probe.sqlite"

const TX_LEASE_TIMEOUT_MS = 15_000
const SETTINGS_TABLES = [
  "model_preferences",
  "prompt_templates",
  "kv_store"
] as const

type Context =
  | { backend: "opfs"; db: Database; pool: SAHPoolUtil }
  | { backend: "legacy"; db: Database; legacy: LegacyBlobDb }

export interface ChatDbEngineOptions {
  /** The sqlite3.wasm bytes. A promise so the engine can be created before the
   * host has finished fetching them. */
  wasmBinary: Promise<ArrayBuffer>
  onError?: (message: string) => void
}

export interface ChatDbEngine {
  /** Run one op. Serialization and the transaction lease are handled inside. */
  submit: (request: unknown) => Promise<unknown>
}

export const createChatDbEngine = (
  options: ChatDbEngineOptions
): ChatDbEngine => {
  const reportError = options.onError ?? (() => {})

  let sqlite3Promise: Promise<Sqlite3Static> | null = null
  let poolPromise: Promise<SAHPoolUtil> | null = null
  let contextPromise: Promise<Context> | null = null
  let backend: PersistenceBackendMode = "opfs"
  // What the migration already learned about this same image, so the legacy
  // open does not repeat a full integrity scan on the same boot.
  let legacyIntegrityHint: IntegrityReport | undefined

  let activeTx: string | null = null
  // The database the open transaction runs on, and whether it changed the disk.
  let txDb: Database | null = null
  let txWroteDisk = false
  let txLeaseTimer: ReturnType<typeof setTimeout> | null = null
  // A legacy-backed transaction defers its save until commit, the same way the
  // per-statement path defers behind the debounce.
  let legacyDirtyInTx = false

  const loadSqlite3 = (): Promise<Sqlite3Static> => {
    if (!sqlite3Promise) {
      sqlite3Promise = (async () => {
        const wasmBinary = await options.wasmBinary
        // The published typings declare init() without arguments, but the
        // runtime accepts an Emscripten config; wasmBinary avoids any fetch
        // inside the worker (bundler ?url assets inline as data: URLs in MV2
        // iife output, which Firefox's fetch rejects).
        return (
          sqlite3InitModule as unknown as (config: {
            wasmBinary: ArrayBuffer
            print: (message: string) => void
            printErr: (message: string) => void
          }) => Promise<Sqlite3Static>
        )({
          wasmBinary,
          print: () => {},
          printErr: (message: string) => reportError(message)
        })
      })()
    }
    return sqlite3Promise
  }

  /**
   * The OPFS pool, opened on demand.
   *
   * Lazy on purpose: a profile serving from the legacy blob has no OPFS
   * database and should not have a pool of preallocated files installed on its
   * behalf. The pool is still needed there for one thing — the import probe —
   * and that is a user-initiated restore, not a boot cost.
   */
  const getPool = (): Promise<SAHPoolUtil> => {
    if (!poolPromise) {
      const attempt = (async () => {
        const sqlite3 = await loadSqlite3()
        return sqlite3.installOpfsSAHPoolVfs({
          name: "chat-history-pool",
          initialCapacity: 6
        })
      })().catch((error: unknown) => {
        if (poolPromise === attempt) poolPromise = null
        throw error
      })
      poolPromise = attempt
    }
    return poolPromise
  }

  // A rejected context must never stay cached: the next op (including a
  // migration retry) has to re-attempt the open instead of replaying the
  // original failure until the engine is recreated.
  const selfClearing = (promise: Promise<Context>): Promise<Context> => {
    const tracked = promise.catch((error: unknown) => {
      if (contextPromise === tracked) contextPromise = null
      throw error
    })
    return tracked
  }

  const openOpfsContext = async (): Promise<Context> => {
    const pool = await getPool()
    // Before anything opens the database: a rollback copy left behind by a
    // replacement that never finished has to win over the half-written file it
    // was protecting.
    //
    // A failure here is not survivable by opening the database anyway. The copy
    // stays on disk, so a later boot will restore it — everything read in
    // between would be incomplete history, and everything written would be
    // discarded. So the open fails instead. The cached context is cleared on
    // rejection, so the next request retries the recovery, and making room
    // first handles the one transient cause worth retrying in-line: a pool with
    // no free slot.
    try {
      await ensureFreeSlots(pool, 1)
      await recoverInterruptedImport(pool, DB_PATH)
    } catch (error) {
      throw new Error(
        `Cannot restore the chat database after an interrupted replacement: ${
          error instanceof Error ? error.message : String(error)
        }`,
        { cause: error }
      )
    }
    const db = new pool.OpfsSAHPoolDb(DB_PATH)
    initializeSchema(db)
    return { backend: "opfs", db, pool }
  }

  const openLegacyContext = async (): Promise<Context> => {
    const sqlite3 = await loadSqlite3()
    const legacy = await openLegacyBlobDb(sqlite3, {
      knownIntegrity: legacyIntegrityHint,
      onWarning: (message, detail) =>
        reportError(detail ? `${message} ${JSON.stringify(detail)}` : message)
    })
    return { backend: "legacy", db: legacy.db, legacy }
  }

  const openContext = (): Promise<Context> => {
    if (!contextPromise) {
      contextPromise = selfClearing(
        backend === "legacy" ? openLegacyContext() : openOpfsContext()
      )
    }
    return contextPromise
  }

  const reopenOpfsContext = (pool: SAHPoolUtil): Promise<Context> => {
    contextPromise = selfClearing(
      (async () => {
        const reopened = new pool.OpfsSAHPoolDb(DB_PATH)
        initializeSchema(reopened)
        return { backend: "opfs" as const, db: reopened, pool }
      })()
    )
    return contextPromise
  }

  const closeContext = async (): Promise<void> => {
    const current = contextPromise
    contextPromise = null
    if (!current) return
    const context = await current.catch(() => null)
    if (!context) return
    if (context.backend === "legacy") {
      context.legacy.close()
      return
    }
    context.db.close()
  }

  // -------------------------------------------------------------------------
  // Statements
  // -------------------------------------------------------------------------

  const queryNumber = (db: Database, sql: string): number => {
    let value = 0
    db.exec({
      sql,
      callback: (row) => {
        value = Number((row as unknown[])[0])
      }
    })
    return value
  }

  const initializeSchema = (db: Database): void => {
    const compat = asMigrationDatabase(db)
    const hasSessions =
      queryNumber(
        db,
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'sessions'"
      ) > 0
    // Every statement in SCHEMA_SQL is IF NOT EXISTS, so it runs on every open:
    // on a fresh database it creates everything, and on an existing one it fills
    // in whatever is absent.
    //
    // It used to run only when `sessions` was missing, which meant a table added
    // to the schema without a paired migration never reached a profile that
    // already had `sessions`. chunk_feedback arrived that way in 0.10.0, so
    // profiles created on 0.6.0-0.9.x have been missing it since — the drift
    // repair below only knows about tool_loop_runs and prompt_templates.
    //
    // The version stamp stays gated: only a database that did not exist a moment
    // ago is at the latest schema by construction. Stamping an old one would skip
    // the forward migrations it still needs.
    db.exec(SCHEMA_SQL)
    if (!hasSessions) {
      ensureAgentRunLinkageIndexes(compat)
      setSchemaVersion(compat, LATEST_SCHEMA_VERSION)
    }
    db.exec("PRAGMA foreign_keys=ON")
    // Version-gated forward migrations plus drift repair.
    runMigrations(compat)
    repairSchemaDrift(compat)
  }

  const runQuery = (db: Database, sql: string, bind?: SqlValue[]): QueryRow[] =>
    db.exec({
      sql,
      ...(bind && bind.length > 0 ? { bind: bind as never } : {}),
      returnValue: "resultRows",
      rowMode: "object"
    }) as unknown as QueryRow[]

  const runStatement = (
    db: Database,
    sql: string,
    bind?: SqlValue[]
  ): RunResult => {
    db.exec({
      sql,
      ...(bind && bind.length > 0 ? { bind: bind as never } : {})
    })
    // Same op, same connection — atomic relative to every other client.
    return {
      lastInsertRowid: queryNumber(db, "SELECT last_insert_rowid()"),
      changes: queryNumber(db, "SELECT changes()")
    }
  }

  const tableExists = (db: Database, table: DurableTable): boolean =>
    queryNumber(db, tableExistsSql(table)) > 0

  const counts = (db: Database): CountsResult => {
    const tables = countDurableTables(
      (sql) => queryNumber(db, sql),
      (table) => tableExists(db, table)
    )
    return {
      sessions: tables.sessions ?? 0,
      messages: tables.messages ?? 0,
      tables
    }
  }

  const integrity = (db: Database): IntegrityReport =>
    readIntegrityReport((sql) => {
      const rows: unknown[][] = []
      db.exec({
        sql,
        callback: (row) => {
          rows.push(row as unknown[])
        }
      })
      return rows
    })

  /** An import needs room for the verification probe and the rollback copy
   * beside the live database. The pool does not grow on its own. */
  const ensureFreeSlots = async (
    pool: SAHPoolUtil,
    needed: number
  ): Promise<void> => {
    const free = pool.getCapacity() - pool.getFileCount()
    if (free >= needed) return
    await pool.addCapacity(needed - free + 1)
  }

  /**
   * Import a candidate database to the scratch path and report its integrity.
   *
   * Any failure here — a truncated file, a payload that is not a database at
   * all, no room in the pool — leaves the live database untouched, which is the
   * whole point of doing this before the replacement rather than after.
   */
  const verifyImportCandidate = async (
    pool: SAHPoolUtil,
    bytes: ArrayBuffer
  ): Promise<IntegrityReport> => {
    pool.unlink(PROBE_PATH)
    await ensureFreeSlots(pool, 1)
    // Owns the scratch file's whole lifetime, including the failure paths. The
    // caller's cleanup ran only after the rollback copy was staged, so a payload
    // that imported but would not open left the scratch file linked and holding
    // one of the pool's fixed slots.
    try {
      await pool.importDb(PROBE_PATH, new Uint8Array(bytes))
      const probe = new pool.OpfsSAHPoolDb(PROBE_PATH)
      try {
        // Read before any schema runner sees the file: migrations write, and
        // writing into a corrupt database turns a rejectable import into a
        // damaged one.
        return integrity(probe)
      } finally {
        probe.close()
      }
    } finally {
      pool.unlink(PROBE_PATH)
    }
  }

  /**
   * The legacy equivalent, in memory.
   *
   * A profile on the blob has no OPFS database, and installing a pool of
   * preallocated files to inspect a payload it may reject would be a large side
   * effect for a read. Deserializing the candidate gives the same guarantee —
   * nothing is replaced until the incoming file is known to be sound — on the
   * same engine.
   */
  const verifyLegacyCandidate = async (
    bytes: ArrayBuffer
  ): Promise<IntegrityReport> => {
    const sqlite3 = await loadSqlite3()
    const probe = new sqlite3.oo1.DB(":memory:")
    const pointer = sqlite3.wasm.allocFromTypedArray(new Uint8Array(bytes))
    try {
      probe.checkRc(
        sqlite3.capi.sqlite3_deserialize(
          probe.pointer as number,
          "main",
          pointer,
          bytes.byteLength,
          bytes.byteLength,
          sqlite3.capi.SQLITE_DESERIALIZE_FREEONCLOSE
        )
      )
      return integrity(probe)
    } catch (error) {
      // A payload that is not a database at all fails at the open or at the
      // pragma with SQLITE_NOTADB rather than reporting rows. That is a verdict,
      // not an exception to propagate: reported as one, the caller rejects the
      // restore the same way it rejects a corrupt-but-readable file, and the
      // live database is equally untouched either way.
      return {
        integrityCheck:
          error instanceof Error
            ? error.message
            : `integrity_check failed: ${String(error)}`,
        foreignKeyViolations: 0
      }
    } finally {
      probe.close()
    }
  }

  // -------------------------------------------------------------------------
  // Transaction lease
  // -------------------------------------------------------------------------

  const clearTxLease = (): void => {
    activeTx = null
    txDb = null
    txWroteDisk = false
    if (txLeaseTimer) {
      clearTimeout(txLeaseTimer)
      txLeaseTimer = null
    }
  }

  const startTxLease = (token: string, db: Database): void => {
    activeTx = token
    txDb = db
    txLeaseTimer = setTimeout(() => {
      reportError("transaction lease expired; rolling back")
      try {
        txDb?.exec("ROLLBACK")
      } catch {
        // no open transaction left to roll back
      }
      legacyDirtyInTx = false
      clearTxLease()
      void pump()
    }, TX_LEASE_TIMEOUT_MS)
  }

  // -------------------------------------------------------------------------
  // Temporary chats
  // -------------------------------------------------------------------------

  const temporary = createTemporaryDb(async () => {
    const sqlite3 = await loadSqlite3()
    const db = new sqlite3.oo1.DB(":memory:")
    initializeSchema(db)
    return db
  })

  /**
   * The database a statement belongs to.
   *
   * A transaction opens on disk before anything says which chat it is about.
   * The first statement that names a temporary chat moves the whole transaction
   * to memory, so later statements in it that bind only text land there too. One
   * that already changed the disk is refused rather than split.
   */
  const databaseFor = async (
    context: Context,
    request: Extract<PersistenceOp, { op: "query" | "run" }>
  ): Promise<Database> => {
    if (txDb && txDb !== context.db) return txDb
    if (!namesTemporaryChat(request.bind)) return context.db
    const db = await temporary.open()
    if (!txDb) return db
    if (txWroteDisk)
      throw new Error("A temporary chat cannot share a transaction with disk")
    txDb.exec("ROLLBACK")
    txDb = db
    db.exec("BEGIN IMMEDIATE")
    return db
  }

  /**
   * Every write path funnels through here. A profile whose file is damaged
   * keeps its reads, its backup export and its diagnostics; what it loses is
   * the ability to write, because the alternative is a serving path that looks
   * healthy while it edits a file that is already broken.
   */
  const assertWritable = (context: Context): void => {
    if (context.backend !== "legacy") return
    const reason = context.legacy.readOnlyReason
    if (!reason) return
    throw new Error(
      `Chat history is read-only: the stored database failed integrity_check (${reason}). Export a backup and reset the database to continue.`
    )
  }

  // -------------------------------------------------------------------------
  // Ops
  // -------------------------------------------------------------------------

  const switchBackend = async (
    request: Extract<PersistenceOp, { op: "setBackend" }>
  ): Promise<null> => {
    if (backend !== request.backend) {
      await closeContext()
      backend = request.backend
    }
    legacyIntegrityHint = request.integrity
    await openContext()
    return null
  }

  const executeRun = async (
    context: Context,
    request: Extract<PersistenceOp, { op: "run" }>
  ) => {
    const db = await databaseFor(context, request)
    if (db !== context.db) {
      temporary.assertLive(request.bind)
      return runStatement(db, request.sql, request.bind)
    }
    assertWritable(context)
    if (activeTx) txWroteDisk = true
    const result = runStatement(db, request.sql, request.bind)
    if (context.backend === "legacy") {
      if (activeTx) legacyDirtyInTx = true
      else context.legacy.markDirty()
    }
    return result
  }

  const beginTransaction = (
    context: Context,
    request: Extract<PersistenceOp, { op: "txBegin" }>
  ): null => {
    assertWritable(context)
    context.db.exec("BEGIN IMMEDIATE")
    legacyDirtyInTx = false
    startTxLease(request.token, context.db)
    return null
  }

  const commitTransaction = (context: Context): null => {
    try {
      txDb?.exec("COMMIT")
      if (context.backend === "legacy" && legacyDirtyInTx)
        context.legacy.markDirty()
    } finally {
      legacyDirtyInTx = false
      clearTxLease()
    }
    return null
  }

  const rollbackTransaction = (): null => {
    try {
      txDb?.exec("ROLLBACK")
    } finally {
      legacyDirtyInTx = false
      clearTxLease()
    }
    return null
  }

  const flushContext = async (context: Context): Promise<null> => {
    if (context.backend === "legacy") await context.legacy.flush()
    return null
  }

  const exportContextDb = async (context: Context) => {
    if (context.backend === "legacy") {
      const image = context.legacy.exportImage()
      return image.buffer.slice(
        image.byteOffset,
        image.byteOffset + image.byteLength
      )
    }
    const bytes = await context.pool.exportFile(DB_PATH)
    return bytes.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength
    )
  }

  const surveyDatabase = async (
    request: Extract<PersistenceOp, { op: "surveyDb" }>
  ): Promise<SurveyResult> => {
    const pool = await getPool()
    pool.unlink(PROBE_PATH)
    await ensureFreeSlots(pool, 1)
    try {
      await pool.importDb(PROBE_PATH, new Uint8Array(request.bytes))
      const sourceDb = new pool.OpfsSAHPoolDb(PROBE_PATH)
      try {
        return {
          ...counts(sourceDb),
          schemaVersion: queryNumber(sourceDb, "PRAGMA user_version"),
          integrity: integrity(sourceDb)
        } satisfies SurveyResult
      } finally {
        sourceDb.close()
      }
    } finally {
      pool.unlink(PROBE_PATH)
    }
  }

  const importLegacyDatabase = async (
    _context: Extract<Context, { backend: "legacy" }>,
    { bytes, restored }: ImportRequest
  ): Promise<ImportResult> => {
    const report = await verifyLegacyCandidate(bytes)
    if (!isSoundDatabase(report)) {
      throw new Error(
        `Imported database failed integrity_check: ${report.integrityCheck}`
      )
    }
    await writeLegacyBlob(new Uint8Array(bytes))
    await closeContext()
    legacyIntegrityHint = report
    const fresh = await openContext()
    if (restored) settleRestoredWork(fresh.db)
    if (restored && fresh.backend === "legacy") {
      fresh.legacy.markDirty()
      await fresh.legacy.flush()
    }
    return { ...counts(fresh.db), integrity: report } satisfies ImportResult
  }

  const importOpfsDatabase = async (
    context: Extract<Context, { backend: "opfs" }>,
    { bytes, restored }: ImportRequest
  ): Promise<ImportResult> => {
    const { db, pool } = context
    const report = await verifyImportCandidate(pool, bytes)
    if (!isSoundDatabase(report)) {
      throw new Error(
        `Imported database failed integrity_check: ${report.integrityCheck}`
      )
    }
    db.close()
    contextPromise = null
    await ensureFreeSlots(pool, 1)
    const rollback = await stageRollbackCopy(pool, DB_PATH)
    try {
      await pool.importDb(DB_PATH, new Uint8Array(bytes))
      const fresh = await reopenOpfsContext(pool)
      if (restored) settleRestoredWork(fresh.db)
      const result: ImportResult = { ...counts(fresh.db), integrity: report }
      clearRollbackCopy(pool)
      return result
    } catch (error) {
      if (await recoverFailedReplacement(pool, DB_PATH, rollback)) {
        await reopenOpfsContext(pool).catch((reopenError: unknown) => {
          reportError(`reopen after a failed import failed: ${reopenError}`)
        })
      }
      throw error
    }
  }

  const importDatabase = async (
    context: Context,
    request: ImportRequest
  ): Promise<ImportResult> =>
    context.backend === "legacy"
      ? importLegacyDatabase(context, request)
      : importOpfsDatabase(context, request)

  /** Rebuild a damaged legacy image without mutating or deleting its only copy first. */
  const recoverLegacySettings = async (
    context: Extract<Context, { backend: "legacy" }>
  ): Promise<null> => {
    const sqlite3 = await loadSqlite3()
    const clean = new sqlite3.oo1.DB(":memory:")
    try {
      initializeSchema(clean)
      for (const table of SETTINGS_TABLES) {
        if (!tableExists(context.db, table)) continue
        for (const row of runQuery(context.db, `SELECT * FROM "${table}"`)) {
          const columns = Object.keys(row)
            .map((key) => `"${key.replaceAll('"', '""')}"`)
            .join(", ")
          runStatement(
            clean,
            `INSERT INTO "${table}" (${columns}) VALUES (${Object.keys(row)
              .map(() => "?")
              .join(", ")})`,
            Object.values(row)
          )
        }
      }
      await writeLegacyBlob(
        sqlite3.capi.sqlite3_js_db_export(clean.pointer as number)
      )
    } finally {
      clean.close()
    }
    await closeContext()
    legacyIntegrityHint = undefined
    await openContext()
    return null
  }

  const resetDatabase = async (
    context: Context,
    preserveSettings = false
  ): Promise<null> => {
    temporary.clear()
    if (preserveSettings) {
      if (context.backend === "legacy" && context.legacy.readOnlyReason) {
        return recoverLegacySettings(context)
      }
      /** Preferences stay in place on a healthy database. */
      assertWritable(context)
      context.db.exec("BEGIN IMMEDIATE; PRAGMA defer_foreign_keys = ON")
      try {
        for (const table of DURABLE_TABLES) {
          if (SETTINGS_TABLES.some((kept) => kept === table)) continue
          context.db.exec(`DELETE FROM "${table}"`)
        }
        context.db.exec("COMMIT")
      } catch (error) {
        context.db.exec("ROLLBACK")
        throw error
      }
      if (context.backend === "legacy") context.legacy.markDirty()
      await flushContext(context)
      if (context.backend === "opfs") await deleteLegacyBlob()
      return null
    }
    if (context.backend === "legacy") {
      await closeContext()
      await deleteLegacyBlob()
      await openContext()
      return null
    }
    context.db.close()
    contextPromise = null
    context.pool.unlink(DB_PATH)
    await deleteLegacyBlob().catch((error: unknown) => {
      reportError(`failed to clear the legacy blob during reset: ${error}`)
    })
    await reopenOpfsContext(context.pool)
    return null
  }

  const execute = async (request: PersistenceOp): Promise<unknown> => {
    const token = tokenOf(request)
    if (request.op !== "txBegin" && token !== undefined && token !== activeTx) {
      throw new Error("Transaction is no longer active")
    }
    if (request.op === "setBackend") return switchBackend(request)
    if (request.op === "endTemporaryChat") {
      temporary.end(request.chatId)
      return null
    }
    const context = await openContext()
    switch (request.op) {
      case "ping":
        return { ok: true }
      case "query":
        return runQuery(
          await databaseFor(context, request),
          request.sql,
          request.bind
        )
      case "run":
        return executeRun(context, request)
      case "txBegin":
        return beginTransaction(context, request)
      case "txCommit":
        return commitTransaction(context)
      case "txRollback":
        return rollbackTransaction()
      case "counts":
        return counts(context.db)
      case "flush":
        return flushContext(context)
      case "exportDb":
        return exportContextDb(context)
      case "surveyDb":
        return surveyDatabase(request)
      case "importDb":
        return importDatabase(context, request)
      case "reset":
        return resetDatabase(context, request.preserveSettings)
      default:
        throw new Error(`Unknown persistence op: ${JSON.stringify(request)}`)
    }
  }

  // -------------------------------------------------------------------------
  // Serial scheduler
  //
  // Ops run one at a time. While a transaction lease is active, only ops
  // carrying its token are admitted; everything else waits in the queue in
  // arrival order. The lease has a hard timeout so a client that dies between
  // txBegin and txCommit (closed page) cannot starve every other client.
  // -------------------------------------------------------------------------

  interface QueueEntry {
    request: PersistenceOp
    resolve: (value: unknown) => void
    reject: (reason: unknown) => void
  }

  const queue: QueueEntry[] = []
  let pumping = false

  const tokenOf = (request: PersistenceOp): string | undefined =>
    "tx" in request && request.tx
      ? request.tx
      : "token" in request
        ? request.token
        : undefined

  const isAdmissible = (request: PersistenceOp): boolean =>
    activeTx === null || tokenOf(request) === activeTx

  const pump = async (): Promise<void> => {
    if (pumping) return
    pumping = true
    try {
      for (;;) {
        const index = queue.findIndex((entry) => isAdmissible(entry.request))
        if (index === -1) break
        const [entry] = queue.splice(index, 1)
        try {
          entry.resolve(await execute(entry.request))
        } catch (error) {
          entry.reject(error)
        }
      }
    } finally {
      pumping = false
    }
  }

  return {
    submit: (request) => {
      const parsed = PersistenceOpSchema.safeParse(request)
      if (!parsed.success) {
        return Promise.reject(new Error("Invalid persistence operation"))
      }
      return new Promise((resolve, reject) => {
        queue.push({ request: parsed.data, resolve, reject })
        void pump()
      })
    }
  }
}
