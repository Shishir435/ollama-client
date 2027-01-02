import type { ToolLoopState } from "@ollama-client/chat-runtime/tool-loop-runtime"
import {
  type ToolLoopMode as ContractToolLoopMode,
  type ToolLoopRunStatus as ContractToolLoopRunStatus,
  type DurableToolLoopStateParsed,
  DurableToolLoopStateSchema,
  ToolLoopCheckpointEnvelopeSchema
} from "@ollama-client/contracts/tool-loop"
import { z } from "zod"
import { createAppError } from "@/lib/error-utils"
import { flushSave, query, run } from "@/lib/sqlite/db"
import type { ToolCall } from "@/lib/tools"
import type { ChatMessage, ToolRun } from "@/types"
import { toRuntimeChatMessage } from "@/types/chat.schemas"
import { decodeRow, type RowDecodeContext } from "./row-decoder"

export type ToolLoopMode = ContractToolLoopMode
export type ToolLoopRunStatus = ContractToolLoopRunStatus

export type DurableToolLoopState = ToolLoopState<
  ChatMessage,
  ToolRun,
  ToolCall,
  ChatMessage["metrics"]
>

export interface DurableToolLoopRun {
  requestId: string
  sessionId?: string
  model: string
  providerId?: string
  mode: ToolLoopMode
  status: ToolLoopRunStatus
  state: DurableToolLoopState
  updatedAt: number
}

const TABLE: RowDecodeContext = {
  table: "tool_loop_runs",
  operation: "read"
}

const invalidCheckpoint = (cause: unknown) =>
  createAppError("Stored tool-loop checkpoint is invalid", {
    kind: "storage",
    phase: "persistence",
    userMessage:
      "This interrupted tool run could not be resumed safely. Retry the turn.",
    retryable: true,
    recoveryAction: "retry",
    cause
  })

/**
 * The stored row. Mode and status are validated here rather than by a hand
 * written chain of inequalities in `parseRow` — same rejection, one place, and
 * the enum members stay next to the columns they describe.
 */
const ToolLoopRunRowSchema = z.object({
  requestId: z.string(),
  sessionId: z.string().nullable(),
  model: z.string(),
  providerId: z.string().nullable(),
  mode: z.enum(["native", "native-user-results", "non-native"]),
  status: z.enum(["running", "awaiting-confirmation"]),
  state: z.string(),
  baseMessages: z.string().nullable().optional(),
  updatedAt: z.number()
})

type ToolLoopRunRow = z.infer<typeof ToolLoopRunRowSchema>

/**
 * Normalize a parsed checkpoint into the shape the runtime actually uses.
 *
 * The gap is attachment bytes, and it is not hypothetical: a checkpoint is
 * stored with `JSON.stringify`, and that turns a `Uint8Array` into an
 * index-keyed object (`{"0":1,"1":2}`). The schema accepts that — it has to,
 * or a restored checkpoint would not validate — while `ChatMessage` requires a
 * real `Uint8Array`. Casting across the two said the bytes were already a typed
 * array, so a resumed tool loop carrying an attachment handed everything
 * downstream a plain object wearing a `Uint8Array` type.
 *
 * `toRuntimeChatMessage` is the same adapter the durable turn request uses for
 * exactly this reason.
 */
const toRuntimeToolLoopState = (
  state: DurableToolLoopStateParsed
): DurableToolLoopState => {
  // Destructured rather than spread-and-override: a spread of the parsed state
  // keeps contributing the parsed message types, and the override would union
  // with them instead of replacing them.
  const { workingMessages, toolResultMessages, imageMessages, ...rest } = state
  return {
    ...rest,
    workingMessages: workingMessages.map(toRuntimeChatMessage),
    ...(toolResultMessages
      ? { toolResultMessages: toolResultMessages.map(toRuntimeChatMessage) }
      : {}),
    ...(imageMessages
      ? { imageMessages: imageMessages.map(toRuntimeChatMessage) }
      : {})
  }
}

const parseRow = (row: ToolLoopRunRow): DurableToolLoopRun => {
  try {
    const decoded: unknown = JSON.parse(row.state)
    const split =
      decoded &&
      typeof decoded === "object" &&
      "version" in decoded &&
      decoded.version === 2
    const parsed = split
      ? ToolLoopCheckpointEnvelopeSchema.extend({
          version: z.literal(2)
        }).parse(decoded).state
      : decoded && typeof decoded === "object" && "version" in decoded
        ? ToolLoopCheckpointEnvelopeSchema.parse(decoded).state
        : DurableToolLoopStateSchema.parse(decoded)
    if (split) {
      if (!row.baseMessages)
        throw new Error("Missing tool-loop conversation prefix")
      parsed.workingMessages = [
        ...DurableToolLoopStateSchema.shape.workingMessages.parse(
          JSON.parse(row.baseMessages)
        ),
        ...parsed.workingMessages
      ]
    }
    const stateCandidate = toRuntimeToolLoopState(parsed)
    return {
      requestId: row.requestId,
      sessionId: row.sessionId ?? undefined,
      model: row.model,
      providerId: row.providerId ?? undefined,
      mode: row.mode,
      status: row.status,
      state: stateCandidate,
      updatedAt: row.updatedAt
    }
  } catch (cause) {
    throw invalidCheckpoint(cause)
  }
}

export const getToolLoopRun = async (
  requestId: string
): Promise<DurableToolLoopRun | null> => {
  const rows = await query(
    "SELECT requestId, sessionId, model, providerId, mode, status, state, baseMessages, updatedAt FROM tool_loop_runs WHERE requestId = ?",
    [requestId]
  )
  if (!rows[0]) return null
  const row = decodeRow(ToolLoopRunRowSchema, rows[0], TABLE)
  // A checkpoint that will not decode is reported, not skipped: the caller is
  // mid-resume and has to be told the turn cannot be continued safely.
  if (!row) throw invalidCheckpoint(new Error("Stored row shape is invalid"))
  return parseRow(row)
}

/**
 * Persist and force-flush before returning. Approval boundaries cannot rely on
 * normal 1s autosave because MV3 may stop the worker while the user decides.
 */
export const saveToolLoopRun = async (
  value: DurableToolLoopRun,
  stored?: { state: string; baseMessages: string | null }
): Promise<void> => {
  await run(
    `INSERT INTO tool_loop_runs
      (requestId, sessionId, model, providerId, mode, status, state, updatedAt, baseMessages)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(requestId) DO UPDATE SET
       sessionId = excluded.sessionId,
       model = excluded.model,
       providerId = excluded.providerId,
       mode = excluded.mode,
       status = excluded.status,
       state = excluded.state,
       updatedAt = excluded.updatedAt,
       baseMessages = CASE WHEN excluded.baseMessages IS NOT NULL THEN excluded.baseMessages WHEN json_extract(excluded.state, '$.version') = 2 THEN tool_loop_runs.baseMessages ELSE NULL END`,
    [
      value.requestId,
      value.sessionId ?? null,
      value.model,
      value.providerId ?? null,
      value.mode,
      value.status,
      stored?.state ?? JSON.stringify({ version: 1, state: value.state }),
      value.updatedAt,
      stored?.baseMessages ?? null
    ]
  )
  await flushSave()
}

/**
 * A live loop only appends to workingMessages. Persist its immutable prefix once,
 * then checkpoint the suffix and mutable execution cursor. A resumed loop starts
 * a new writer and atomically replaces the prefix on its first checkpoint.
 * Prefix replacement also handles a caller rebuilding its history safely.
 */
export const makeToolLoopRunWriter = () => {
  let prefix: ChatMessage[] | undefined
  return async (value: DurableToolLoopRun): Promise<void> => {
    const messages = value.state.workingMessages
    const reuse =
      prefix &&
      prefix.length <= messages.length &&
      prefix.every((message, index) => message === messages[index])
    const nextPrefix = reuse ? prefix! : [...messages]
    await saveToolLoopRun(value, {
      state: JSON.stringify({
        version: 2,
        state: {
          ...value.state,
          workingMessages: messages.slice(nextPrefix.length)
        }
      }),
      baseMessages: reuse ? null : JSON.stringify(nextPrefix)
    })
    prefix = nextPrefix
  }
}

export const deleteToolLoopRun = async (requestId: string): Promise<void> => {
  await run("DELETE FROM tool_loop_runs WHERE requestId = ?", [requestId])
  await flushSave()
}

export const deleteToolLoopRunsBySession = async (
  sessionId: string
): Promise<void> => {
  await run("DELETE FROM tool_loop_runs WHERE sessionId = ?", [sessionId])
  await flushSave()
}

/**
 * Remove abandoned checkpoints. One whose turn is still unfinished is kept
 * however old it is: recovery runs beside this at startup and continues from
 * it, and without it the turn would start over and run its tools again.
 */
export const pruneStaleToolLoopRuns = async (
  olderThan = Date.now() - 24 * 60 * 60 * 1000,
  signal?: AbortSignal
): Promise<void> => {
  signal?.throwIfAborted()
  await run(
    `DELETE FROM tool_loop_runs WHERE updatedAt < ?
     AND requestId NOT IN (
       SELECT id FROM turn_runs
       WHERE status NOT IN ('completed', 'failed', 'cancelled')
     )`,
    [olderThan]
  )
  await flushSave()
  signal?.throwIfAborted()
}
