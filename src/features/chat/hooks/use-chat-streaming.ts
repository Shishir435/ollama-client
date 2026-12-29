import { useEffect, useRef } from "react"
import { useAutoEmbedMessages } from "@/features/chat/hooks/use-auto-embed-messages"
import { useChatStream } from "@/features/chat/hooks/use-chat-stream"
import { loadStreamStore } from "@/features/chat/stores/load-stream-store"
import { chatSessionStore } from "@/features/sessions/stores/chat-session-store"
import { logger } from "@/lib/logger"
import { completeOnboardingAfterFirstResponse } from "@/lib/onboarding/state"
import { countAnswerForRating } from "@/lib/rating-request"
import { touchMessageActivity } from "@/lib/repositories/chat-history"
import { isTemporaryChatId } from "@/lib/temporary-chat"
import type { ChatMessage } from "@/types"

/**
 * Cadence of the per-turn liveness beat. Must be comfortably below the
 * interrupted sweep's staleness window (20s) with margin for a missed beat, so
 * a live-but-quiet stream (slow/paused provider) is never finalized.
 */
const LIVENESS_BEAT_MS = 8000

interface ChatStreamingOptions {
  currentSessionId: string | null
  updateMessage: (
    messageId: number,
    updates: Partial<ChatMessage>,
    skipDb?: boolean
  ) => Promise<void>
  setIsLoading: (loading: boolean) => void
  setIsStreaming: (streaming: boolean) => void
}

/**
 * Streaming bridge: subscribes to `useChatStream`, updates UI state
 * immediately, and debounces DB writes to ~1s while a stream is in
 * flight. Flushes the final write synchronously on `done`.
 *
 * `currentStreamingMessageIdRef` is exposed so the parent hook can stamp
 * a freshly-created assistant message id on the active stream cycle.
 */
export const useChatStreaming = ({
  currentSessionId,
  updateMessage,
  setIsLoading,
  setIsStreaming
}: ChatStreamingOptions) => {
  const currentStreamingMessageIdRef = useRef<number | null>(null)
  const currentStreamingSessionIdRef = useRef<string | null>(null)
  const dbUpdateTimeoutRef = useRef<NodeJS.Timeout | null>(null)
  const livenessIntervalRef = useRef<NodeJS.Timeout | null>(null)
  const backgroundOwnsPersistenceRef = useRef(false)
  /** The answer on screen was asked for in another surface. */
  const followingRef = useRef(false)

  const { indexQueuedMessages } = useAutoEmbedMessages()

  const stopLivenessBeat = () => {
    if (livenessIntervalRef.current) {
      clearInterval(livenessIntervalRef.current)
      livenessIntervalRef.current = null
    }
  }

  // Keep the streaming row's `updatedAt` fresh on a timer, independent of token
  // arrival, so the interrupted sweep sees a live-but-quiet turn (slow first
  // token, long gaps) as active rather than orphaned. Stops when the turn ends,
  // is stopped, or the panel unmounts — a crash simply lets the beat lapse and
  // the row ages into "orphaned" as intended.
  const startLivenessBeat = (id: number) => {
    if (livenessIntervalRef.current) return
    livenessIntervalRef.current = setInterval(() => {
      touchMessageActivity(id).catch((error) => {
        logger.debug("Liveness beat failed", "useChatStreaming", { error })
      })
    }, LIVENESS_BEAT_MS)
  }

  // Stop legacy persistence work if the panel unmounts mid-stream. Durable
  // turns are background-owned and never schedule either timer here.
  useEffect(
    () => () => {
      if (dbUpdateTimeoutRef.current) {
        clearTimeout(dbUpdateTimeoutRef.current)
        dbUpdateTimeoutRef.current = null
      }
      if (livenessIntervalRef.current) {
        clearInterval(livenessIntervalRef.current)
        livenessIntervalRef.current = null
      }
    },
    []
  )

  const debouncedDbUpdate = (
    id: number,
    content: string,
    thinking?: string
  ) => {
    if (dbUpdateTimeoutRef.current) {
      clearTimeout(dbUpdateTimeoutRef.current)
    }
    dbUpdateTimeoutRef.current = setTimeout(() => {
      updateMessage(id, { content, thinking }, false) // false = write to DB
    }, 1000)
  }

  const chatStream = useChatStream({
    setMessages: async (newMessages) => {
      if (!currentStreamingMessageIdRef.current || newMessages.length === 0) {
        return
      }

      const streamedMsg =
        newMessages.find(
          (m) => m.id === currentStreamingMessageIdRef.current
        ) || newMessages[newMessages.length - 1]
      if (!streamedMsg) return

      // Fast path: update local state only, skipping the DB write.
      updateMessage(
        currentStreamingMessageIdRef.current,
        {
          content: streamedMsg.content,
          thinking: streamedMsg.thinking,
          images: streamedMsg.images,
          replayArtifact: streamedMsg.replayArtifact,
          metrics: streamedMsg.metrics,
          done: streamedMsg.done,
          error: streamedMsg.error
        },
        true
      )

      // START_TURN is persisted by DurableTurnRuntime. Writing the same row
      // from this UI debounce lets an older token snapshot land after the
      // background has persisted a newer or terminal snapshot. Keep Zustand
      // immediate, but leave SQLite exclusively to the durable owner.
      if (backgroundOwnsPersistenceRef.current) {
        if (dbUpdateTimeoutRef.current) {
          clearTimeout(dbUpdateTimeoutRef.current)
          dbUpdateTimeoutRef.current = null
        }
        stopLivenessBeat()
        if (streamedMsg.done) {
          if (currentSessionId) {
            indexQueuedMessages().catch((err) => {
              logger.error("Failed to index messages", "useChat", {
                error: err
              })
            })
          }
          backgroundOwnsPersistenceRef.current = false
        }
        return
      }

      if (!streamedMsg.done) {
        // Ensure the token-independent liveness beat is running for this turn.
        startLivenessBeat(currentStreamingMessageIdRef.current)
        debouncedDbUpdate(
          currentStreamingMessageIdRef.current,
          streamedMsg.content,
          streamedMsg.thinking
        )
        return
      }

      // Final chunk: stop the liveness beat, flush DB immediately, embed.
      stopLivenessBeat()
      if (dbUpdateTimeoutRef.current) {
        clearTimeout(dbUpdateTimeoutRef.current)
      }
      await updateMessage(
        currentStreamingMessageIdRef.current,
        {
          content: streamedMsg.content,
          thinking: streamedMsg.thinking,
          images: streamedMsg.images,
          replayArtifact: streamedMsg.replayArtifact,
          metrics: streamedMsg.metrics,
          done: true,
          error: streamedMsg.error
        },
        false
      )
      if (currentSessionId) {
        indexQueuedMessages().catch((err) => {
          logger.error("Failed to index messages", "useChat", { error: err })
        })
      }
    },
    setIsLoading,
    setIsStreaming,
    onSuccessfulResponse: async (message) => {
      if (!message.content.trim()) return
      const askedHere = !followingRef.current
      try {
        await completeOnboardingAfterFirstResponse(
          currentStreamingSessionIdRef.current
        )
      } catch (error) {
        logger.debug("Failed to complete onboarding", "useChatStreaming", {
          error
        })
      }
      /** Every surface showing the answer sees it end; the one that asked counts it. */
      if (!askedHere) return
      await countAnswerForRating(currentStreamingSessionIdRef.current).catch(
        (error: unknown) =>
          logger.debug("Failed to count the answer", "useChatStreaming", {
            error
          })
      )
    }
  })
  const {
    startStream: baseStartStream,
    followStream: baseFollowStream,
    unfollowStream,
    stopStream: baseStopStream,
    claimStream,
    claimChat,
    releaseStreamClaim
  } = chatStream

  /**
   * Ownership is decided before the session starts, not after: `start()`
   * renders the empty assistant shell synchronously, and a shell rendered
   * while the flag still said "legacy" scheduled a debounced `content: ""`
   * write. On an answer that finished inside that second, the write landed
   * after the background's final one and the bubble came back empty.
   */
  const startStream: typeof baseStartStream = (options, claim) => {
    /** Left while the turn was being prepared: nothing more is sent for it. */
    if (
      isTemporaryChatId(options.sessionId) &&
      options.sessionId !== chatSessionStore.getState().currentSessionId
    )
      return false
    const previousOwner = backgroundOwnsPersistenceRef.current
    const { answeringSessionId, setAnsweringSession } =
      loadStreamStore.getState()
    backgroundOwnsPersistenceRef.current = Boolean(options.durableTurn)
    setAnsweringSession(options.sessionId ?? null)
    const started = baseStartStream(options, claim)
    if (started) followingRef.current = false
    else {
      backgroundOwnsPersistenceRef.current = previousOwner
      setAnsweringSession(answeringSessionId)
    }
    return started
  }

  /** The background writes a followed turn; this surface only shows it. */
  const followStream: typeof baseFollowStream = (turnId, options) => {
    const messageId = options.generatedMessage.id
    if (typeof messageId !== "number") return false
    const { answeringSessionId, setAnsweringSession } =
      loadStreamStore.getState()
    setAnsweringSession(options.sessionId ?? null)
    if (!baseFollowStream(turnId, options)) {
      setAnsweringSession(answeringSessionId)
      return false
    }
    followingRef.current = true
    backgroundOwnsPersistenceRef.current = true
    currentStreamingMessageIdRef.current = messageId
    currentStreamingSessionIdRef.current = options.sessionId ?? null
    return true
  }

  const stopStream = () => {
    stopLivenessBeat()
    baseStopStream()
    backgroundOwnsPersistenceRef.current = false
  }

  return {
    startStream,
    followStream,
    unfollowStream,
    stopStream,
    claimStream,
    claimChat,
    releaseStreamClaim,
    currentStreamingMessageIdRef,
    currentStreamingSessionIdRef
  }
}
