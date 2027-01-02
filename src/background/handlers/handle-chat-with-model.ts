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
  buildActiveTabNote,
  offersTabTools
} from "@/background/lib/build-tool-system-guidance"
import {
  buildChatRequest,
  getSessionDisabledConnectorIds,
  historyReaderFor,
  injectSystemMessage,
  promptHistory,
  replayTabNotes,
  resolveSystemPrompt,
  tabNoteReaderFor,
  toolGuidance
} from "@/background/lib/chat-prompt"
import { withErrorContext } from "@/background/lib/error-handler"
import { isImageOnlyModel } from "@/background/lib/image-only-model"
import { whileAnswering } from "@/background/lib/prime-chat-prompt"
import { packProviderRequest } from "@/background/lib/request-budget"
import {
  resolveModelCapabilities,
  resolveModelTools
} from "@/background/lib/resolve-model-tools"
import { hasRetrievalTool } from "@/background/lib/retrieval-tools"
import { safePostChatStreamEvent } from "@/background/lib/runtime-delivery"
import {
  contextPrefix,
  lastQuestion,
  rememberSentContext,
  reuseSentContext
} from "@/background/lib/sent-context"
import {
  streamChatWithNonNativeTools,
  withNonNativeToolPrompt
} from "@/background/lib/stream-chat-with-non-native-tools"
import { streamChatWithTools } from "@/background/lib/stream-chat-with-tools"
import { streamPageSummary } from "@/background/lib/stream-page-summary"
import { buildToolContext } from "@/background/lib/tool-turn-context"
import { rememberTabNote } from "@/background/lib/turn-tab-notes"
import { createAppError, isAbortError } from "@/lib/error-utils"
import { logger } from "@/lib/logger"
import { resolveProviderBaseUrl } from "@/lib/providers/base-url"
import { contextLengthHint } from "@/lib/providers/capabilities"
import { resolveProviderNumCtx } from "@/lib/providers/effective-context"
import { ProviderFactory } from "@/lib/providers/factory"
import { assertProviderEnabled } from "@/lib/providers/provider-policy"
import type { ChatRequest } from "@/lib/providers/types"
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

const latestUserMessage = (messages: ChatMessage[]): ChatMessage | undefined =>
  [...messages].reverse().find((message) => message.role === "user")

/**
 * Leaves page text where an earlier question already has it, for the model
 * that read it there. Returns what now stands before the newest question.
 */
const placeSentContext = async (
  messages: ChatMessage[],
  typed: string | undefined,
  reader: Parameters<typeof reuseSentContext>[1] | undefined
): Promise<string> => {
  const last = lastQuestion(messages)
  if (!reader || typed === undefined || last === -1) return ""
  const prefix = contextPrefix(messages[last].content, typed)
  const placed = await reuseSentContext(messages, reader, prefix)
  if (placed !== prefix)
    messages[last] = { ...messages[last], content: placed + typed }
  return placed
}

/**
 * Whether the model is about to read words the user did not type: page, file
 * or memory text joined to this question or left at an earlier one. A standing
 * "always allow" was given for the user's own requests, not for those.
 */
const carriesOutsideText = (
  sent: ChatMessage[],
  typed: ChatMessage[],
  question: string | undefined
): boolean => {
  const last = lastQuestion(sent)
  return sent.some(
    ({ role, content }, index) =>
      role === "user" &&
      content !==
        (index === last && question !== undefined
          ? question
          : typed[index]?.content)
  )
}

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

/** Chats already told that their model has no room for tools; once per worker is enough. */
const toolsOmittedNotices = new Set<string>()

const noticeToolsOmitted = (
  port: ChatStreamSink,
  requestId: string,
  chat: string
): void => {
  if (toolsOmittedNotices.has(chat)) return
  toolsOmittedNotices.add(chat)
  safePostChatStreamEvent(port, {
    version: 1,
    type: CHAT_STREAM_EVENT_TYPES.CONTEXT_WARNING,
    requestId,
    payload: {
      variant: "default",
      titleKey: "chat.errors.tools_omitted_title",
      descriptionKey: "chat.errors.tools_omitted_description"
    }
  })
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
 * Streaming chat interactions.
 * Features:
 * 1. Preservation of conversation history.
 * 2. Automated memory/RAG injection from past conversations.
 * 3. Dynamic system prompt assembly.
 * 4. Cross-origin safe message streaming via browser ports.
 */
const answerChat = withErrorContext(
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
    const preparedMessages = promptHistory(conversationMessages)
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
    const systemPrompt = await resolveSystemPrompt(
      msg.payload.sessionId,
      modelParams,
      workspace
    )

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

    const latestUserText =
      msg.payload.userText ?? latestUserMessage(conversationMessages)?.content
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

    const { pageSummary } = msg.payload
    if (pageSummary && !imageOnly) {
      try {
        const contextWindowTokens = await resolveProviderNumCtx(
          provider,
          model,
          modelParams.num_ctx,
          { signal: ac.signal, hint: contextLengthHint(capabilities) }
        )
        await streamPageSummary({
          provider,
          request: buildChatRequest(
            model,
            [],
            modelParams,
            contextWindowTokens,
            null
          ),
          systemPrompt,
          contextWindowTokens,
          plan: pageSummary,
          onChunk: createChunkHandler(port, isPortClosed),
          onSources: (sources) =>
            safePostChatStreamEvent(port, {
              version: 1,
              type: CHAT_STREAM_EVENT_TYPES.RAG_SOURCES,
              payload: { sources, query: pageSummary.request }
            }),
          signal: ac.signal
        })
      } finally {
        clearAbortController(abortKey)
      }
      return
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
    const tabNote = offersTabTools(resolvedTools?.tools)
      ? buildActiveTabNote(
          await resolveActiveTabContext(msg.payload.browserTabId)
        )
      : ""
    const reader = historyReaderFor(msg.payload.sessionId, provider, model)
    const sentPrefix = await placeSentContext(
      preparedMessages,
      msg.payload.userText,
      reader
    )
    const outsideText =
      contextHeader !== "" ||
      carriesOutsideText(
        preparedMessages,
        promptHistory(conversationMessages),
        msg.payload.userText
      )
    const tabNoteReader = tabNoteReaderFor(resolvedTools, reader)
    if (tabNoteReader) await replayTabNotes(preparedMessages, tabNoteReader)
    const withoutTools = [...preparedMessages]
    injectSystemMessage(withoutTools, systemPrompt, "", contextHeader)
    injectSystemMessage(
      preparedMessages,
      systemPrompt,
      toolGuidance(resolvedTools),
      contextHeader + tabNote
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
    let request = buildChatRequest(
      model,
      preparedMessages,
      modelParams,
      contextWindowTokens,
      resolvedTools
    )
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

    let toolsOmitted = false
    /**
     * Tool definitions alone can fill a 4K window, which refused even a first
     * "hello". When they are what does not fit, the question is answered
     * without them.
     */
    const packRequest = (): ChatRequest => {
      const promptTools =
        resolvedTools?.mode === "non-native" ? resolvedTools.tools : []
      try {
        /** Tools described in the prompt join it later; they must fit as well. */
        if (promptTools.length)
          packProviderRequest(
            provider,
            {
              ...request,
              messages: withNonNativeToolPrompt(request.messages, promptTools)
            },
            contextWindowTokens
          )
        return packProviderRequest(provider, request, contextWindowTokens)
      } catch (error) {
        if (!resolvedTools?.tools.length) throw error
        const packed = packProviderRequest(
          provider,
          { ...request, messages: withoutTools, tools: undefined },
          contextWindowTokens
        )
        toolsOmitted = true
        noticeToolsOmitted(
          port,
          msg.payload.requestId || abortKey,
          `${msg.payload.sessionId ?? ""}::${provider.id}::${model}`
        )
        return packed
      }
    }

    const runToolGeneration = async () => {
      if (toolsOmitted) return false
      if (!resolvedTools || resolvedTools.tools.length === 0) return false
      const { getToolRegistry } = await import("@/lib/tools")
      const toolResultMaxChars = await readSetting(
        SETTINGS.MAX_TOOL_RESULT_CHARS
      )
      const ctx = {
        ...buildToolContext(msg, ac.signal, disabledConnectorIds),
        taintGeneration: outsideText ? 1 : 0
      }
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
      request = packRequest()
      const askedId = latestUserMessage(conversationMessages)?.id
      if (tabNoteReader && askedId !== undefined) {
        await rememberTabNote(
          tabNoteReader,
          askedId,
          toolsOmitted ? "" : tabNote
        )
      }
      if (reader && askedId !== undefined)
        await rememberSentContext(reader, askedId, sentPrefix)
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

/** Main handler: answers with early prompt reads stopped until it is done. */
export const handleChatWithModel: typeof answerChat = (...args) =>
  whileAnswering(() => answerChat(...args))
