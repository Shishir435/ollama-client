import {
  resolveToolLoopState,
  ToolLoopCoordinator
} from "@ollama-client/chat-runtime/tool-loop-runtime"
import { toolLimitReachedMessage } from "@/background/lib/tool-limit-message"
import { logger } from "@/lib/logger"
import type { ChatRequest, LLMProvider } from "@/lib/providers/types"
import type { DurableToolLoopState } from "@/lib/repositories/tool-loop-runs"
import type {
  ToolCall,
  ToolContext,
  ToolDefinition,
  ToolRegistry,
  ToolResultProvenance
} from "@/lib/tools"
import {
  parseNonNativeToolCalls,
  withoutCallMarkup,
  withoutReasoning
} from "@/lib/tools/non-native/non-native-tool-parser"
import {
  buildNonNativeToolPrompt,
  formatNonNativeToolResult,
  NON_NATIVE_TOOL_CALL_OPEN
} from "@/lib/tools/non-native/non-native-tool-protocol"
import type { ChatMessage, ChatStreamMessage } from "@/types"
import { packProviderRequest, toolResultTokenLimit } from "./request-budget"
import { terminalChunkPayload } from "./terminal-chunk-payload"
import {
  isAuthorizationIndependentParallelCall,
  type PreparedToolCall,
  prepareToolCall,
  runIdOf,
  runPreparedToolCall,
  withRunIds
} from "./tool-execution"

interface StreamChatWithNonNativeToolsOptions {
  contextWindowTokens?: number
  provider: LLMProvider
  request: ChatRequest
  /** Tools to describe in the prompt; must be non-empty to be worthwhile. */
  tools: ToolDefinition[]
  registry: ToolRegistry
  onChunk: (chunk: ChatStreamMessage) => void
  signal?: AbortSignal
  ctx: ToolContext
  maxIterations?: number
  toolResultMaxChars?: number
  initialState?: DurableToolLoopState
  onCheckpoint?: (
    state: DurableToolLoopState,
    awaitingConfirmation: boolean
  ) => Promise<void>
}

const DEFAULT_MAX_ITERATIONS = 5
let streamSeq = 0

/** The conversation as the first request of the loop sends it. */
export const withNonNativeToolPrompt = (
  messages: ChatMessage[],
  tools: ToolDefinition[]
): ChatMessage[] => {
  const toolPrompt = buildNonNativeToolPrompt(tools)
  if (!toolPrompt) return [...messages]
  const copy = [...messages]
  const systemIndex = copy.findIndex((m) => m.role === "system")
  if (systemIndex >= 0) {
    copy[systemIndex] = {
      ...copy[systemIndex],
      content: `${copy[systemIndex].content}\n\n${toolPrompt}`
    }
  } else {
    copy.unshift({ role: "system", content: toolPrompt })
  }
  return copy
}

class ToolCallStreamGate {
  private full = ""
  private emitted = 0
  private capturing = false

  constructor(private readonly emit: (text: string) => void) {}

  push(delta: string): void {
    this.full += delta
    if (this.capturing) return

    const openIndex = withoutReasoning(this.full, {
      unfinished: true
    }).indexOf(NON_NATIVE_TOOL_CALL_OPEN)
    if (openIndex !== -1) {
      if (openIndex > this.emitted) {
        this.emit(this.full.slice(this.emitted, openIndex))
      }
      this.emitted = openIndex
      this.capturing = true
      return
    }

    const safeUpto = Math.max(
      this.emitted,
      this.full.length - (NON_NATIVE_TOOL_CALL_OPEN.length - 1)
    )
    if (safeUpto > this.emitted) {
      this.emit(this.full.slice(this.emitted, safeUpto))
      this.emitted = safeUpto
    }
  }

  /**
   * Shows what was held back, once it is known that no call came of it: a
   * model that only wrote about the tag, or got the call wrong, still wrote
   * the rest of its answer.
   */
  flushTail(): void {
    const held = this.full.slice(this.emitted)
    const text = this.capturing ? withoutCallMarkup(held) : held
    if (text) this.emit(text)
    this.emitted = this.full.length
  }

  get text(): string {
    return this.full
  }
}

type StreamCollectionState = {
  metrics?: ChatStreamMessage["metrics"]
  replayArtifact?: ChatStreamMessage["replayArtifact"]
  /** Generated images are an answer even when no text arrives. */
  sawImages?: boolean
  stopped: boolean
}

const isSuccessfulTerminalChunk = (chunk: ChatStreamMessage): boolean =>
  Boolean(chunk.done && !chunk.error && !chunk.aborted)

const isStoppedChunk = (chunk: ChatStreamMessage): boolean =>
  Boolean(chunk.error || chunk.aborted)

const collectNonNativeStreamChunk = (
  chunk: ChatStreamMessage,
  gate: ToolCallStreamGate,
  state: StreamCollectionState,
  onChunk: (chunk: ChatStreamMessage) => void
): void => {
  if (chunk.replayArtifact) state.replayArtifact = chunk.replayArtifact
  if (isSuccessfulTerminalChunk(chunk)) {
    if (chunk.metrics) state.metrics = chunk.metrics
    const payload = terminalChunkPayload(chunk)
    if (payload) collectNonNativeStreamChunk(payload, gate, state, onChunk)
    return
  }
  if (isStoppedChunk(chunk)) {
    state.stopped = true
    onChunk(chunk)
    return
  }
  if (typeof chunk.thinkingDelta === "string") {
    onChunk({ thinkingDelta: chunk.thinkingDelta })
  }
  if (chunk.webCitations?.length) {
    onChunk({ webCitations: chunk.webCitations })
  }
  if (chunk.generatedImages?.length) {
    state.sawImages = true
    onChunk({ generatedImages: chunk.generatedImages })
  }
  if (typeof chunk.delta === "string") gate.push(chunk.delta)
}

export const streamChatWithNonNativeTools = async ({
  contextWindowTokens,
  provider,
  request,
  tools,
  registry,
  onChunk,
  signal,
  ctx,
  maxIterations = DEFAULT_MAX_ITERATIONS,
  toolResultMaxChars,
  initialState,
  onCheckpoint
}: StreamChatWithNonNativeToolsOptions): Promise<void> => {
  const state: DurableToolLoopState = resolveToolLoopState(
    initialState,
    () => ({
      iteration: 0,
      phase: "model",
      taintGeneration: ctx.taintGeneration ?? 0,
      workingMessages: withNonNativeToolPrompt(request.messages, tools),
      toolRuns: []
    })
  )
  const coordinator = new ToolLoopCoordinator(state, onCheckpoint)
  const workingMessages = state.workingMessages
  const baseRequest: ChatRequest = { ...request, tools: undefined }
  const toolRuns = state.toolRuns
  const streamId = ++streamSeq

  if (initialState) onChunk({ toolRuns: [...toolRuns] })

  for (; state.iteration < maxIterations;) {
    if (signal?.aborted) {
      onChunk({ done: true, aborted: true })
      return
    }

    if (state.phase === "model") {
      const gate = new ToolCallStreamGate((text) => onChunk({ delta: text }))
      const streamState: StreamCollectionState = { stopped: false }

      await provider.streamChat(
        packProviderRequest(
          provider,
          { ...baseRequest, messages: workingMessages },
          contextWindowTokens ?? Infinity
        ),
        (chunk) =>
          collectNonNativeStreamChunk(chunk, gate, streamState, onChunk),
        signal
      )

      if (streamState.stopped) return
      coordinator.setMetrics(streamState.metrics)

      const { toolCalls: parsedCalls } = parseNonNativeToolCalls(gate.text)
      const toolCalls = parsedCalls.map((call) => ({
        ...call,
        id: `s${streamId}_i${state.iteration}_${call.id}`
      }))

      if (toolCalls.length === 0) {
        gate.flushTail()
        onChunk({
          done: true,
          metrics: streamState.metrics,
          toolRuns: [...toolRuns],
          replayArtifact: streamState.replayArtifact
        })
        return
      }

      workingMessages.push({
        role: "assistant",
        content: gate.text,
        replayArtifact: streamState.replayArtifact
      })
      await coordinator.enterTools(withRunIds(toolCalls), "non-native")
    }

    const responseParts = state.nonNativeResponseParts ?? []

    const startToolRun = (item: PreparedToolCall) => {
      item.interrupted = coordinator.wasInterrupted(runIdOf(item.call))
      item.run = coordinator.reuseOrAddToolRun(item.run)
      onChunk({ toolRuns: [...toolRuns] })
    }

    const runAndFormat = async (
      item: PreparedToolCall
    ): Promise<{ content: string; provenance: ToolResultProvenance }> => {
      const { content, result } = await runPreparedToolCall(
        item,
        registry,
        ctx,
        signal,
        () => onChunk({ toolRuns: [...toolRuns] }),
        coordinator.hasCheckpointWriter
          ? () => coordinator.checkpoint(true)
          : undefined,
        coordinator.hasCheckpointWriter
          ? () => coordinator.checkpoint()
          : undefined,
        () =>
          toolResultTokenLimit({
            provider,
            request: { ...baseRequest, messages: workingMessages },
            contextWindow: contextWindowTokens ?? Infinity,
            collected: responseParts.map((content) => ({ content })),
            outstanding: coordinator.outstandingCalls
          })
      )
      onChunk({ toolRuns: [...toolRuns] })
      return {
        content: formatNonNativeToolResult(item.call.name, content),
        provenance: result.provenance ?? "trusted"
      }
    }

    const collect = (result: {
      content: string
      provenance: ToolResultProvenance
    }) => {
      responseParts.push(result.content)
    }

    const prepareAtCurrentGeneration = (
      call: ToolCall,
      taintGeneration: number
    ) =>
      prepareToolCall(registry, call, toolResultMaxChars, {
        ...ctx,
        taintGeneration
      })

    await coordinator.executePendingTools({
      prepare: prepareAtCurrentGeneration,
      canJoinParallelGroup: (call) =>
        isAuthorizationIndependentParallelCall(
          registry,
          call,
          toolResultMaxChars
        ),
      start: startToolRun,
      execute: runAndFormat,
      collect
    })

    await coordinator.completeToolPhase(() => {
      workingMessages.push({
        role: "user",
        content: responseParts.join("\n")
      })
    })
  }

  logger.warn(
    "Non-native tool loop hit max iterations",
    "streamChatWithNonNativeTools",
    { maxIterations }
  )
  if (signal?.aborted) {
    onChunk({ done: true, aborted: true })
    return
  }

  let answered = false
  const finalGate = new ToolCallStreamGate((text) => {
    if (text.trim()) answered = true
    onChunk({ delta: text })
  })
  const synthesisState: StreamCollectionState = {
    metrics: state.lastMetrics,
    stopped: false
  }

  await provider.streamChat(
    packProviderRequest(
      provider,
      { ...baseRequest, messages: workingMessages },
      contextWindowTokens ?? Infinity
    ),
    (chunk) =>
      collectNonNativeStreamChunk(chunk, finalGate, synthesisState, onChunk),
    signal
  )

  if (synthesisState.stopped) return
  finalGate.flushTail()
  /** A reply that was only one more call shows nothing, so it is no answer. */
  if (!answered && !synthesisState.sawImages) {
    onChunk({ delta: toolLimitReachedMessage() })
  }
  onChunk({
    done: true,
    metrics: synthesisState.metrics,
    toolRuns: [...toolRuns],
    replayArtifact: synthesisState.replayArtifact
  })
}
