import { lazy, Suspense, useMemo } from "react"
import { useTranslation } from "react-i18next"
import { LazyMarkdownRenderer as MarkdownRenderer } from "@/components/lazy-markdown-renderer"
import { useDelayedFlag } from "@/features/chat/hooks/use-delayed-flag"
import {
  type AnswerVideo,
  splitAnswerTimes
} from "@/features/chat/lib/answer-times"
import {
  isAwaitingFirstToken,
  MODEL_LOAD_HINT_DELAY_MS
} from "@/features/chat/lib/model-load-wait"
import { useSetting } from "@/hooks/use-setting"
import { cn } from "@/lib/class-names"
import { DEFAULT_PROVIDER_ID } from "@/lib/constants"
import { SETTINGS } from "@/lib/storage/settings"
import type { ChatMessage } from "@/types"
import { ChatMessageLoadingIndicator } from "./chat-message-loading-indicator"
import type { AnswerCitations } from "./citation-chip"
import { FileAttachmentDisplay } from "./file-attachment-display"
import { MessageImageDisplay } from "./message-image-display"
import { ReasoningTrace, shouldShowReasoningTrace } from "./reasoning-trace"
import { VideoTime } from "./video-time-button"

const SummaryProgress = lazy(() => import("./summary-progress"))

export const ChatMessageContent = ({
  msg,
  isUser,
  citations,
  video,
  isLoading = false,
  isStreaming = false
}: {
  msg: ChatMessage
  isUser: boolean
  citations?: AnswerCitations
  /** The video this answer's times belong to. */
  video?: AnswerVideo
  isLoading?: boolean
  isStreaming?: boolean
}) => {
  const { t } = useTranslation()
  const [selectedRef] = useSetting(SETTINGS.SELECTED_MODEL_REF)
  /**
   * Only Ollama reads a model into memory on demand, so only its silence is
   * explained this way; another server's slow first token is its own business.
   */
  const loadingModel = useDelayedFlag(
    !isUser &&
      (isLoading || isStreaming) &&
      selectedRef?.providerId === DEFAULT_PROVIDER_ID &&
      isAwaitingFirstToken(msg),
    MODEL_LOAD_HINT_DELAY_MS
  )
  const loadingLabel = loadingModel
    ? t("chat.reasoning.loading_model")
    : isStreaming
      ? t("chat.reasoning.loading_typing")
      : t("chat.reasoning.loading_queued")
  const renderText = useMemo(
    () =>
      video
        ? (text: string, key: string) =>
            splitAnswerTimes(text).map((part) =>
              part.seconds === undefined ? (
                part.text
              ) : (
                <VideoTime
                  key={`${key}.${part.at}`}
                  video={video}
                  seconds={part.seconds}
                  text={part.text}
                />
              )
            )
        : undefined,
    [video]
  )
  const progress = isUser ? undefined : msg.metrics?.summaryProgress
  const showReasoningTrace =
    !isUser && shouldShowReasoningTrace(msg, isLoading, isStreaming)

  return (
    <div
      data-message-body={isUser ? "user" : "assistant"}
      className={cn(
        "min-w-0 text-[0.9375rem] leading-relaxed",
        isUser
          ? "ml-auto w-fit max-w-[92%] rounded-message bg-surface-message px-3 py-2 text-foreground @lg:max-w-[min(var(--container-chat),80%)] @lg:px-4"
          : "w-full max-w-chat px-1 py-1 text-foreground @lg:px-2"
      )}>
      {/* User vision inputs and provider-generated assistant images. */}
      {msg.images && msg.images.length > 0 && (
        <MessageImageDisplay images={msg.images} generated={!isUser} />
      )}
      {/* File Attachments */}
      {msg.attachments && msg.attachments.length > 0 && (
        <FileAttachmentDisplay attachments={msg.attachments} />
      )}
      {showReasoningTrace && (
        <ReasoningTrace
          message={msg}
          isLoading={isLoading}
          isStreaming={isStreaming}
          loadingModel={loadingModel}
        />
      )}
      <div className="min-w-0">
        <MarkdownRenderer
          content={msg.content}
          citations={citations}
          renderText={renderText}
          streaming={isStreaming}
        />
        {isLoading && !isUser && !showReasoningTrace && (
          <ChatMessageLoadingIndicator
            label={loadingLabel}
            showDots={isStreaming}
          />
        )}
      </div>
      {progress && (
        <Suspense>
          <SummaryProgress
            progress={progress}
            busy={isLoading || isStreaming}
            failed={Boolean(msg.error)}
          />
        </Suspense>
      )}
      {!isUser && msg.metrics?.interrupted && !isLoading && !isStreaming && (
        <p className="mt-1 text-xs text-muted-foreground italic">
          {t("chat.errors.interrupted")}
        </p>
      )}
    </div>
  )
}
