import { ChevronDown } from "lucide-react"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { Virtuoso, type VirtuosoHandle } from "react-virtuoso"
import { TooltipActionButton } from "@/components/actions"
import {
  SCROLL_REGION_FOCUS_CLASS,
  scrollRegionProps
} from "@/components/layout/scroll-region"
import { useFollowAnswer } from "@/features/chat/hooks/use-follow-answer"
import type { PermissionResumeResult } from "@/features/chat/lib/resume-permission-turn"
import { useSetting } from "@/hooks/use-setting"
import { DEFAULT_EMBEDDING_CONFIG } from "@/lib/constants"
import { motionSafeScrollBehavior } from "@/lib/reduced-motion"
import { SETTINGS } from "@/lib/storage/settings"
import type { ActivityEvent, ChatMessage, SelectedModelRef } from "@/types"
import { ChatMessageBubble } from "./chat-message-bubble"
import { getActivityEventLabel } from "./reasoning-trace-events"

export interface ChatMessageListProps {
  messages: ChatMessage[]
  sessionId?: string
  pendingActivityEvents?: ActivityEvent[]
  isLoading: boolean
  isStreaming: boolean
  /** A new turn has to wait, for this chat's answer or another's. */
  isBusy: boolean
  highlightedMessage: ChatMessage | null
  onRegenerate: (message: ChatMessage, model?: SelectedModelRef) => void
  onUpdateMessage: (message: ChatMessage, content: string) => void
  onForkMessage: (message: ChatMessage, content: string) => void
  onDeleteMessage: (message: ChatMessage) => void
  onResolvePermission: (message: ChatMessage) => Promise<PermissionResumeResult>
  onNavigate?: (nodeId: number | string) => void
  /** Ask the model to continue after the latest answer failed part-way. */
  onContinue?: () => void
  hasMore: boolean
  onLoadMore: () => void
}

/**
 * Breathing room under the last message. It follows the composer's measured
 * height (`--composer-height`, set by the chat panel) rather than a fixed
 * figure, so a taller composer or a wrapped toolbar gets a proportionate gap.
 */
const ChatListFooter = () => (
  <div className="h-[calc(var(--composer-height,6rem)/4)]" />
)

const virtuosoComponents = {
  Footer: ChatListFooter
}

export const ChatMessageList = ({
  messages,
  sessionId,
  pendingActivityEvents,
  isLoading,
  isStreaming,
  isBusy,
  highlightedMessage,
  onRegenerate,
  hasMore,
  onLoadMore,
  onUpdateMessage,
  onForkMessage,
  onDeleteMessage,
  onResolvePermission,
  onNavigate,
  onContinue
}: ChatMessageListProps) => {
  const { t } = useTranslation()
  const [firstItemIndex, setFirstItemIndex] = useState(10000)
  /**
   * The same figure, current inside an effect of the commit that prepended:
   * a search hit's highlight can land with the page that holds it, and the
   * state value would still name the index from before the prepend.
   */
  const firstItemIndexRef = useRef(firstItemIndex)
  const virtuosoRef = useRef<VirtuosoHandle>(null)
  const [isAtBottom, setIsAtBottom] = useState(true)
  const [userDetachedFromBottom, setUserDetachedFromBottom] = useState(false)
  const [embeddingConfig] = useSetting(SETTINGS.EMBEDDING_CONFIG)
  const filteredMessages = useMemo(
    () =>
      messages.filter(
        (msg) =>
          msg.role !== "system" &&
          msg.metrics?.permissionNotice?.resolvedAt === undefined
      ),
    [messages]
  )
  /**
   * While context is being built (loading, before the stream shell exists),
   * append a transient assistant bubble so the "Thinking…" trace shows
   * immediately instead of after the pre-stream work finishes.
   */
  const displayMessages = useMemo(() => {
    const last = filteredMessages[filteredMessages.length - 1]
    if (isLoading && !isStreaming && last?.role === "user") {
      return [
        ...filteredMessages,
        {
          role: "assistant" as const,
          content: "",
          id: "__pending_assistant__",
          timestamp: last.timestamp,
          metrics:
            pendingActivityEvents && pendingActivityEvents.length > 0
              ? { activityEvents: pendingActivityEvents }
              : undefined
        }
      ]
    }
    return filteredMessages
  }, [filteredMessages, isLoading, isStreaming, pendingActivityEvents])
  const lastVirtualIndex = firstItemIndex + displayMessages.length - 1
  const internalMessagesRef = useRef(filteredMessages)
  const showRetrievedChunks =
    embeddingConfig?.showRetrievedChunks ??
    DEFAULT_EMBEDDING_CONFIG.showRetrievedChunks
  const feedbackEnabled =
    embeddingConfig?.feedbackEnabled ?? DEFAULT_EMBEDDING_CONFIG.feedbackEnabled

  useEffect(() => {
    const newMessages = filteredMessages
    const oldMessages = internalMessagesRef.current

    if (newMessages.length > oldMessages.length) {
      const diff = newMessages.length - oldMessages.length
      // specific check for prepend: if the old first message is now at index `diff`
      const isPrepend =
        oldMessages.length > 0 && newMessages[diff] === oldMessages[0]

      if (isPrepend) {
        firstItemIndexRef.current -= diff
        setFirstItemIndex(firstItemIndexRef.current)
      }
    }

    internalMessagesRef.current = newMessages
  }, [filteredMessages])

  const busy = isLoading || isStreaming
  /**
   * Virtuoso keeps the list hidden until it has scrolled to its first
   * position. In a new chat there is nowhere to scroll to, and a fast answer
   * grew the row before the scroll settled, so the whole answer stayed
   * invisible. Such a list starts at the top, and following takes over.
   */
  const [openAtEnd] = useState(
    () =>
      displayMessages.length > 2 ||
      !(busy || displayMessages.at(-1)?.role === "user")
  )
  const { isFollowing, onAtBottomChange, pause, resume, listProps } =
    useFollowAnswer({
      busy,
      questionId: filteredMessages.filter((msg) => msg.role === "user").at(-1)
        ?.id,
      detached: userDetachedFromBottom
    })

  /**
   * Bring a message opened from search into view. Virtuoso renders only the
   * rows near the viewport, so the highlight alone would sit off screen in a
   * long chat. Each opening sets a new highlight object, which scrolls once,
   * as soon as its message is in the list; later list changes must not pull
   * the view back. Its effect runs after the one in `useFollowAnswer`, so the
   * search result wins when both want to move the view.
   */
  const scrolledFor = useRef<ChatMessage | null>(null)
  useEffect(() => {
    const id = highlightedMessage?.id
    if (!highlightedMessage || id === undefined) return
    if (scrolledFor.current === highlightedMessage) return
    const index = displayMessages.findIndex((msg) => msg.id === id)
    if (index < 0) return
    scrolledFor.current = highlightedMessage
    pause()
    /** Virtuoso reads this as a position in `data`; `firstItemIndex` offsets only rendered indices. */
    virtuosoRef.current?.scrollToIndex({ index, align: "center" })
  }, [highlightedMessage, displayMessages, pause])

  /**
   * One polite status region for the whole list. Tokens are never read out;
   * only the start, a change of phase, and the way the reply ended are.
   */
  const lastAssistant = [...filteredMessages]
    .reverse()
    .find((msg) => msg.role === "assistant")
  const phaseEvents =
    lastAssistant?.metrics?.activityEvents ?? pendingActivityEvents ?? []
  const phaseEvent = phaseEvents[phaseEvents.length - 1]
  const phaseLabel = phaseEvent ? getActivityEventLabel(phaseEvent, t) : ""
  const outcomeKey = lastAssistant?.error
    ? "chat.live.failed"
    : lastAssistant?.metrics?.interrupted || lastAssistant?.metrics?.truncated
      ? "chat.live.stopped"
      : "chat.live.finished"
  const [announcement, setAnnouncement] = useState("")
  const wasBusy = useRef(false)
  const announcedPhase = useRef("")
  useEffect(() => {
    if (busy) {
      if (!wasBusy.current) {
        wasBusy.current = true
        announcedPhase.current = phaseLabel
        setAnnouncement(t("chat.live.generating"))
      } else if (phaseLabel && phaseLabel !== announcedPhase.current) {
        announcedPhase.current = phaseLabel
        setAnnouncement(phaseLabel)
      }
    } else if (wasBusy.current) {
      wasBusy.current = false
      announcedPhase.current = ""
      setAnnouncement(t(outcomeKey))
    }
  }, [busy, phaseLabel, outcomeKey, t])

  const handleAtBottomStateChange = useCallback(
    (bottom: boolean) => {
      onAtBottomChange(bottom)
      setIsAtBottom(bottom)
      if (bottom) setUserDetachedFromBottom(false)
      else if (!isFollowing()) setUserDetachedFromBottom(true)
    },
    [onAtBottomChange, isFollowing]
  )

  return (
    <div className="relative min-h-0 min-w-0 flex-1 px-2 py-2 @lg:px-4">
      <output aria-live="polite" className="sr-only">
        {announcement}
      </output>
      <Virtuoso
        ref={virtuosoRef}
        firstItemIndex={firstItemIndex}
        data={displayMessages}
        /**
         * Without a first guess Virtuoso renders rows until it has measured
         * enough to fill the screen, and with images each extra row is a
         * picture read. A typical bubble's height and a modest margin keep the
         * mounted set to what is on or just past the screen.
         */
        defaultItemHeight={96}
        increaseViewportBy={{ top: 240, bottom: 240 }}
        {...(openAtEnd ? { initialTopMostItemIndex: lastVirtualIndex } : {})}
        startReached={() => {
          if (hasMore) {
            onLoadMore()
          }
        }}
        alignToBottom={false}
        {...scrollRegionProps(t("chat.message.list_label"))}
        {...listProps}
        className={`scrollbar-none ${SCROLL_REGION_FOCUS_CLASS}`}
        /**
         * Treat "within ~a few lines of the end" as at-bottom so the
         * scroll-to-bottom button doesn't show when a small gap remains.
         */
        atBottomThreshold={120}
        atBottomStateChange={handleAtBottomStateChange}
        computeItemKey={(index, msg) =>
          msg.id !== undefined
            ? String(msg.id)
            : `${msg.role}:${String(msg.timestamp ?? index)}`
        }
        components={virtuosoComponents}
        itemContent={(index, msg) => {
          // Convert virtuoso absolute index into local array index.
          const relativeIndex = index - firstItemIndex
          const isLastAssistantMessage =
            msg.role === "assistant" &&
            relativeIndex === displayMessages.length - 1

          let paddingTop = "pt-2"
          if (relativeIndex === 0) paddingTop = "pt-3"
          else if (
            relativeIndex > 0 &&
            displayMessages[relativeIndex - 1]?.role !== msg.role
          )
            paddingTop = "pt-4 @lg:pt-6"

          // Check for highlight
          const isHighlighted =
            highlightedMessage?.id !== undefined &&
            highlightedMessage.id === msg.id

          return (
            <div
              data-message-spacing=""
              className={`mx-auto max-w-chat ${paddingTop}`}>
              <div
                className={
                  isHighlighted ? "rounded-panel bg-app-primary-soft/70" : ""
                }>
                <ChatMessageBubble
                  msg={msg}
                  sessionId={sessionId}
                  announceError={isLastAssistantMessage}
                  hasEarlierTurns={relativeIndex > 1 || Boolean(hasMore)}
                  isBusy={isBusy}
                  isLoading={isLoading && isLastAssistantMessage}
                  isStreaming={isStreaming && isLastAssistantMessage}
                  showRetrievedChunks={showRetrievedChunks}
                  feedbackEnabled={feedbackEnabled}
                  onRegenerate={
                    msg.role === "assistant"
                      ? (model) => {
                          if (isLoading || isStreaming) return
                          onRegenerate(msg, model)
                        }
                      : undefined
                  }
                  onUpdate={(content) => onUpdateMessage(msg, content)}
                  onFork={(content) => onForkMessage(msg, content)}
                  onDelete={() => onDeleteMessage(msg)}
                  onResolvePermission={
                    msg.metrics?.permissionNotice
                      ? () => onResolvePermission(msg)
                      : undefined
                  }
                  onNavigate={onNavigate}
                  onContinue={
                    isLastAssistantMessage && !isLoading && !isStreaming
                      ? onContinue
                      : undefined
                  }
                />
              </div>
            </div>
          )
        }}
      />
      {userDetachedFromBottom && !isAtBottom && filteredMessages.length > 0 && (
        <div className="pointer-events-none absolute bottom-4 right-4">
          <TooltipActionButton
            type="button"
            size="icon"
            variant="secondary"
            label={t("chat.scroll_to_bottom")}
            className="pointer-events-auto size-8 rounded-full border border-border-strong shadow-md"
            icon={<ChevronDown className="icon-sm" />}
            onClick={() => {
              setUserDetachedFromBottom(false)
              setIsAtBottom(true)
              if (busy) {
                resume()
                return
              }
              virtuosoRef.current?.scrollToIndex({
                index: lastVirtualIndex,
                align: "end",
                behavior: motionSafeScrollBehavior()
              })
            }}
          />
        </div>
      )}
    </div>
  )
}
