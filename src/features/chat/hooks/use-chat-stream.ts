import { useLayoutEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import {
  type ChatStreamPort,
  ChatStreamSession,
  type ChatStreamSessionCallbacks,
  type ChatStreamStartOptions
} from "@/application/turns/chat-stream-session"
import {
  isAnswerSettled,
  isShownBranchCurrent,
  lockChat
} from "@/features/chat/lib/chat-lock"
import { useToast } from "@/hooks/use-toast"
import { browser } from "@/lib/browser-api"
import { MESSAGE_KEYS } from "@/lib/constants"
import { EXTERNAL_URLS } from "@/lib/constants/urls"
import { getDisplayErrorMessage } from "@/lib/error-display"
import { logger } from "@/lib/logger"
import {
  providerErrorUserMessage,
  refineProviderFailureMessageKey
} from "@/lib/providers/provider-errors"
import { getProviderDisplayName } from "@/lib/providers/registry"
import { sendRuntimeMessage } from "@/lib/retained-runtime-messages"
import { isTemporaryChatId } from "@/lib/temporary-chat"
import type { ChatMessage } from "@/types"

export type { ChatStreamClaim } from "@/application/turns/chat-stream-session"

export interface UseChatStreamProps {
  setMessages: (messages: ChatMessage[]) => void | Promise<void>
  setIsLoading: (v: boolean) => void
  setIsStreaming: (v: boolean) => void
  onToken?: (token: string) => void
  onSuccessfulResponse?: (message: ChatMessage) => void | Promise<void>
}

const createPort = (): ChatStreamPort => {
  const port = browser.runtime.connect({
    name: MESSAGE_KEYS.PROVIDER.STREAM_RESPONSE
  })
  return {
    postMessage: (message) => port.postMessage(message),
    disconnect: () => port.disconnect(),
    addMessageListener: (listener) => port.onMessage.addListener(listener),
    removeMessageListener: (listener) =>
      port.onMessage.removeListener(listener),
    addDisconnectListener: (listener) =>
      port.onDisconnect.addListener(listener),
    removeDisconnectListener: (listener) =>
      port.onDisconnect.removeListener(listener)
  }
}

const createRequestId = () =>
  globalThis.crypto?.randomUUID?.() ||
  `chat-stream-${Date.now()}-${Math.random().toString(36).slice(2)}`

const stopDurableTurn = (requestId: string) => {
  sendRuntimeMessage(MESSAGE_KEYS.PROVIDER.STOP_GENERATION, {
    payload: { requestId }
  }).catch((error) => {
    logger.error("Failed to send stop message", "useChatStream", { error })
  })
}

type TerminalCallback = NonNullable<ChatStreamSessionCallbacks["onTerminal"]>
type Terminal = Parameters<TerminalCallback>[0]
type TerminalOptions = Parameters<TerminalCallback>[1]
type ErrorTerminal = Extract<Terminal, { type: "error" }>

const resolveTerminalErrorContext = (
  terminal: ErrorTerminal,
  options: TerminalOptions
) => {
  const { error } = terminal
  const isProviderError = error.kind === "provider"
  const providerId =
    error.providerId || (isProviderError ? options.providerId : undefined)
  const providerName =
    error.providerName ||
    (providerId ? getProviderDisplayName(providerId) : undefined)
  return {
    isProviderError,
    providerId,
    providerName,
    model: error.model || options.model
  }
}

export const useChatStream = ({
  setMessages,
  setIsLoading,
  setIsStreaming,
  onToken,
  onSuccessfulResponse
}: UseChatStreamProps) => {
  const { t } = useTranslation()
  const { toast } = useToast()
  const [session] = useState(
    () =>
      new ChatStreamSession({
        connectPort: createPort,
        schedule: (callback, delayMs) => window.setTimeout(callback, delayMs),
        watch: (check, everyMs) => {
          const timer = window.setInterval(check, everyMs)
          return () => window.clearInterval(timer)
        },
        createRequestId,
        lockChat,
        getLastDisconnectError: () => browser.runtime.lastError?.message,
        stopDurableTurn
      })
  )

  const renderAssistant = (
    assistant: ChatMessage,
    options: ChatStreamStartOptions
  ) => setMessages([...options.messages, assistant])

  const handleErrorTerminal = (
    terminal: ErrorTerminal,
    options: TerminalOptions
  ): void => {
    const { error, partial } = terminal
    const context = resolveTerminalErrorContext(terminal, options)
    const provider = context.providerName || t("chat.errors.provider_fallback")
    const messageKey = refineProviderFailureMessageKey(error.messageKey, error)
    const localizedUserMessage = messageKey
      ? t(messageKey, {
          provider,
          model: context.model || t("chat.errors.model_fallback"),
          setupGuideUrl: EXTERNAL_URLS.SETUP_GUIDE
        })
      : error.userMessage
    const message = getDisplayErrorMessage(error) || t("chat.errors.no_message")
    const errMsg =
      localizedUserMessage ??
      (context.isProviderError && error.status > 0
        ? providerErrorUserMessage(error.status, {
            providerName: context.providerName,
            model: context.model,
            baseUrl: error.baseUrl
          })
        : context.providerName
          ? t("chat.errors.unknown_error", { message, provider })
          : t("chat.errors.unknown_error_generic", { message }))

    /*
     * The failure is rendered as the assistant's own bubble, with its retry
     * and issue-report actions. No toast: it would only repeat that bubble.
     */
    void renderAssistant(
      {
        ...partial,
        /**
         * Text the model had already written stays the body, as it does in the
         * durable row; the failure's own words go in `error.userMessage` and
         * show beneath it. Replacing it with the failure text threw away what
         * "Continue" would resume from.
         */
        content: partial.content?.trim() ? partial.content : errMsg,
        done: true,
        error: {
          status: error.status,
          kind: error.kind,
          retryable: error.retryable,
          retryAfterMs: error.retryAfterMs,
          messageKey: error.messageKey,
          userMessage: errMsg,
          providerId: context.providerId,
          providerName: context.providerName,
          model: context.model,
          baseUrl: error.baseUrl,
          code: error.code,
          phase: error.phase,
          incidentId: error.incidentId,
          durationMs: error.durationMs,
          recoveryAction: error.recoveryAction
        }
      },
      options
    )
  }

  const handleSuccessTerminal = (
    terminal: Exclude<Terminal, { type: "error" }>,
    options: TerminalOptions
  ): void => {
    /**
     * An empty answer stays empty. Its explanation is drawn by the bubble from
     * the row's own flags, so it reads the same live and after a reload, and
     * never enters the conversation as words the model is shown to have said.
     */
    const message = terminal.message
    Promise.resolve(renderAssistant(message, options))
      .then(async () => {
        await onSuccessfulResponse?.(message)
      })
      .catch((error) => {
        logger.debug(
          "Successful response persistence finalization failed",
          "useChatStream",
          { error }
        )
      })
  }

  const callbacks: ChatStreamSessionCallbacks = {
    onAssistant: renderAssistant,
    onActivityChange: ({ loading, streaming }) => {
      setIsLoading(loading)
      setIsStreaming(streaming)
    },
    onToken,
    onWarning: (warning) => {
      if (!warning.titleKey) return
      toast({
        variant: warning.variant,
        title: t(warning.titleKey),
        description: warning.descriptionKey
          ? t(warning.descriptionKey, warning.descriptionValues)
          : undefined
      })
    },
    onInvalidEvent: (issueCount) => {
      logger.warn("Dropped invalid chat stream event", "StreamProtocol", {
        issues: issueCount
      })
    },
    onStartRejected: (requestId) => {
      if (requestId) {
        logger.warn(
          "Ignored stream start while another request is active",
          "useChatStream",
          { requestId }
        )
      } else {
        logger.warn("Ignored stream start without ownership", "useChatStream")
      }
    },
    onStopWithoutActiveStream: () => {
      logger.warn("Stop requested but port not created yet", "useChatStream")
    },
    onStopError: (error) => {
      logger.error("Failed to send stop message", "useChatStream", { error })
    },
    onDisconnectError: (error) => {
      logger.debug("Port disconnected unexpectedly", "useChatStream", {
        error
      })
    },
    onTerminal: (terminal, options) => {
      if (terminal.type === "error") {
        handleErrorTerminal(terminal, options)
        return
      }
      handleSuccessTerminal(terminal, options)
    }
  }

  /**
   * Make sure no other surface answers in this chat before anything is saved
   * for a new turn, that no answer is still being written there, and that
   * `shown` is still where the chat ends. Two surfaces
   * sending together would otherwise each branch off the same old message.
   */
  const claimChat = async (
    claim: import("@/application/turns/chat-stream-session").ChatStreamClaim,
    sessionId: string,
    shown: ChatMessage[]
  ): Promise<boolean> => {
    if (isTemporaryChatId(sessionId)) return true
    if (
      (await session.lockChat(claim, sessionId)) &&
      (await isAnswerSettled(sessionId, shown.at(-1))) &&
      (await isShownBranchCurrent(sessionId, shown.at(-1)?.id))
    )
      return true
    toast({
      title: t("chat.errors.chat_in_use_title"),
      description: t("chat.errors.chat_in_use_description")
    })
    return false
  }

  useLayoutEffect(() => {
    session.updateCallbacks(callbacks)
  })

  return {
    startStream: (
      options: ChatStreamStartOptions,
      claim?: import("@/application/turns/chat-stream-session").ChatStreamClaim
    ) => session.start(options, claim),
    followStream: (...args: Parameters<ChatStreamSession["follow"]>) =>
      session.follow(...args),
    unfollowStream: () => session.unfollow(),
    stopStream: () => session.stop(),
    claimStream: () => session.claimStream(),
    claimChat,
    releaseStreamClaim: (
      claim: import("@/application/turns/chat-stream-session").ChatStreamClaim
    ) => session.releaseStreamClaim(claim)
  }
}
