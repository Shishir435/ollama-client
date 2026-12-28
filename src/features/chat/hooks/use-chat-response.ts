import type { TurnMode } from "@ollama-client/contracts/turns"
import { useRef } from "react"
import type {
  PromptContextStats,
  RagSources
} from "@/application/context/build-context"
import { prepareTurnSubmission } from "@/application/turns/prepare-turn-submission"
import type { DurableTurnStart } from "@/application/turns/turn-contract"
import type { useChatConfig } from "@/features/chat/hooks/use-chat-config"
import type { ChatStreamClaim } from "@/features/chat/hooks/use-chat-stream"
import { hydrateMessageImages } from "@/features/sessions/lib/image-bytes"
import { isChatTab } from "@/lib/chat-tab"
import { queryCurrentPageTab } from "@/lib/current-page"
import { createTurnId } from "@/lib/temporary-chat"
import type { ChatMessage, SelectedModelRef } from "@/types"

interface ChatResponseOptions {
  config: ReturnType<typeof useChatConfig>
  currentSessionId: string | null
  messages: ChatMessage[]
  addMessage: (sessionId: string, message: ChatMessage) => Promise<number>
  startStream: (
    options: {
      model: string
      providerId?: string
      messages: ChatMessage[]
      sessionId: string
      generatedMessage: ChatMessage
      clientContextPrepared?: boolean
      durableTurn?: DurableTurnStart & { assistantMessageId: number }
    },
    claim: ChatStreamClaim
  ) => boolean
  claimStream: () => ChatStreamClaim | null
  releaseStreamClaim: (claim: ChatStreamClaim) => void
  currentStreamingMessageIdRef: { current: number | null }
  currentStreamingSessionIdRef: { current: string | null }
}

type GenerateOptions = {
  contextPrepared?: boolean
  durableTurn?: DurableTurnStart
  mode?: Exclude<TurnMode, "new">
  editedFromMessageId?: number
  /** Answers with this model in place of the chat's. */
  modelRef?: SelectedModelRef
  streamClaim?: ChatStreamClaim
}

const buildAssistantMessage = (
  model: string,
  ragSources: RagSources | null,
  promptContextStats: PromptContextStats | null
): ChatMessage => ({
  role: "assistant",
  content: "",
  done: false,
  model,
  metrics: ragSources
    ? {
        ragSources: ragSources.sources,
        ragQuery: ragSources.query,
        ...promptContextStats
      }
    : promptContextStats || undefined
})

const buildDurableTurn = ({
  existing,
  contextMessages,
  sessionId,
  model,
  customModel,
  mode,
  editedFromMessageId,
  config,
  browserTabId
}: {
  existing?: DurableTurnStart
  contextMessages?: ChatMessage[]
  sessionId: string
  model: string
  customModel?: string
  mode?: Exclude<TurnMode, "new">
  editedFromMessageId?: number
  config: ReturnType<typeof useChatConfig>
  browserTabId?: number
}): DurableTurnStart | undefined => {
  if (existing || !contextMessages) return existing
  const turnId = createTurnId(sessionId)
  return prepareTurnSubmission({
    id: turnId,
    sessionId,
    mode: mode ?? "regenerate",
    model,
    selectedModel: config.selectedModel,
    selectedModelRef: config.selectedModelRef,
    customModel,
    memoryEnabled: config.memoryEnabled,
    maxTabContextChars: config.maxTabContextChars,
    maxRagContextChars: config.maxRagContextChars,
    createdAt: Date.now(),
    contextMessages,
    editedFromMessageId,
    ...(browserTabId !== undefined ? { browserTabId } : {})
  })
}

export const useChatResponse = ({
  config,
  currentSessionId,
  messages,
  addMessage,
  startStream,
  claimStream,
  releaseStreamClaim,
  currentStreamingMessageIdRef,
  currentStreamingSessionIdRef
}: ChatResponseOptions) => {
  const ragSourcesRef = useRef<RagSources | null>(null)
  const promptContextStatsRef = useRef<PromptContextStats | null>(null)

  const setNextResponseMetrics = (
    ragSources: RagSources | null,
    promptContextStats: PromptContextStats | null
  ) => {
    ragSourcesRef.current = ragSources
    promptContextStatsRef.current = promptContextStats
  }

  const clearNextResponseMetrics = () => {
    setNextResponseMetrics(null, null)
  }

  const rejectBeforeClaim = (claim?: ChatStreamClaim): false => {
    if (claim) releaseStreamClaim(claim)
    return false
  }

  const generateResponse = async (
    customModel?: string,
    sessionIdParam?: string,
    contextMessages?: ChatMessage[],
    options?: GenerateOptions
  ): Promise<boolean> => {
    const sessionId = sessionIdParam || currentSessionId
    if (!sessionId) return rejectBeforeClaim(options?.streamClaim)

    /** A model's name says nothing without the provider that has it. */
    const { modelRef } = options ?? {}
    const requestConfig = modelRef
      ? {
          ...config,
          selectedModel: modelRef.modelId,
          selectedModelRef: modelRef
        }
      : config
    const modelForRequest =
      customModel ||
      requestConfig.selectedModelRef?.modelId ||
      requestConfig.selectedModel
    if (!modelForRequest) return rejectBeforeClaim(options?.streamClaim)

    const streamClaim = options?.streamClaim ?? claimStream()
    if (!streamClaim) return false

    try {
      // The conversation a turn replays carries its pictures, not references.
      const replayMessages = await hydrateMessageImages(
        contextMessages ?? messages
      )
      const assistantMessage = buildAssistantMessage(
        modelForRequest,
        ragSourcesRef.current,
        promptContextStatsRef.current
      )
      clearNextResponseMetrics()

      /** A panel's replay finds the page by asking what is active; a chat tab is. */
      const pageTab =
        contextMessages && !options?.durableTurn && isChatTab()
          ? await queryCurrentPageTab().catch(() => undefined)
          : undefined
      const assistantId = await addMessage(sessionId, assistantMessage)
      currentStreamingMessageIdRef.current = assistantId
      currentStreamingSessionIdRef.current = sessionId
      const durableTurn = buildDurableTurn({
        existing: options?.durableTurn,
        contextMessages: contextMessages ? replayMessages : undefined,
        sessionId,
        model: modelForRequest,
        customModel,
        mode: options?.mode,
        editedFromMessageId: options?.editedFromMessageId,
        config: requestConfig,
        browserTabId: pageTab?.id
      })

      const started = startStream(
        {
          model: modelForRequest,
          providerId: requestConfig.selectedModelRef?.providerId,
          messages: replayMessages,
          sessionId,
          generatedMessage: { ...assistantMessage, id: assistantId },
          clientContextPrepared: options?.contextPrepared ?? false,
          durableTurn: durableTurn
            ? { ...durableTurn, assistantMessageId: assistantId }
            : undefined
        },
        streamClaim
      )
      if (!started) throw new Error("Reserved chat stream could not start")
      return true
    } catch (error) {
      releaseStreamClaim(streamClaim)
      throw error
    }
  }

  return {
    generateResponse,
    setNextResponseMetrics,
    clearNextResponseMetrics
  }
}
