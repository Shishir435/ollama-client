import { browser } from "@/lib/browser-api"
import { PersistenceError, PersistenceNotDeliveredError } from "./errors"
import { PersistencePayloadTooLargeError } from "./payload-limits"
import {
  makePortChannel,
  PERSISTENCE_PORT,
  PersistenceChannelTimeoutError,
  TRANSFER_TIMEOUT_MS
} from "./port-channel"
import {
  decodeRows,
  decodeValue,
  encodeBind,
  PERSISTENCE_ENSURE,
  PERSISTENCE_RPC,
  PERSISTENCE_LIMITS,
  PersistenceEnsureResponseSchema,
  type PersistenceOp,
  PersistenceRpcResponseSchema,
  type QueryRow,
  RETRYABLE_OPS,
  type RunResult
} from "./protocol"

/**
 * Client side of the persistence RPC. Every context that is not the owner —
 * sidepanel, options, popup, and the Chromium background service worker —
 * talks to the database exclusively through this module.
 *
 * In-process fast path: the owner host context (Firefox MV2 background page,
 * Chromium offscreen document) registers globalThis hooks; calls made from
 * inside the host skip runtime messaging entirely. The Chromium service
 * worker registers an ensure hook so it can create its own offscreen
 * document without messaging itself (runtime messages are never delivered
 * back to the sending context).
 */

const RPC_TIMEOUT_MS = 30_000

declare global {
  var __persistenceHostCall:
    | ((request: PersistenceOp) => Promise<unknown>)
    | undefined
  var __persistenceEnsureOwner: (() => Promise<void>) | undefined
}

const withTimeout = async <T>(
  work: Promise<T>,
  op: PersistenceOp["op"]
): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new PersistenceError({ op, reason: "timeout" })),
          RPC_TIMEOUT_MS
        )
      })
    ])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Give a failure from the in-process owner the same shape as a messaged one.
 *
 * The host fast path reaches the worker directly, so it used to reject with the
 * worker's own Error — SQLite's text as the message, and none of the op, reason
 * or retryability a caller needs. That path is not the rare one: on Firefox MV2
 * the background page is both the owner and the heaviest client, so the context
 * doing the most persistence work was the one getting untyped failures.
 *
 * Mapped to `owner-error` rather than `not-delivered` even though some of these
 * fail before the worker is posted to. The two are indistinguishable from here,
 * and claiming non-execution we cannot prove is the one mistake that turns a
 * lost write into a duplicated one.
 */
const asPersistenceError = (
  op: PersistenceOp["op"],
  error: unknown
): PersistenceError =>
  error instanceof PersistenceError
    ? error
    : new PersistenceError({
        op,
        reason:
          error instanceof PersistencePayloadTooLargeError
            ? "too-large"
            : "owner-error",
        detail: error instanceof Error ? error.message : String(error),
        cause: error
      })

/** Guarantees the owner host context exists (Chromium offscreen document /
 * Firefox background page). Exported because other work hosted by that same
 * document — durable file parsing — must not message a host that is not up. */
export const ensurePersistenceHost = async (): Promise<void> => {
  if (globalThis.__persistenceHostCall) return
  if (globalThis.__persistenceEnsureOwner) {
    // `sendOnce` would wrap this, but this function is also called directly by
    // other work the owner hosts, and a raw owner failure must not escape there
    // either.
    try {
      await globalThis.__persistenceEnsureOwner()
    } catch (error) {
      throw asPersistenceError("ping", error)
    }
    return
  }
  const rawResponse = await withTimeout(
    browser.runtime.sendMessage({ type: PERSISTENCE_ENSURE }),
    "ping"
  )
  const response = PersistenceEnsureResponseSchema.safeParse(rawResponse)
  if (!response.success) {
    throw new PersistenceError({ op: "ping", reason: "invalid-response" })
  }
  if (!response.data.ok) {
    throw new PersistenceError({
      op: "ping",
      reason: "owner-error",
      detail: response.data.error
    })
  }
}

let ownerReady: Promise<void> | undefined

const sendOnce = async (request: PersistenceOp): Promise<unknown> => {
  if (globalThis.__persistenceHostCall) {
    try {
      return await globalThis.__persistenceHostCall(request)
    } catch (error) {
      throw asPersistenceError(request.op, error)
    }
  }
  try {
    await (ownerReady ??= ensurePersistenceHost())
  } catch (error) {
    // Nothing was sent, so nothing ran — say so, rather than letting a caller
    // treat a cold owner like a write of unknown outcome.
    ownerReady = undefined
    throw new PersistenceNotDeliveredError(request.op, error)
  }
  let wire: unknown
  let trailing: Uint8Array | undefined
  try {
    if (request.op === "query" || request.op === "run") {
      wire = { ...request, bind: encodeBind(request.bind) }
    } else if (request.op === "importDb") {
      // The database follows the request as raw frames, not inside it.
      wire = { op: "importDb", restored: request.restored }
      trailing = new Uint8Array(request.bytes)
    } else {
      wire = request
    }
  } catch (error) {
    throw asPersistenceError(request.op, error)
  }
  let channel: ReturnType<typeof makePortChannel>
  try {
    channel = makePortChannel(
      browser.runtime.connect({ name: PERSISTENCE_PORT }),
      request.op === "exportDb" || request.op === "importDb"
        ? TRANSFER_TIMEOUT_MS
        : RPC_TIMEOUT_MS
    )
  } catch (error) {
    ownerReady = undefined
    throw new PersistenceNotDeliveredError(request.op, error)
  }
  let rawResponse: unknown
  let exportedBytes: Uint8Array | undefined
  try {
    await channel.send({ type: PERSISTENCE_RPC, request: wire }, trailing)
    rawResponse = await channel.received
    // An export's database follows its response; wait for all of it before the
    // channel closes.
    if (request.op === "exportDb") exportedBytes = await channel.bytes
  } catch (error) {
    ownerReady = undefined
    if (error instanceof PersistenceChannelTimeoutError)
      throw new PersistenceError({
        op: request.op,
        reason: "timeout",
        cause: error
      })
    throw asPersistenceError(request.op, error)
  } finally {
    channel.close()
  }
  const response = PersistenceRpcResponseSchema.safeParse(rawResponse)
  if (!response.success) {
    throw new PersistenceError({
      op: request.op,
      reason: "invalid-response"
    })
  }
  if (!response.data.ok) {
    // The owner forwards SQLite's own message, which can name tables, columns
    // and statement fragments. It travels as `detail` for diagnostics rather
    // than as the error text every generic log line and error bubble prints.
    throw new PersistenceError({
      op: request.op,
      reason: response.data.reason ?? "owner-error",
      detail: response.data.error
    })
  }
  if (request.op === "exportDb") {
    if (!exportedBytes)
      throw new PersistenceError({ op: "exportDb", reason: "invalid-response" })
    return exportedBytes.buffer.byteLength === exportedBytes.byteLength
      ? exportedBytes.buffer
      : exportedBytes.slice().buffer
  }
  return response.data.result
}

const send = async (request: PersistenceOp): Promise<unknown> => {
  try {
    return await sendOnce(request)
  } catch (error) {
    // Retry exactly once. Safe for ops that are idempotent by construction —
    // the owner may have just been recreated (worker crash, offscreen churn) —
    // and for any op the owner provably never received, because a request that
    // did not execute cannot be executed twice by repeating it.
    if (error instanceof PersistenceError && error.reason === "too-large")
      throw error
    if (
      !RETRYABLE_OPS.has(request.op) &&
      !(error instanceof PersistenceNotDeliveredError)
    ) {
      throw error
    }
    return sendOnce(request)
  }
}

/** Typed surface used by the db facade */

export const rpcQuery = async (
  sql: string,
  bind?: PersistenceOp extends never ? never : import("./protocol").SqlValue[],
  tx?: string
): Promise<QueryRow[]> => {
  const rows = (await send({ op: "query", sql, bind, tx })) as unknown[]
  return globalThis.__persistenceHostCall
    ? (rows as QueryRow[])
    : decodeRows(rows)
}

export const rpcRun = async (
  sql: string,
  bind?: import("./protocol").SqlValue[],
  tx?: string
): Promise<RunResult> => (await send({ op: "run", sql, bind, tx })) as RunResult

export const rpcTxBegin = (token: string): Promise<unknown> =>
  send({ op: "txBegin", token })
export const rpcTxCommit = (token: string): Promise<unknown> =>
  send({ op: "txCommit", token })
export const rpcTxRollback = (token: string): Promise<unknown> =>
  send({ op: "txRollback", token })

export const rpcExportDb = async (): Promise<Uint8Array> => {
  const result = await send({ op: "exportDb" })
  if (result instanceof ArrayBuffer) {
    if (result.byteLength > PERSISTENCE_LIMITS.importBytes)
      throw new PersistenceError({ op: "exportDb", reason: "too-large" })
    return new Uint8Array(result)
  }
  const decoded = decodeValue(result)
  if (decoded instanceof Uint8Array) return decoded
  throw new PersistenceError({ op: "exportDb", reason: "invalid-response" })
}

export const rpcImportDb = async (
  bytes: Uint8Array
): Promise<import("./protocol").ImportResult> => {
  if (bytes.byteLength > PERSISTENCE_LIMITS.importBytes)
    throw new PersistenceError({ op: "importDb", reason: "too-large" })
  // The in-process owner takes the buffer over, so it gets its own copy; over
  // the channel the bytes are only read, and a database can be a gigabyte.
  const wholeBuffer = bytes.byteLength === bytes.buffer.byteLength
  const buffer = (
    globalThis.__persistenceHostCall || !wholeBuffer
      ? bytes.buffer.slice(
          bytes.byteOffset,
          bytes.byteOffset + bytes.byteLength
        )
      : bytes.buffer
  ) as ArrayBuffer
  return (await send({
    op: "importDb",
    bytes: buffer,
    restored: true
  })) as import("./protocol").ImportResult
}

export const rpcReset = (preserveSettings?: boolean): Promise<unknown> =>
  send({ op: "reset", ...(preserveSettings ? { preserveSettings } : {}) })

export const rpcPing = (): Promise<unknown> => send({ op: "ping" })

/**
 * Make committed writes durable.
 *
 * Sent unconditionally rather than gated on the backend, because a client
 * cannot know which topology answered without an extra round trip of its own —
 * and the owner no-ops it on OPFS. It is called at unload, export and reset
 * boundaries, never on a hot path.
 */
export const rpcFlush = (): Promise<unknown> => send({ op: "flush" })

export {
  PersistenceError,
  type PersistenceFailureReason,
  PersistenceNotDeliveredError
} from "./errors"
