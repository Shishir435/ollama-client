import { LazyMarkdownRenderer as MarkdownRenderer } from "@/components/lazy-markdown-renderer"
import { openOptionsInTab, runtime } from "@/lib/browser-api"
import { cn } from "@/lib/class-names"
import { getToolDisplayMeta } from "@/lib/tools/tool-display"
import type { ActivityEvent, ActivityText, ToolRun } from "@/types"

export type TraceStatus = "running" | "done" | "error"

export const statusClass = (status: TraceStatus) =>
  ({
    running: "text-app-primary",
    done: "text-foreground-tertiary",
    error: "text-status-danger-text"
  })[status]

export const getToolRunStatus = (run: ToolRun): TraceStatus =>
  run.status === "running"
    ? "running"
    : run.status === "error"
      ? "error"
      : "done"

export const getActivityEventStatus = (event: ActivityEvent): TraceStatus =>
  event.status === "running"
    ? "running"
    : event.status === "error"
      ? "error"
      : "done"

export const getToolRunLabel = (
  run: ToolRun,
  t: (key: string) => string
): string => {
  const meta = getToolDisplayMeta(run.toolId)
  const key = run.displayNameKey ?? meta.displayNameKey
  return key ? t(key) : run.label
}

/**
 * Activity labels persist a `labelKey`, so an old turn renders in the reader's
 * current language. `label` is the fallback for events written before the key
 * existed.
 */
export const getActivityEventLabel = (
  event: ActivityEvent,
  t: (key: string) => string
): string => (event.labelKey ? t(event.labelKey) : event.label)

export const getActivityResultCountLabel = (
  count: number,
  t: (key: string, options?: { count?: number }) => string
): string => t("chat.reasoning.trace.results", { count })

export const getActivityText = (
  value: string | ActivityText,
  t: (key: string) => string
): string =>
  typeof value === "string"
    ? value
    : value.textKey
      ? t(value.textKey)
      : value.text

const getActivityResultPreview = (
  event: ActivityEvent,
  t: (key: string, options?: { count?: number }) => string
): string | undefined => {
  if (event.outputPreview) return getActivityText(event.outputPreview, t)
  if (event.resultCount !== undefined) {
    return getActivityResultCountLabel(event.resultCount, t)
  }
  return undefined
}

const TOOL_RESULT_LIMIT_SETTINGS_PATH =
  "options.html?tab=knowledge&focus=max-tool-result-chars"

const openToolResultLimitSettings = () => {
  void openOptionsInTab(runtime.getURL(TOOL_RESULT_LIMIT_SETTINGS_PATH))
}

/** One inspectable app event. User-facing work only, never raw reasoning. */
export const ActivityStepRow = ({
  event,
  t
}: {
  event: ActivityEvent
  t: (key: string, options?: { count?: number }) => string
}) => {
  const status = getActivityEventStatus(event)
  const resultPreview = getActivityResultPreview(event, t)
  return (
    <li className="rounded-control border border-border-subtle bg-surface-sunken px-2.5 py-2">
      <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
        <span
          className={cn(
            "shrink-0 whitespace-nowrap font-medium",
            statusClass(status)
          )}>
          {getActivityEventLabel(event, t)}
        </span>
        {event.resultCount !== undefined && (
          <span className="text-micro text-foreground-tertiary">
            · {getActivityResultCountLabel(event.resultCount, t)}
          </span>
        )}
      </div>
      {event.inputPreview && (
        <div className="mt-0.5 wrap-break-word font-mono text-2xs text-foreground-tertiary">
          {event.inputPreview}
        </div>
      )}
      {event.error ? (
        <div className="mt-0.5 text-2xs text-status-danger-text">
          {event.error}
        </div>
      ) : (
        resultPreview && (
          <div className="mt-0.5 wrap-break-word text-2xs text-foreground-tertiary">
            {resultPreview}
          </div>
        )
      )}
      {event.sourceTitles && event.sourceTitles.length > 0 && (
        <div className="mt-0.5 text-2xs text-foreground-tertiary">
          {event.sourceTitles
            .map((title) => getActivityText(title, t))
            .join(", ")}
        </div>
      )}
    </li>
  )
}

/** One inspectable tool event with normalized input/output rendering. */
export const ToolStepRow = ({
  run,
  t
}: {
  run: ToolRun
  t: (key: string) => string
}) => {
  const status = getToolRunStatus(run)
  const argEntries = run.args ? Object.entries(run.args) : []
  return (
    <li className="rounded-control border border-border-subtle bg-surface-sunken px-2.5 py-2">
      <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
        <span
          className={cn(
            "shrink-0 whitespace-nowrap font-medium",
            statusClass(status)
          )}>
          {getToolRunLabel(run, t)}
          {status === "running" ? "…" : ""}
        </span>
        {run.truncated && (
          <span className="min-w-0 text-micro text-foreground-tertiary">
            · {t("chat.reasoning.trace.trimmed")}{" "}
            <button
              type="button"
              onClick={openToolResultLimitSettings}
              className="rounded-sm text-app-primary underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring">
              {t("chat.reasoning.trace.change_limit")}
            </button>
          </span>
        )}
      </div>
      {argEntries.length > 0 && (
        <div className="mt-0.5 wrap-break-word font-mono text-2xs text-foreground-tertiary">
          {argEntries
            .map(([key, value]) => `${key}: ${JSON.stringify(value)}`)
            .join(", ")}
        </div>
      )}
      {run.error ? (
        <div className="mt-0.5 text-2xs text-status-danger-text">
          {run.error}
        </div>
      ) : run.sources?.length ? (
        <div className="mt-0.5 text-2xs text-foreground-tertiary">
          {[...new Set(run.sources.map((source) => source.title))].join(", ")}
        </div>
      ) : (
        run.resultPreview && (
          <div className="mt-0.5 wrap-break-word text-2xs text-foreground-tertiary">
            {run.resultPreview}
            {run.resultPreview.length >= 240 ? "…" : ""}
          </div>
        )
      )}
    </li>
  )
}

export const ThinkingEvent = ({ content }: { content: string }) => (
  <div className="mt-1 text-2xs text-foreground-tertiary">
    <MarkdownRenderer content={content} />
  </div>
)
