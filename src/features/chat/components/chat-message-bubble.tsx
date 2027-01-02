import { Play, RefreshCcw, TriangleAlert } from "lucide-react"
import { lazy, memo, Suspense, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { useMessageExport } from "@/features/chat/hooks/use-message-export"
import { useRecoveryCooldown } from "@/features/chat/hooks/use-recovery-cooldown"
import { answerSources } from "@/features/chat/lib/answer-sources"
import { answerVideo } from "@/features/chat/lib/answer-times"
import { isLocalRequestBudgetFailure } from "@/features/chat/lib/error-recovery-actions"
import { hasPartialOutput } from "@/features/chat/lib/partial-output"
import type { PermissionResumeResult } from "@/features/chat/lib/resume-permission-turn"
import { hasConsequentialToolEffects } from "@/features/chat/lib/retry-safety"
import type { ChatMessage, SelectedModelRef } from "@/types"
import { ChatErrorReportAction } from "./chat-error-report-action"
import { ChatMessageContainer } from "./chat-message-container"
import { ChatMessageContent } from "./chat-message-content"
import { ChatMessageEditor } from "./chat-message-editor"
import { ChatMessageFooter } from "./chat-message-footer"
import type { SourceTarget } from "./citation-chip"
import {
  ContextTrimmedNotice,
  wasPageContextTrimmed
} from "./context-trimmed-notice"
import { OptionalPermissionNoticeCard } from "./optional-permission-notice-card"
import { SourcesButton } from "./sources-button"

const SourcesSheet = lazy(async () => ({
  default: (await import("./sources-sheet")).SourcesSheet
}))

const hasAssistantError = (message: ChatMessage) => Boolean(message.error)

type EmptyReplyKind = "thinking-only" | "no-text"

/**
 * Why a finished assistant turn has nothing to read, or null when it does.
 *
 * The stream's own flags say so when it saw the empty finish. A row without
 * them still counts when the provider reported a completed generation
 * (`eval_count`), which is what a blank answer persisted before those flags,
 * or overwritten after them, looks like. A turn the user stopped has neither
 * and is left alone: nothing went wrong with it.
 */
const emptyReplyKind = (
  message: ChatMessage,
  busy: boolean
): EmptyReplyKind | null => {
  const metrics = message.metrics
  if (message.role !== "assistant" || busy || !message.done) return null
  if (message.error || message.agentRunId || message.content.trim()) {
    return null
  }
  if (metrics?.interrupted || metrics?.permissionNotice) return null
  if ((message.images?.length ?? 0) > 0) return null
  const finished =
    metrics?.thinkingOnlyResponse ||
    metrics?.emptyResponse ||
    typeof metrics?.eval_count === "number"
  if (!finished) return null
  return metrics?.thinkingOnlyResponse || message.thinking?.trim()
    ? "thinking-only"
    : "no-text"
}

const EmptyReplyNotice = ({
  kind,
  onRetry
}: {
  kind: EmptyReplyKind
  onRetry?: () => void
}) => {
  const { t } = useTranslation()
  return (
    <div className="flex flex-wrap items-center gap-2 px-2 pt-0.5 pb-1 text-xs text-muted-foreground">
      <span>
        {kind === "thinking-only"
          ? t("chat.empty_reply.thinking_only")
          : t("chat.empty_reply.no_text")}
      </span>
      {onRetry && (
        <Button variant="outline" size="sm" onClick={onRetry}>
          <RefreshCcw className="icon-xs" />
          {t("common.actions.retry")}
        </Button>
      )}
    </div>
  )
}

/** The model ran into a length limit: the text stops, and nothing failed. */
const wasCutOff = (message: ChatMessage): boolean =>
  message.role === "assistant" &&
  message.metrics?.truncated === true &&
  message.content.trim() !== ""

const CutOffNotice = ({ onContinue }: { onContinue?: () => void }) => {
  const { t } = useTranslation()
  return (
    <div className="flex flex-wrap items-center gap-2 px-2 pt-0.5 pb-1 text-xs text-muted-foreground">
      <span>{t("chat.cut_off")}</span>
      {onContinue && (
        <Button variant="outline" size="sm" onClick={onContinue}>
          <Play className="icon-xs" />
          {t("chat.errors.continue")}
        </Button>
      )}
    </div>
  )
}

export const ChatMessageBubble = memo(
  ({
    msg,
    sessionId,
    onRegenerate,
    isBusy,
    isLoading,
    isStreaming,
    showRetrievedChunks,
    feedbackEnabled = true,
    onUpdate,
    onFork,
    onDelete,
    onNavigate,
    onResolvePermission,
    onContinue,
    hasEarlierTurns = true,
    announceError = false
  }: {
    msg: ChatMessage
    sessionId?: string
    onRegenerate?: (model?: SelectedModelRef) => void
    isBusy?: boolean
    isLoading?: boolean
    isStreaming?: boolean
    showRetrievedChunks?: boolean
    feedbackEnabled?: boolean
    onUpdate?: (content: string) => void
    onFork?: (content: string) => void
    onDelete?: () => void
    onNavigate?: (nodeId: number | string) => void
    onResolvePermission?: () => Promise<PermissionResumeResult>
    /**
     * Ask the model to carry on with an answer that failed part-way or ran
     * into a length limit. Only the latest turn is given one.
     */
    onContinue?: () => void
    /** Whether the chat holds an earlier turn that compacting could shorten. */
    hasEarlierTurns?: boolean
    /**
     * Whether a failure here is announced as an alert. Only the latest message
     * should be: every historical failure carrying `role="alert"` makes a
     * screen reader re-announce old errors whenever the list re-renders them.
     */
    announceError?: boolean
  }) => {
    const { t } = useTranslation()
    const [editing, setEditing] = useState(false)
    const [sourcesOpen, setSourcesOpen] = useState(false)
    /** Stays once opened, so that closing it can be seen. */
    const [sourcesUsed, setSourcesUsed] = useState(false)
    if (sourcesOpen && !sourcesUsed) setSourcesUsed(true)
    const [sourceTarget, setSourceTarget] = useState<SourceTarget>()
    const isUser = msg.role === "user"
    const metrics = isUser ? undefined : msg.metrics
    const sources = useMemo(
      () => answerSources(metrics, msg.content, showRetrievedChunks),
      [metrics, msg.content, showRetrievedChunks]
    )
    const summarized = metrics?.summaryProgress !== undefined
    const citations = useMemo(
      () => ({
        sources: sources.sources,
        onePage: summarized && sources.sources.length === 1,
        onOpen: (target?: SourceTarget) => {
          setSourceTarget(target)
          setSourcesOpen(true)
        }
      }),
      [sources, summarized]
    )
    /** By value: a new object on every token would redraw the whole answer. */
    const { tabId, title } = answerVideo(metrics) ?? {}
    const video = useMemo(
      () =>
        tabId === undefined || title === undefined
          ? undefined
          : { tabId, title },
      [tabId, title]
    )
    const agentRow = !isUser && Boolean(msg.agentRunId)
    const permissionNotice = msg.metrics?.permissionNotice
    const showErrorTreatment =
      !isLoading && !isStreaming && hasAssistantError(msg)
    const cooldown = useRecoveryCooldown(
      msg.error?.recoveryAction === "wait-retry"
        ? msg.error.retryAfterMs
        : undefined,
      msg.timestamp
    )
    // Retrying an old run or a partial tool call could repeat an external action.
    const unfinished =
      hasAssistantError(msg) || Boolean(msg.metrics?.interrupted)
    const repeatsEffects = unfinished && hasConsequentialToolEffects(msg)
    const onRegenerateTurn =
      agentRow || repeatsEffects ? undefined : onRegenerate
    const partialOutput = hasPartialOutput(msg)
    const localBudgetExplanation = isLocalRequestBudgetFailure(msg.error)
      ? t("chat.errors.request_context_limit")
      : undefined
    const failureExplanation = localBudgetExplanation ?? msg.error?.userMessage
    const emptyReply = emptyReplyKind(msg, Boolean(isLoading || isStreaming))
    /**
     * An empty answer carries its own Retry beside the explanation, so the
     * footer does not repeat it.
     */
    const canRetry =
      !isUser &&
      (Boolean(msg.error?.retryable) || Boolean(msg.metrics?.interrupted)) &&
      Boolean(onRegenerateTurn) &&
      !isLoading &&
      !isStreaming

    /**
     * Send is an edit-and-resend: a new version of the turn and a new answer.
     * It needs the turn to be free, so while another reply is running the
     * editor offers the in-place save alone.
     */
    const canResend = isUser && !isBusy && Boolean(onFork)
    const saveInPlace = (newContent: string) => {
      onUpdate?.(newContent)
      setEditing(false)
    }
    const handleSave = (newContent: string) => {
      if (canResend) onFork?.(newContent)
      else onUpdate?.(newContent)
      setEditing(false)
    }

    const { exportMessageAsJson, exportMessageAsPdf } = useMessageExport()

    const handleExport = (format: "json" | "pdf") => {
      switch (format) {
        case "json":
          exportMessageAsJson(msg)
          break
        case "pdf":
          exportMessageAsPdf(msg)
          break
      }
    }

    if (permissionNotice && onResolvePermission) {
      return (
        <ChatMessageContainer isUser={false}>
          <OptionalPermissionNoticeCard
            notice={permissionNotice}
            onEnable={onResolvePermission}
          />
        </ChatMessageContainer>
      )
    }

    return (
      <ChatMessageContainer isUser={isUser}>
        {editing ? (
          <ChatMessageEditor
            initialContent={msg.content}
            onSave={handleSave}
            onCancel={() => setEditing(false)}
            submitLabel={canResend ? t("chat.editor.send") : t("common.save")}
            onSecondary={canResend ? saveInPlace : undefined}
            secondaryLabel={t("chat.editor.save_without_resending")}
          />
        ) : (
          <>
            {showErrorTreatment ? (
              /**
               * A failed turn is styled as a failure, not as model output: same
               * copy in the same neutral bubble reads as something the model
               * said. The rail + icon separate the two at a glance.
               */
              <div
                role={announceError ? "alert" : undefined}
                className="mt-0.5 w-full border-l-2 border-destructive/50 pl-2">
                <div className="flex items-center gap-1.5 px-2 pb-0.5 text-micro font-medium text-destructive">
                  <TriangleAlert className="icon-xs shrink-0" />
                  <span>{t("chat.errors.response_failed_title")}</span>
                </div>
                <ChatMessageContent
                  msg={
                    localBudgetExplanation && !partialOutput
                      ? { ...msg, content: localBudgetExplanation }
                      : msg
                  }
                  isUser={isUser}
                  citations={citations}
                  video={video}
                  isLoading={isLoading}
                  isStreaming={isStreaming}
                />
                {partialOutput && failureExplanation && (
                  <p className="px-2 pt-1 text-xs text-destructive">
                    {failureExplanation}
                  </p>
                )}
                <ChatErrorReportAction
                  msg={msg}
                  showSupportTools={announceError}
                  canCompact={hasEarlierTurns}
                  sessionId={sessionId}
                  onRetry={
                    onRegenerateTurn ? () => onRegenerateTurn() : undefined
                  }
                  onContinue={
                    /**
                     * Continuing asks the model to carry on, and it may call
                     * the tool that already acted again, so the same rule as
                     * Retry withholds it.
                     */
                    partialOutput && !agentRow && !repeatsEffects
                      ? onContinue
                      : undefined
                  }
                />
              </div>
            ) : (
              <>
                <ChatMessageContent
                  msg={msg}
                  isUser={isUser}
                  citations={citations}
                  video={video}
                  isLoading={isLoading}
                  isStreaming={isStreaming}
                />
                {wasPageContextTrimmed(msg) && !isLoading && !isStreaming && (
                  <ContextTrimmedNotice />
                )}
                {wasCutOff(msg) && !isLoading && !isStreaming && (
                  <CutOffNotice onContinue={onContinue} />
                )}
                {emptyReply && (
                  <EmptyReplyNotice
                    kind={emptyReply}
                    onRetry={
                      onRegenerateTurn && cooldown === 0
                        ? () => onRegenerateTurn()
                        : undefined
                    }
                  />
                )}
              </>
            )}
            {sourcesUsed && (
              <Suspense fallback={null}>
                <SourcesSheet
                  sources={sources}
                  open={sourcesOpen}
                  onOpenChange={setSourcesOpen}
                  target={sourceTarget}
                  feedbackQuery={
                    feedbackEnabled ? (metrics?.ragQuery ?? "") : undefined
                  }
                />
              </Suspense>
            )}
            <ChatMessageFooter
              isUser={isUser}
              msg={msg}
              isLoading={isLoading}
              sources={
                isLoading || isStreaming ? undefined : (
                  <SourcesButton
                    sources={sources}
                    onClick={() => citations.onOpen()}
                  />
                )
              }
              /**
               * The error chips above carry their own Retry, so the footer
               * does not offer a second one beside them.
               */
              onRegenerate={
                cooldown > 0 || showErrorTreatment
                  ? undefined
                  : onRegenerateTurn
              }
              canRetry={canRetry && cooldown === 0}
              onEdit={isUser && onUpdate ? () => setEditing(true) : undefined}
              onDelete={onDelete}
              onExport={handleExport}
              onNavigate={onNavigate}
            />
          </>
        )}
      </ChatMessageContainer>
    )
  },
  (prev, next) => {
    return (
      prev.msg === next.msg &&
      prev.sessionId === next.sessionId &&
      prev.isBusy === next.isBusy &&
      prev.isLoading === next.isLoading &&
      prev.isStreaming === next.isStreaming &&
      prev.showRetrievedChunks === next.showRetrievedChunks &&
      prev.feedbackEnabled === next.feedbackEnabled &&
      prev.hasEarlierTurns === next.hasEarlierTurns &&
      prev.announceError === next.announceError &&
      prev.onResolvePermission === next.onResolvePermission &&
      prev.onContinue === next.onContinue
    )
  }
)
