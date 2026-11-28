/**
 * `/v1/chat/completions`, including the tool round trip that lets the calling client
 * execute its own tools inside a backend turn.
 *
 * Lifecycle of a tool-using turn:
 *
 *   1. A request arrives with an OpenAI `tools` array. The backend is asked to start
 *      a turn with them, however that runtime exposes tools to its model.
 *   2. The model calls one. The backend hands the call to `callClientTool`, which
 *      parks it here and interrupts the stream with an OpenAI `tool_calls` delta and
 *      a `tool_calls` finish reason. The backend turn stays alive, blocked on the
 *      parked call.
 *   3. The client executes the tool and sends its next request, whose trailing `tool`
 *      messages carry the same ids. That request resumes the same turn: the parked
 *      call is released and streaming continues where it stopped.
 *
 * Why the round trip: a browser extension cannot host a server, so the client's next
 * request is the only channel a tool result can arrive through. Correlating on the
 * tool-call id keeps the client a plain OpenAI-compatible caller with no knowledge of
 * this proxy or of which backend is behind it.
 */
import type { ServerResponse } from "node:http"
import {
  type AgentBackend,
  BackendInputError,
  type BackendTurn,
  type GeneratedImage,
  type TurnResult,
  type TurnSource,
  type TurnStreamHandlers,
  type TurnUsage
} from "../backends/types.js"
import {
  type ChatCompletionRequest,
  type PendingToolCall,
  type ProxyConfig,
  type ProxyLogger,
  REASONING_EFFORTS,
  type ReasoningEffort,
  type ToolResultMessage
} from "../types.js"
import { isRecord, sleep, withTimeout } from "../util.js"
import {
  bindRequestAbort,
  type Router,
  sendJson,
  startEventStream
} from "./http.js"
import {
  annotationsChunk,
  contentChunk,
  extractTrailingToolResults,
  finishChunk,
  imageChunk,
  patchChunk,
  reasoningChunk,
  roleChunk,
  toAnnotationsPayload,
  toolCallsChunk,
  toToolCallPayload,
  toUsagePayload,
  usageChunk
} from "./openai-wire.js"
import type { PendingToolCalls } from "./pending-tool-calls.js"
import { OLC_PUBLIC_ROUTES } from "./public-api-contract.js"
import {
  ClientClosedError,
  QueueOverloadedError,
  QueueStalledError,
  type RequestQueue
} from "./queue.js"

/**
 * How long the proxy waits for a backend to let a turn go.
 *
 * Deliberately shorter than the queue's cancel grace: a request that is being
 * cancelled must have finished releasing its turn before the queue would
 * otherwise conclude that it will not stop.
 */
const TURN_DISCARD_TIMEOUT_MS = 8_000

/**
 * Whether a request made a tool call mandatory: OpenAI's `"required"`, or a
 * named function (`{ type: "function", function: { name } }`).
 */
const forcesToolCall = (toolChoice: unknown): boolean =>
  toolChoice === "required" ||
  (typeof toolChoice === "object" &&
    toolChoice !== null &&
    (toolChoice as { type?: unknown }).type === "function")

const createRequestId = () =>
  `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`

const parseReasoningEffort = (
  body: ChatCompletionRequest
): { value?: ReasoningEffort; error?: string } => {
  const nested = isRecord(body.reasoning) ? body.reasoning.effort : undefined
  const candidates = [body.reasoning_effort, nested].filter(
    (value) => value !== undefined
  )
  if (candidates.length === 0) return {}

  const normalized = candidates.map((value) =>
    value === "auto" ? undefined : value
  )
  const invalid = normalized.find(
    (value) =>
      value !== undefined &&
      !REASONING_EFFORTS.includes(value as ReasoningEffort)
  )
  if (invalid !== undefined) {
    return {
      error: `Unsupported reasoning effort '${String(invalid)}'. Expected one of: auto, ${REASONING_EFFORTS.join(", ")}.`
    }
  }

  const explicit = normalized.filter(
    (value): value is ReasoningEffort => value !== undefined
  )
  if (new Set(explicit).size > 1) {
    return {
      error:
        "reasoning_effort and reasoning.effort must not specify different values."
    }
  }
  return explicit[0] ? { value: explicit[0] } : {}
}

interface SuspensionSignal {
  promise: Promise<void>
  trigger: () => void
  readonly settled: boolean
}

const createSuspensionSignal = (): SuspensionSignal => {
  let settled = false
  let trigger: () => void = () => {}
  const promise = new Promise<void>((resolve) => {
    trigger = () => {
      if (settled) return
      settled = true
      resolve()
    }
  })
  return {
    promise,
    trigger: () => trigger(),
    get settled() {
      return settled
    }
  }
}

/** Text shown when a turn ends without an answer, so the client is never blank. */
export const buildFallbackAnswerText = (finish?: string | null): string =>
  finish && finish !== "stop"
    ? `[Proxy Notice] The response ended early (finish: ${finish}) before a final answer was produced.`
    : "[Proxy Notice] The model finished this turn without producing a final answer."

/**
 * Send whatever of the final message the stream did not already carry. A backend
 * reports the settled message in full, but it repeats what was streamed, so only the
 * unsent tail is forwarded.
 */
export const unsentTail = (stored: string, streamed: string): string => {
  if (stored.startsWith(streamed)) return stored.slice(streamed.length)
  // The settled message diverges from what was streamed. Re-sending it would
  // duplicate the visible answer, so prefer what the client already has.
  return streamed ? "" : stored
}

/**
 * A failure is a terminal event of its own, not a sentence in the answer.
 * Streaming `[Proxy Error] ...` as content and finishing with `stop` looked
 * like a completed turn to every OpenAI-compatible client: the extension read
 * a decision with no tool call rather than an error it could report.
 */
export interface TurnFailure {
  message: string
  type: string
  status: number
  retryAfterSeconds?: number
  code?: string
}

const failureBody = (failure: TurnFailure) => ({
  message: failure.message,
  type: failure.type,
  ...(failure.code !== undefined ? { code: failure.code } : {}),
  ...(failure.retryAfterSeconds !== undefined
    ? { retry_after: failure.retryAfterSeconds }
    : {})
})

const sendFailure = (response: ServerResponse, failure: TurnFailure) => {
  if (failure.retryAfterSeconds !== undefined && !response.headersSent) {
    response.setHeader("Retry-After", String(failure.retryAfterSeconds))
  }
  sendJson(response, failure.status, { error: failureBody(failure) })
}

/** Whether a streaming client asked for OpenAI's trailing usage chunk. */
const wantsUsageChunk = (body: ChatCompletionRequest): boolean =>
  isRecord(body.stream_options) && body.stream_options.include_usage === true

interface TurnEmitter {
  readonly streamMode: boolean
  start: () => void
  delta: (text: string, isReasoning: boolean) => void
  image: (image: GeneratedImage) => void
  auxiliary: (payload: unknown) => void
  /** The completed turn's usage, written on the finish chunk. */
  usage: (usage: TurnUsage) => void
  /** Sources to attach to the answer; sent once, before it finishes. */
  sources: (sources: readonly TurnSource[]) => void
  toolCalls: (calls: PendingToolCall[]) => void
  finish: (reason: string) => void
  fail: (failure: TurnFailure) => void
  readonly content: string
  readonly reasoning: string
  readonly images: readonly GeneratedImage[]
}

const createStreamEmitter = (
  response: ServerResponse,
  id: string,
  model: string,
  includeUsageChunk: boolean
): TurnEmitter => {
  let streamedContent = ""
  let streamedReasoning = ""
  const streamedImages: GeneratedImage[] = []
  let turnUsage: TurnUsage | undefined
  const write = (payload: unknown) => {
    if (response.writableEnded) return
    response.write(`data: ${JSON.stringify(payload)}\n\n`)
  }

  return {
    streamMode: true,
    start() {
      startEventStream(response)
      response.write(": connected\n\n")
      write(roleChunk(id, model))
    },
    delta(text, isReasoning) {
      if (!text) return
      if (isReasoning) {
        streamedReasoning += text
        write(reasoningChunk(id, model, text))
        return
      }
      streamedContent += text
      write(contentChunk(id, model, text))
    },
    image(generatedImage) {
      if (
        streamedImages.some((image) => image.b64Json === generatedImage.b64Json)
      ) {
        return
      }
      streamedImages.push(generatedImage)
      write(imageChunk(id, model, generatedImage))
    },
    auxiliary(payload) {
      if (!payload) return
      write(patchChunk(id, model, [payload]))
    },
    usage(usage) {
      turnUsage = usage
    },
    sources(sources) {
      if (sources.length > 0) write(annotationsChunk(id, model, sources))
    },
    toolCalls(calls) {
      write(toolCallsChunk(id, model, calls))
    },
    finish(reason) {
      write(finishChunk(id, model, reason, turnUsage))
      if (turnUsage && includeUsageChunk) {
        write(usageChunk(id, model, turnUsage))
      }
      if (!response.writableEnded) {
        response.write("data: [DONE]\n\n")
        response.end()
      }
    },
    fail(failure) {
      if (!response.headersSent) {
        sendFailure(response, failure)
        return
      }
      write({ error: { ...failureBody(failure), status: failure.status } })
      if (!response.writableEnded) {
        response.write("data: [DONE]\n\n")
        response.end()
      }
    },
    get content() {
      return streamedContent
    },
    get reasoning() {
      return streamedReasoning
    },
    get images() {
      return streamedImages
    }
  }
}

const createBufferEmitter = (
  response: ServerResponse,
  id: string,
  model: string
): TurnEmitter => {
  let content = ""
  let reasoning = ""
  const images: GeneratedImage[] = []
  let turnUsage: TurnUsage | undefined
  let annotations: ReturnType<typeof toAnnotationsPayload> = []
  /**
   * `usage` is a required field of a non-streaming completion, so a runtime
   * that never reported counts still gets zeros rather than a missing field.
   */
  const envelope = (
    message: Record<string, unknown>,
    finishReason: string
  ) => ({
    id,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, message, finish_reason: finishReason }],
    usage: turnUsage
      ? toUsagePayload(turnUsage)
      : { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }
  })

  return {
    streamMode: false,
    start() {},
    delta(text, isReasoning) {
      if (!text) return
      if (isReasoning) reasoning += text
      else content += text
    },
    image(generatedImage) {
      if (images.some((image) => image.b64Json === generatedImage.b64Json))
        return
      images.push(generatedImage)
    },
    auxiliary() {},
    usage(usage) {
      turnUsage = usage
    },
    sources(sources) {
      annotations = toAnnotationsPayload(sources)
    },
    toolCalls(calls) {
      sendJson(
        response,
        200,
        envelope(
          {
            role: "assistant",
            content: content || null,
            reasoning_content: reasoning || null,
            tool_calls: calls.map((call, index) =>
              toToolCallPayload(call, index)
            )
          },
          "tool_calls"
        )
      )
    },
    finish() {
      sendJson(
        response,
        200,
        envelope(
          {
            role: "assistant",
            content:
              images.length > 0
                ? [
                    ...(content
                      ? [{ type: "output_text", text: content }]
                      : []),
                    ...images.map((image) => ({
                      type: "output_image",
                      b64_json: image.b64Json,
                      ...(image.revisedPrompt
                        ? { revised_prompt: image.revisedPrompt }
                        : {})
                    }))
                  ]
                : content,
            reasoning_content: reasoning || null,
            ...(annotations.length > 0 ? { annotations } : {})
          },
          "stop"
        )
      )
    },
    fail(failure) {
      if (response.headersSent) {
        if (!response.writableEnded) response.end()
        return
      }
      sendFailure(response, failure)
    },
    get content() {
      return content
    },
    get reasoning() {
      return reasoning
    },
    get images() {
      return images
    }
  }
}

export const registerChatRoutes = (
  router: Router,
  {
    backend,
    config,
    log,
    pending,
    lock
  }: {
    backend: AgentBackend
    config: ProxyConfig
    log: ProxyLogger
    pending: PendingToolCalls
    lock: RequestQueue
  }
) => {
  /** Turns parked on a client tool result, with the deadline that discards them. */
  const parkedTurns = new Map<string, NodeJS.Timeout>()
  /**
   * Turns whose request made a tool call mandatory (`tool_choice` "required" or
   * a named function). A client that forces a call is asking for a decision,
   * and one that never resumes such a turn is the common case — the
   * extension's browser agent sends one per step. A turn that left the choice
   * to the model parked because the model reached for a client tool, and its
   * client is usually still computing the result. Neither is discarded on that
   * basis alone; it only decides which goes first when the cap is exceeded.
   */
  const forcedTurns = new Set<string>()

  const clearParked = (turnId: string) => {
    const timer = parkedTurns.get(turnId)
    if (timer) clearTimeout(timer)
    parkedTurns.delete(turnId)
  }

  /**
   * Let a turn go, bounded.
   *
   * A backend's abort and dispose reach a runtime over the network, and a
   * runtime that has stopped answering will not answer these either. This runs
   * on the cancellation path, inside the queue's single-flight slot, so a wait
   * here is the slot being held: bounding it well under the queue's cancel
   * grace is what keeps one hung `session.delete` from becoming the next stall.
   * The calls are left to finish on their own; only the waiting stops.
   */
  const discardTurn = async (turn: BackendTurn, { abort = false } = {}) => {
    clearParked(turn.id)
    forcedTurns.delete(turn.id)
    /** Whatever the path here, nothing will drive this turn again. */
    pending.closeTurn(turn.id, "The proxy discarded this turn")
    const release = async () => {
      if (abort) await turn.abort()
      await turn.dispose()
    }
    try {
      await withTimeout(
        release(),
        TURN_DISCARD_TIMEOUT_MS,
        `discard ${turn.id}`
      )
    } catch (error) {
      log("Gave up waiting for a turn to be discarded", {
        turnId: turn.id,
        message: (error as Error).message
      })
    }
  }

  const parkTurn = (turn: BackendTurn) => {
    clearParked(turn.id)
    const timer = setTimeout(() => {
      log("Discarding a turn whose tool results never came back", {
        turnId: turn.id
      })
      pending.closeTurn(
        turn.id,
        "The client abandoned this turn before returning a tool result"
      )
      void discardTurn(turn, { abort: true })
    }, config.SUSPENDED_TURN_TTL_MS)
    if (typeof timer.unref === "function") timer.unref()
    parkedTurns.set(turn.id, timer)
  }

  /**
   * Turns whose resume request is queued or running, by how many requests hold them.
   *
   * The abandonment deadline answers "did the client ever come back". Once a request
   * carrying its tool results exists, the answer is yes, and reaping the turn because
   * that request is still waiting behind a long one would throw away a result the
   * client already produced.
   */
  const resumeHolds = new Map<string, number>()

  const holdTurn = (turnId: string) => {
    clearParked(turnId)
    // The turn's parked calls carry their own, shorter deadline, and a request that
    // waits out that deadline arrives to find the result it is carrying already
    // rejected. Both deadlines ask the same question, so both are suspended here.
    pending.holdTurn(turnId)
    resumeHolds.set(turnId, (resumeHolds.get(turnId) ?? 0) + 1)
  }

  const releaseTurnHold = (turn: BackendTurn) => {
    const remaining = (resumeHolds.get(turn.id) ?? 1) - 1
    if (remaining > 0) {
      resumeHolds.set(turn.id, remaining)
      return
    }
    resumeHolds.delete(turn.id)
    // Unconditionally, and before the liveness check: a call left parked by a turn
    // that was discarded still needs its deadline back, or it waits forever on a
    // client that is no longer coming. It is a no-op when nothing is parked.
    pending.releaseTurn(turn.id)
    // The turn-level deadline is re-armed only for a turn that is still live and
    // still waiting on a client tool result; a resumed or discarded turn has nothing
    // left to reap.
    if (backend.findTurn(turn.id) && pending.hasPending(turn.id)) parkTurn(turn)
  }

  /**
   * Bound how many turns may sit parked on a client tool result.
   *
   * A parked turn is a live backend session, and only its own ten-minute TTL
   * used to end one. That is fine for a turn a client abandoned once, and
   * wrong for a client whose every request is a single decision it never
   * resumes: a browser-agent run left one session parked per step, all of
   * them at once, and the runtime's own session bookkeeping pays for that.
   *
   * A bound rather than a guess. "This request carries no tool results, so
   * the client has moved on" is not true — a client may legitimately start a
   * fresh turn while still computing the result for one it left parked, and
   * discarding on that basis throws away work it is about to hand back.
   * What can be said without guessing is that unbounded is wrong, so the
   * oldest parked turns above the cap are discarded when a fresh one is
   * admitted, oldest first.
   *
   * A turn with an outstanding resume hold is never reaped: a request
   * carrying its results already exists and may be queued behind this one.
   */
  const reapExcessParkedTurns = async (requestId: string): Promise<number> => {
    for (const turnId of forcedTurns) {
      if (!backend.findTurn(turnId)) forcedTurns.delete(turnId)
    }
    /**
     * Forced decisions first, oldest first within each kind. A client running
     * a long tool of its own — a browser task a chat turn delegated, whose
     * steps are forced decisions of their own — would otherwise lose the turn
     * waiting on it to its own steps after the fourth one.
     */
    const parked = [...parkedTurns.keys()].filter(
      (turnId) => !resumeHolds.has(turnId)
    )
    const reapable = [
      ...parked.filter((turnId) => forcedTurns.has(turnId)),
      ...parked.filter((turnId) => !forcedTurns.has(turnId))
    ]
    /** Room for the turn about to be admitted, so the steady state is the cap. */
    const excess = reapable.length - Math.max(0, config.MAX_PARKED_TURNS - 1)
    if (excess <= 0) return 0
    for (const turnId of reapable.slice(0, excess)) {
      clearParked(turnId)
      pending.closeTurn(
        turnId,
        "The proxy discarded this parked turn to stay within its parked-turn limit"
      )
      const turn = backend.findTurn(turnId)
      if (turn) await discardTurn(turn, { abort: true })
    }
    log("Discarded parked turns above the limit", {
      requestId,
      discarded: excess,
      limit: config.MAX_PARKED_TURNS
    })
    return excess
  }

  /**
   * Which live turn, if any, a request's trailing tool results continue.
   *
   * Resolved twice per request: once to answer the client quickly, and again inside
   * the queue slot, because a request can wait behind another turn for as long as
   * that turn is allowed to run.
   */
  const resolveResume = (messages: unknown) => {
    const toolResults = extractTrailingToolResults(messages)
    const ownedResults = toolResults.map((result) => ({
      result,
      turnId: pending.turnOf(result.toolCallId)
    }))
    const resumeTurn = ownedResults
      .map(({ turnId }) => turnId)
      .map((turnId) => (turnId ? backend.findTurn(turnId) : undefined))
      .find((candidate): candidate is BackendTurn => candidate !== undefined)
    const foreignToolResults = resumeTurn
      ? ownedResults
          .filter(({ turnId }) => turnId !== resumeTurn.id)
          .map(({ result }) => result)
      : []
    // Admission is atomic: a batch resumes one live turn in full or releases
    // nothing. Narrowing a mixed batch here used to silently lose the other output.
    const resumeResults =
      resumeTurn && foreignToolResults.length === 0 ? toolResults : []
    return { toolResults, resumeTurn, resumeResults, foreignToolResults }
  }

  /**
   * Refuse a follow-up whose tool results name no live turn.
   *
   * Starting a fresh turn instead would drop the result the client just produced and
   * let the model redo the work behind its back.
   */
  const sendStaleToolResults = (
    response: ServerResponse,
    requestId: string,
    toolResults: ToolResultMessage[]
  ) => {
    const callIds = toolResults.map((result) => result.toolCallId)
    log("Rejected tool results for a turn the proxy no longer holds", {
      requestId,
      callIds
    })
    sendJson(response, 400, {
      error: {
        message: `No live turn is waiting for tool call ${callIds.join(", ")}. The turn expired, was cancelled, or belongs to an earlier proxy run; send the request again without the tool results to start a new turn.`,
        type: "StaleToolResults",
        code: "stale_tool_results"
      }
    })
  }

  const sendMixedToolResults = (
    response: ServerResponse,
    requestId: string,
    toolResults: ToolResultMessage[],
    foreignToolResults: ToolResultMessage[]
  ) => {
    const callIds = toolResults.map((result) => result.toolCallId)
    const foreignCallIds = foreignToolResults.map((result) => result.toolCallId)
    log("Rejected a mixed-turn tool-result batch", {
      requestId,
      callIds,
      foreignCallIds
    })
    sendJson(response, 400, {
      error: {
        message: `Tool results in one request must belong to exactly one live turn. No tool results were accepted. Conflicting or stale tool calls: ${foreignCallIds.join(", ")}. Send each live turn's results in a separate request.`,
        type: "MixedToolResults",
        code: "mixed_tool_results"
      }
    })
  }

  const releaseResults = (
    turn: BackendTurn,
    results: ToolResultMessage[],
    requestId?: string
  ) => {
    for (const result of results) {
      // Ownership is checked per call, not assumed from the request: a client can
      // send results for two parked turns in one message list, and releasing one
      // turn with another's output would corrupt both.
      const outcome = pending.resolveForTurn(
        turn.id,
        result.toolCallId,
        result.content
      )
      log("Released a parked tool result", {
        requestId,
        turnId: turn.id,
        callId: result.toolCallId,
        outcome
      })
    }
  }

  /**
   * Hand the client the tool calls the backend is waiting on and close this leg of
   * the exchange. The turn is left alive and parked; whichever request carries the
   * results resumes it.
   */
  const handOffToolCalls = async ({
    turn,
    emitter,
    requestId
  }: {
    turn: BackendTurn
    emitter: TurnEmitter
    requestId: string
  }): Promise<boolean> => {
    // Concurrent calls arrive a few milliseconds apart; a short wait lets them go to
    // the client in one `tool_calls` array instead of one per leg.
    if (config.BRIDGE_BATCH_MS > 0) await sleep(config.BRIDGE_BATCH_MS)
    const calls = pending.claimUnemitted(turn.id)
    if (calls.length === 0) {
      log("Suspension with no unannounced tool calls", {
        requestId,
        turnId: turn.id
      })
      return false
    }

    parkTurn(turn)
    log("Handing tool calls to the client", {
      requestId,
      turnId: turn.id,
      calls: calls.map((call) => `${call.tool}#${call.callId}`)
    })
    emitter.toolCalls(calls)
    if (emitter.streamMode) emitter.finish("tool_calls")
    return true
  }

  const runChatRequest = async ({
    body,
    response,
    requestId,
    resumeTurn,
    toolResults = [],
    signal
  }: {
    body: ChatCompletionRequest
    response: ServerResponse
    requestId: string
    resumeTurn?: BackendTurn
    /** Results already narrowed to `resumeTurn`; empty for a fresh turn. */
    toolResults?: ToolResultMessage[]
    signal?: AbortSignal
  }): Promise<void> => {
    const { messages, model: requestedModel, stream, tools } = body
    const streamMode = Boolean(stream)
    let settled = false
    let suspended = false
    let turn = resumeTurn

    if (!Array.isArray(messages) || messages.length === 0) {
      sendJson(response, 400, {
        error: { message: "messages array is required", type: "BadRequest" }
      })
      return
    }

    const reasoningEffort = parseReasoningEffort(body)
    if (reasoningEffort.error) {
      sendJson(response, 400, {
        error: { message: reasoningEffort.error, type: "BadRequest" }
      })
      return
    }

    const target = await backend.resolveModel(requestedModel)
    if ("error" in target) {
      sendJson(response, 400, {
        error: { message: target.error, type: "BadRequest" }
      })
      return
    }
    const activeModel = `${target.providerId}/${target.modelId}`

    const emitter = streamMode
      ? createStreamEmitter(
          response,
          `chatcmpl-${Date.now()}`,
          activeModel,
          wantsUsageChunk(body)
        )
      : createBufferEmitter(response, `chatcmpl-${Date.now()}`, activeModel)

    // A turn is abandoned once: the queue's deadline ends the response, which fires
    // `close`, so both paths reach here and only the first may dispose the turn.
    let abandoned = false
    const abandon = (reason: string) => {
      if (abandoned || settled || suspended || !turn) return
      abandoned = true
      log("Abandoning a turn", { requestId, turnId: turn.id, reason })
      pending.closeTurn(turn.id, reason)
      void discardTurn(turn, { abort: true })
    }

    response.on("close", () => abandon("The client closed the connection"))
    signal?.addEventListener(
      "abort",
      () => abandon("The proxy cancelled this turn after its deadline"),
      { once: true }
    )

    try {
      if (!turn) {
        // Startup is shared infrastructure the next request will reuse, so a
        // departed caller does not cancel it — it only stops this request from
        // spending a turn behind it.
        signal?.throwIfAborted()
        await backend.ensureReady()
        signal?.throwIfAborted()
        turn = await backend.startTurn({
          requestId,
          model: target,
          messages,
          tools,
          ...(reasoningEffort.value
            ? { reasoningEffort: reasoningEffort.value }
            : {})
        })
        if (forcesToolCall(body.tool_choice)) forcedTurns.add(turn.id)
        /**
         * A caller that left while the turn was being created found nothing
         * to abandon, so the listeners above did nothing. Without this check
         * the runtime starts generating for nobody and the slot is held.
         */
        if (signal?.aborted || response.destroyed) {
          abandon("The client left while the turn was starting")
          signal?.throwIfAborted()
          return
        }
      } else {
        clearParked(turn.id)
        log("Resuming a parked turn", {
          requestId,
          turnId: turn.id,
          activeModel,
          toolResults: toolResults.length
        })
      }

      emitter.start()

      const handlers: TurnStreamHandlers = {
        onText: (text) => emitter.delta(text, false),
        onReasoning: (text) => emitter.delta(text, true),
        onImage: (image) => emitter.image(image),
        onAuxiliary: (payload) => emitter.auxiliary(payload)
      }

      const driveTurn = async (): Promise<TurnResult> => {
        let pendingResults = resumeTurn === turn ? toolResults : []
        while (true) {
          const activeTurn = turn as BackendTurn
          const suspension = createSuspensionSignal()
          const unwatch = pending.watch(activeTurn.id, () =>
            suspension.trigger()
          )
          if (pending.hasUnemitted(activeTurn.id)) suspension.trigger()
          const signals = {
            suspended: suspension.promise,
            hasUnannouncedToolCalls: () => pending.hasUnemitted(activeTurn.id),
            /**
             * The same signal the queue cancels this request with. Without it a
             * backend reads on against a turn nobody is waiting for, and the
             * slot it holds is never released.
             */
            ...(signal ? { abort: signal } : {})
          }
          const results = pendingResults
          pendingResults = []
          let outcome: TurnResult
          try {
            outcome = results.length
              ? await activeTurn.resume(results, handlers, {
                  ...signals,
                  releaseToolResults: () => releaseResults(activeTurn, results)
                })
              : await activeTurn.run(handlers, signals)
          } finally {
            unwatch()
          }
          if (outcome.status !== "suspended") return outcome
          suspended = true
          settled = true
          const handedOff = await handOffToolCalls({
            turn: activeTurn,
            emitter,
            requestId
          })
          if (handedOff) return outcome
          suspended = false
          settled = false
        }
      }

      const outcome = await driveTurn()
      if (outcome.status === "suspended") return

      const finishOutcome = async (result: TurnResult): Promise<void> => {
        if (result.status === "suspended") return
        settled = true
        if (result.status === "failed") {
          emitter.fail({
            message: result.error.message,
            type: result.error.type,
            status: result.error.status ?? 502,
            ...(result.error.code !== undefined
              ? { code: result.error.code }
              : {}),
            ...(result.error.retryAfterSeconds !== undefined
              ? { retryAfterSeconds: result.error.retryAfterSeconds }
              : {})
          })
          await discardTurn(turn as BackendTurn)
          return
        }
        const tailReasoning = unsentTail(result.reasoning, emitter.reasoning)
        if (tailReasoning) emitter.delta(tailReasoning, true)
        const tailContent = unsentTail(result.content, emitter.content)
        if (tailContent) emitter.delta(tailContent, false)
        for (const image of result.images ?? []) emitter.image(image)
        if (result.sources) emitter.sources(result.sources)
        if (result.usage) emitter.usage(result.usage)
        if (
          !emitter.content &&
          !result.content &&
          emitter.images.length === 0
        ) {
          emitter.delta(buildFallbackAnswerText(result.finish), false)
        }
        emitter.finish("stop")
        await discardTurn(turn as BackendTurn)
      }

      await finishOutcome(outcome)
    } catch (error) {
      const handleRequestFailure = async (): Promise<void> => {
        const message = (error as Error).message
        console.error("[Proxy] Chat completion failed:", message)
        log("Request failed", {
          requestId,
          turnId: turn?.id,
          activeModel,
          streamMode,
          message
        })
        settled = true
        if (turn) {
          pending.closeTurn(turn.id, `The turn failed: ${message}`)
          await discardTurn(turn, { abort: true })
        }

        // Cancellation is now an ordinary way for a request to end. Reporting it
        // means writing to a socket whose reader is gone, so the turn is cleaned
        // up and logged and nothing is sent.
        if (response.destroyed || error instanceof ClientClosedError) return

        const inputError = error instanceof BackendInputError
        emitter.fail({
          message,
          type: inputError ? "BadRequest" : "ProxyError",
          status: inputError ? 400 : /Request timeout/.test(message) ? 504 : 500
        })
      }
      await handleRequestFailure()
    }
  }

  router.post(OLC_PUBLIC_ROUTES.chatCompletions, async (request, response) => {
    const requestId = createRequestId()
    const body = (
      isRecord(request.body) ? request.body : {}
    ) as ChatCompletionRequest
    const { toolResults, resumeTurn, resumeResults, foreignToolResults } =
      resolveResume(body.messages)

    log("POST /v1/chat/completions", {
      requestId,
      model: body.model,
      stream: Boolean(body.stream),
      messageCount: Array.isArray(body.messages) ? body.messages.length : 0,
      toolCount: Array.isArray(body.tools) ? body.tools.length : 0,
      resumes: resumeTurn?.id ?? null,
      toolResults: resumeResults.length,
      foreignToolResults: foreignToolResults.length
    })

    // Trailing tool results are a request to continue one specific turn. Answered
    // here rather than after the queue, so a follow-up the proxy cannot correlate
    // never waits behind a turn it will not join.
    if (foreignToolResults.length > 0) {
      sendMixedToolResults(response, requestId, toolResults, foreignToolResults)
      return
    }
    if (toolResults.length > 0 && !resumeTurn) {
      sendStaleToolResults(response, requestId, toolResults)
      return
    }

    if (resumeTurn) holdTurn(resumeTurn.id)

    const clientGone = bindRequestAbort(request, response)

    await lock(
      (signal) => {
        // The queue may have held this request for as long as another turn was
        // allowed to run. Correlate again: the turn captured above is a claim about
        // a moment that has passed, and only the backend knows if it still holds it.
        const current = resolveResume(body.messages)
        if (current.foreignToolResults.length > 0) {
          sendMixedToolResults(
            response,
            requestId,
            toolResults,
            current.foreignToolResults
          )
          return Promise.resolve()
        }
        if (toolResults.length > 0 && !current.resumeTurn) {
          sendStaleToolResults(response, requestId, toolResults)
          return Promise.resolve()
        }
        if (!current.resumeTurn) {
          return reapExcessParkedTurns(requestId).then(() =>
            runChatRequest({
              body,
              response,
              requestId,
              signal
            })
          )
        }
        return runChatRequest({
          body,
          response,
          requestId,
          resumeTurn: current.resumeTurn,
          toolResults: current.resumeResults,
          signal
        })
      },
      {
        timeoutMs: config.REQUEST_TIMEOUT_MS + 60_000,
        label: `chat-completions:${requestId}`,
        signal: clientGone.signal
      }
    ).catch((error: unknown) => {
      if (error instanceof ClientClosedError) {
        log("The client left before this request was served", { requestId })
        if (!response.writableEnded) response.end()
        return
      }
      const message = (error as Error).message
      console.error("[Proxy] Request handler error:", message)
      // A stalled queue is a temporary refusal, not a failure of this request: it
      // never started one. Saying so lets a client back off instead of retrying
      // into the same wall.
      const overloaded = error instanceof QueueOverloadedError
      const stalled = error instanceof QueueStalledError
      if (!response.headersSent) {
        if (overloaded) {
          response.setHeader("Retry-After", String(error.retryAfterSeconds))
        }
        sendJson(response, stalled || overloaded ? 503 : 500, {
          error: {
            message,
            type: stalled || overloaded ? "ServiceUnavailable" : "ProxyError",
            ...(overloaded ? { retry_after: error.retryAfterSeconds } : {})
          }
        })
      } else if (!response.writableEnded) {
        response.end()
      }
    })

    if (resumeTurn) releaseTurnHold(resumeTurn)
  })

  return {
    /**
     * What the route is still holding. Every terminal path is supposed to
     * leave both at zero, and a test that asserts the response alone cannot
     * tell a settled turn from one that merely stopped answering.
     */
    inspect: () => ({
      parkedTurns: parkedTurns.size,
      pendingCalls: pending.size,
      resumeHolds: resumeHolds.size
    }),
    /**
     * Settle everything still held, not just what is parked.
     *
     * `holdTurn` takes a resuming turn out of `parkedTurns` — its deadline is
     * suspended because a request carrying its results already exists — so a
     * shutdown that walked that map alone left a live session, its suspended
     * calls and its hold behind. The calls are the worst of the three: their
     * timers were cleared on the way in, so nothing was ever going to settle
     * them and whatever the backend awaited would hang for the life of the
     * process. The registry is asked as well, for a call parked against a
     * turn that is neither parked nor held.
     */
    shutdown: async () => {
      const held = new Set([
        ...parkedTurns.keys(),
        ...resumeHolds.keys(),
        ...pending.turnIds()
      ])
      for (const turnId of held) {
        clearParked(turnId)
        forcedTurns.delete(turnId)
        resumeHolds.delete(turnId)
        pending.failTurn(turnId, "The proxy is shutting down")
        const turn = backend.findTurn(turnId)
        if (turn) await discardTurn(turn, { abort: true })
      }
    }
  }
}

export type ChatRoutes = ReturnType<typeof registerChatRoutes>
