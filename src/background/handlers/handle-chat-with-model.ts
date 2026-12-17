import {
  currentRetrievalPolicy,
  resolveRetrievalPolicy
} from "@/application/context/retrieval-policy"
import {
  clearAbortController,
  setAbortController
} from "@/background/lib/abort-controller-registry"
import { resolveActiveTabContext } from "@/background/lib/active-tab-context"
import {
  buildBrowserContextGuidance,
  buildToolSystemGuidance,
  offersTabTools
} from "@/background/lib/build-tool-system-guidance"
import {
  replayableHistory,
  withoutAgentResults
} from "@/background/lib/conversation-history"
import { withErrorContext } from "@/background/lib/error-handler"
import { isImageOnlyModel } from "@/background/lib/image-only-model"
import { packProviderRequest } from "@/background/lib/request-budget"
import {
  resolveModelCapabilities,
  resolveModelTools
} from "@/background/lib/resolve-model-tools"
import { hasRetrievalTool } from "@/background/lib/retrieval-tools"
import { safePostChatStreamEvent } from "@/background/lib/runtime-delivery"
import { streamChatWithNonNativeTools } from "@/background/lib/stream-chat-with-non-native-tools"
import { streamChatWithTools } from "@/background/lib/stream-chat-with-tools"
import { buildToolContext } from "@/background/lib/tool-turn-context"
import { createAppError, isAbortError } from "@/lib/error-utils"
import { logger } from "@/lib/logger"
import { resolveProviderBaseUrl } from "@/lib/providers/base-url"
import { contextLengthHint } from "@/lib/providers/capabilities"
import { resolveProviderNumCtx } from "@/lib/providers/effective-context"
import { ProviderFactory } from "@/lib/providers/factory"
import { assertProviderEnabled } from "@/lib/providers/provider-policy"
import type { ChatRequest } from "@/lib/providers/types"
import {
  getDisabledConnectorIds,
  getSession
} from "@/lib/repositories/chat-history"
import { getResolvedModelConfig } from "@/lib/repositories/model-configs"
import {
  deleteToolLoopRun,
  getToolLoopRun,
  makeToolLoopRunWriter,
  type ToolLoopMode
} from "@/lib/repositories/tool-loop-runs"
import { readSetting } from "@/lib/storage/setting-access"
import { SETTINGS } from "@/lib/storage/settings"
import { workspaceFor } from "@/lib/workspaces/catalog"
import { isLocalModel } from "@/lib/workspaces/policy"
import { CHAT_STREAM_EVENT_TYPES } from "@/protocol/streams"
import type {
  ChatMessage,
  ChatStreamMessage,
  ChatStreamSink,
  ChatWithModelMessage,
  PortStatusFunction
} from "@/types"

const getSessionSystemPrompt = async (
  sessionId?: string
): Promise<string | undefined> => {
  if (!sessionId) return undefined
  try {
    const session = await getSession(sessionId)
    return session?.systemPrompt?.trim() || undefined
  } catch (error) {
    logger.debug(
      "Failed to read per-chat system prompt",
      "handleChatWithModel",
      { error }
    )
    return undefined
  }
}

/**
 * The connectors this chat switched off, read from the stored session. The
 * request never carries it: the background owns the choice, so a stale or
 * forged panel cannot widen what a turn may call. An unreadable choice fails
 * closed: every connector is off for the turn.
 */
export const getSessionDisabledConnectorIds = async (
  sessionId?: string
): Promise<readonly string[]> => {
  if (!sessionId) return []
  try {
    return await getDisabledConnectorIds(sessionId)
  } catch (error) {
    logger.warn(
      "Failed to read per-chat connector selection; connectors are off for this turn",
      "handleChatWithModel",
      { error }
    )
    const { getToolRegistry } = await import("@/lib/tools")
    return (await getToolRegistry().listDefinitions()).flatMap(
      (definition) => definition.connectorId ?? []
    )
  }
}

const latestUserMessage = (messages: ChatMessage[]): ChatMessage | undefined =>
  [...messages].reverse().find((message) => message.role === "user")

const capContext = (formattedContext: string, maxChars: number): string => {
  if (maxChars <= 0 || formattedContext.length <= maxChars) {
    return formattedContext
  }
  const marker = "\n\n[Context truncated due to length]"
  return `${formattedContext.slice(0, Math.max(0, maxChars - marker.length))}${marker}`
}

const buildMemoryContextHeader = async ({
  enabled,
  clientContextPrepared,
  retrievalToolsActive,
  conversationMessages,
  port,
  signal,
  requestId
}: {
  enabled: boolean
  clientContextPrepared?: boolean
  retrievalToolsActive: boolean
  conversationMessages: ChatMessage[]
  port: ChatStreamSink
  signal: AbortSignal
  requestId: string
}): Promise<string> => {
  if (!enabled || clientContextPrepared || retrievalToolsActive) return ""
  const lastUserMessage = conversationMessages[conversationMessages.length - 1]
  if (!lastUserMessage || lastUserMessage.role !== "user") return ""

  const { retrieveContextEnhanced, formatEnhancedResults } =
    await import("@/application/context/rag/rag-pipeline")
  const enhancedResults = await retrieveContextEnhanced(
    lastUserMessage.content,
    {
      type: "chat",
      signal
    }
  ).catch((error: unknown) => {
    signal.throwIfAborted()
    if (isAbortError(error)) throw error
    logger.warn("Memory retrieval unavailable", "handleChatWithModel", {
      error
    })
    safePostChatStreamEvent(port, {
      version: 1,
      type: CHAT_STREAM_EVENT_TYPES.CONTEXT_WARNING,
      requestId,
      payload: {
        variant: "destructive",
        titleKey: "chat.errors.context_retrieval_warning_title",
        descriptionKey: "chat.errors.context_retrieval_warning_description"
      }
    })
    return []
  })
  if (enhancedResults.length === 0) return ""

  const { formattedContext, sources } = formatEnhancedResults(enhancedResults)
  const maxRagChars = await readSetting(SETTINGS.MAX_RAG_CONTEXT_CHARS)
  const cappedContext = capContext(formattedContext, maxRagChars)

  logger.info(
    `Injected ${enhancedResults.length} past context items`,
    "handleChatWithModel",
    {
      contextChars: cappedContext.length,
      truncated: cappedContext.length < formattedContext.length
    }
  )

  try {
    safePostChatStreamEvent(port, {
      version: 1,
      type: CHAT_STREAM_EVENT_TYPES.RAG_SOURCES,
      payload: { sources, query: lastUserMessage.content }
    })
  } catch (error) {
    logger.warn("Failed to send RAG sources", "handleChatWithModel", { error })
  }

  return `\n\nIMPORTANT: You have access to context from previous conversations:\n${cappedContext}\n\nUse this context to provide personalized responses.`
}

const injectSystemMessage = (
  messages: ChatMessage[],
  systemPrompt: string,
  contextHeader: string,
  guidance: string
): void => {
  if (!messages.some((message) => message.role === "system")) {
    messages.unshift({ role: "system", content: systemPrompt })
  }
  const dynamicContext = contextHeader + guidance
  if (!dynamicContext) return
  const block = `<runtime_context>${dynamicContext}\n</runtime_context>`
  let userIndex = messages.length - 1
  while (userIndex >= 0 && messages[userIndex].role !== "user") userIndex -= 1
  if (userIndex >= 0) {
    messages[userIndex] = {
      ...messages[userIndex],
      content: `${messages[userIndex].content}\n\n${block}`
    }
    return
  }
  /**
   * With no user turn to carry it, the context becomes its own trailing
   * system message: the leading system prompt stays byte-stable for caching,
   * and no user turn is fabricated to change the roles.
   */
  messages.push({ role: "system", content: block })
}

const createChunkHandler = (
  port: ChatStreamSink,
  isPortClosed: PortStatusFunction
) => {
  port.streamSequence = 0
  return (chunk: ChatStreamMessage) => {
    if (isPortClosed()) return

    if (process.env.NODE_ENV === "development") {
      logger.debug("Chat stream chunk", "ChatStream", {
        hasDelta: typeof chunk.delta === "string" && chunk.delta.length > 0,
        deltaPreview:
          typeof chunk.delta === "string"
            ? chunk.delta.slice(0, 120)
            : undefined,
        hasThinkingDelta:
          typeof chunk.thinkingDelta === "string" &&
          chunk.thinkingDelta.length > 0,
        done: chunk.done,
        error: chunk.error
      })
    }
    const seq = port.streamSequence ?? 0
    port.streamSequence = seq + 1
    safePostChatStreamEvent(port, {
      version: 1,
      type: CHAT_STREAM_EVENT_TYPES.CHUNK,
      ...chunk,
      seq
    })
  }
}

/**
 * Main handler for streaming chat interactions.
 * Features:
 * 1. Preservation of conversation history.
 * 2. Automated memory/RAG injection from past conversations.
 * 3. Dynamic system prompt assembly.
 * 4. Cross-origin safe message streaming via browser ports.
 */
export const handleChatWithModel = withErrorContext(
  async (
    msg: ChatWithModelMessage,
    port: ChatStreamSink,
    isPortClosed: PortStatusFunction
  ) => {
    const { model, providerId, messages } = msg.payload
    const abortKey = msg.payload.requestId || port.abortScopeKey || port.name
    const ac = new AbortController()
    setAbortController(abortKey, ac)

    const workspace = await workspaceFor(msg.payload.sessionId)
    const modelParams = await getResolvedModelConfig(model, providerId)
    const conversationMessages = messages.filter(
      (message) => !message.metrics?.permissionNotice
    )
    const preparedMessages = replayableHistory(
      withoutAgentResults(conversationMessages)
    )
    const isMemoryEnabled = await readSetting(SETTINGS.MEMORY_ENABLED)
    const retrievalPolicy = msg.payload.retrievalPolicy
      ? await currentRetrievalPolicy(msg.payload.retrievalPolicy, ac.signal)
      : await resolveRetrievalPolicy({
          sessionId: msg.payload.sessionId,
          memoryEnabled: isMemoryEnabled,
          groundedOnlyMode: false,
          signal: ac.signal
        })
    msg = { ...msg, payload: { ...msg.payload, retrievalPolicy } }
    const sessionSystemPrompt = await getSessionSystemPrompt(
      msg.payload.sessionId
    )
    const systemPrompt = [
      sessionSystemPrompt ||
        modelParams.system ||
        "You are a helpful AI assistant.",
      workspace?.instructions
    ]
      .filter(Boolean)
      .join("\n\n")

    const provider = await ProviderFactory.getProviderForModel(
      model,
      providerId
    )
    assertProviderEnabled(provider, model)
    if (workspace?.localOnly && !isLocalModel(provider.config, model)) {
      throw createAppError("This workspace requires a local model.", {
        kind: "validation",
        status: 400,
        userMessage: "Choose a local model for this workspace."
      })
    }

    const latestUserText = latestUserMessage(conversationMessages)?.content
    const resolvedCapabilities = await resolveModelCapabilities(
      model,
      providerId,
      provider,
      ac.signal
    )
    const { capabilities, states } = resolvedCapabilities
    const imageOnly = isImageOnlyModel(capabilities, states)
    const imageGenerator = imageOnly ? provider.generateImage : undefined
    if (imageOnly && !imageGenerator) {
      throw createAppError("Provider does not support image generation.", {
        kind: "validation",
        status: 400,
        code: "OLC-INPUT-UNSUPPORTED",
        phase: "configuration",
        providerId: provider.id,
        providerName: provider.config.name,
        model,
        userMessage:
          "This provider cannot generate images. Disable the image-output override or choose another provider."
      })
    }

    const disabledConnectorIds = await getSessionDisabledConnectorIds(
      msg.payload.sessionId
    )
    const resolvedTools = imageGenerator
      ? null
      : await resolveModelTools(
          model,
          providerId,
          provider,
          latestUserText,
          resolvedCapabilities,
          ac.signal,
          msg.payload.retrievalPolicy,
          disabledConnectorIds,
          msg.payload.sessionId
        )
    /**
     * Both native modes send tool definitions; they differ only in the role a
     * result returns under. Checking for `native` alone left a model probed
     * as `native-user-results` offered no tools at all.
     */
    const nativeTools =
      resolvedTools && resolvedTools.mode !== "non-native"
        ? resolvedTools.tools
        : undefined
    const contextHeader = await buildMemoryContextHeader({
      enabled:
        !!retrievalPolicy?.memoryEnabled &&
        retrievalPolicy.ragEnabled &&
        !retrievalPolicy.groundedOnlyMode,
      clientContextPrepared: msg.payload.clientContextPrepared,
      retrievalToolsActive: hasRetrievalTool(resolvedTools),
      conversationMessages,
      port,
      signal: ac.signal,
      requestId: msg.payload.requestId || abortKey
    })
    const browserContext = buildBrowserContextGuidance(
      resolvedTools?.tools,
      offersTabTools(resolvedTools?.tools)
        ? await resolveActiveTabContext(msg.payload.browserTabId)
        : undefined
    )
    injectSystemMessage(
      preparedMessages,
      systemPrompt,
      contextHeader,
      browserContext + buildToolSystemGuidance(nativeTools)
    )

    /**
     * One number for the wire and for budgeting, resolved the way every other
     * request to this model resolves it, so the runner is never asked to reload
     * for a different window between a warmup, a rewrite and the answer.
     */
    const contextWindowTokens = await resolveProviderNumCtx(
      provider,
      model,
      modelParams.num_ctx,
      {
        signal: ac.signal,
        hint: contextLengthHint(capabilities)
      }
    )
    let request: ChatRequest = {
      model,
      messages: preparedMessages,
      temperature: modelParams.temperature,
      top_p: modelParams.top_p,
      top_k: modelParams.top_k,
      repeat_penalty: modelParams.repeat_penalty,
      repeat_last_n: modelParams.repeat_last_n,
      seed: modelParams.seed,
      num_ctx: contextWindowTokens,
      num_predict: modelParams.num_predict,
      min_p: modelParams.min_p,
      stop: modelParams.stop,
      num_thread: modelParams.num_thread,
      num_gpu: modelParams.num_gpu,
      num_batch: modelParams.num_batch,
      keep_alive: modelParams.keep_alive,
      reasoningEffort: modelParams.reasoning_effort,
      tools: nativeTools
    }
    const onChunk = createChunkHandler(port, isPortClosed)

    const runImageGeneration = async () => {
      if (!imageGenerator) return false
      const userMessage = latestUserMessage(conversationMessages)
      await imageGenerator.call(
        provider,
        {
          model,
          prompt: userMessage?.content ?? "",
          images: userMessage?.images
        },
        onChunk,
        ac.signal
      )
      return true
    }

    const runToolGeneration = async () => {
      if (!resolvedTools || resolvedTools.tools.length === 0) return false
      const { getToolRegistry } = await import("@/lib/tools")
      const toolResultMaxChars = await readSetting(
        SETTINGS.MAX_TOOL_RESULT_CHARS
      )
      const ctx = buildToolContext(msg, ac.signal, disabledConnectorIds)
      const mode: ToolLoopMode = resolvedTools.mode
      const durableRun = msg.payload.requestId
        ? await getToolLoopRun(msg.payload.requestId)
        : null
      const initialState =
        durableRun &&
        durableRun.model === model &&
        durableRun.mode === mode &&
        durableRun.sessionId === msg.payload.sessionId
          ? durableRun.state
          : undefined
      const writeCheckpoint = makeToolLoopRunWriter()
      const onCheckpoint = msg.payload.requestId
        ? async (
            state: NonNullable<typeof initialState>,
            awaitingConfirmation: boolean
          ) => {
            await writeCheckpoint({
              requestId: msg.payload.requestId as string,
              sessionId: msg.payload.sessionId,
              model,
              providerId,
              mode,
              status: awaitingConfirmation
                ? "awaiting-confirmation"
                : "running",
              state,
              updatedAt: Date.now()
            })
          }
        : undefined

      try {
        if (resolvedTools.mode === "non-native") {
          await streamChatWithNonNativeTools({
            contextWindowTokens,
            provider,
            request,
            tools: resolvedTools.tools,
            registry: getToolRegistry(),
            onChunk,
            signal: ac.signal,
            ctx,
            toolResultMaxChars,
            initialState,
            onCheckpoint
          })
        } else {
          await streamChatWithTools({
            contextWindowTokens,
            provider,
            request,
            registry: getToolRegistry(),
            onChunk,
            signal: ac.signal,
            ctx,
            toolResultMaxChars,
            toolResultMode:
              resolvedTools.mode === "native-user-results" ? "user" : "tool",
            initialState,
            onCheckpoint
          })
        }
      } finally {
        if (msg.payload.requestId) {
          await deleteToolLoopRun(msg.payload.requestId).catch((error) => {
            logger.warn(
              "Failed to remove completed tool-loop checkpoint",
              "handleChatWithModel",
              { error }
            )
          })
        }
      }
      return true
    }

    try {
      if (await runImageGeneration()) return
      request = packProviderRequest(provider, request, contextWindowTokens)
      if (await runToolGeneration()) return
      await provider.streamChat(request, onChunk, ac.signal)
    } finally {
      clearAbortController(abortKey)
    }
  },
  {
    handler: "handleChatWithModel",
    operation: "streaming chat",
    resolveDiagnosticSessionId: (msg) => msg.payload.sessionId,
    resolveProviderErrorContext: async (msg) => {
      const { model, providerId } = msg.payload
      const provider = await ProviderFactory.getProviderForModel(
        model,
        providerId
      )
      return {
        providerId: provider.id,
        providerName: provider.config.name,
        model,
        baseUrl:
          provider.config.type === "browser"
            ? undefined
            : resolveProviderBaseUrl(provider.config)
      }
    }
  }
)
