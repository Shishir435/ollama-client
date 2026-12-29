import { Loader2 } from "lucide-react"
import { useTranslation } from "react-i18next"
import { Progress } from "@/components/ui/progress"
import type { SummaryProgress as Progressed } from "@/types"

/**
 * How far a long page has been read while it is summed up part by part, and,
 * once a summary was stopped, how far it got. Loaded on demand: the panel's
 * first load has no room for it.
 */
export default function SummaryProgress({
  progress: { done, parts, range, missed = [] },
  busy,
  failed
}: {
  progress: Progressed
  busy: boolean
  failed: boolean
}) {
  const { t } = useTranslation()
  if (!busy && (failed || (done >= parts && !missed.length))) return null
  const status = busy
    ? done < parts
      ? t("chat.page_summary.reading", { part: done + 1, parts })
      : t("chat.page_summary.finishing")
    : done < parts
      ? t("chat.page_summary.stopped", { done, parts })
      : t("chat.page_summary.missed", { list: missed.join(", "), parts })
  return (
    <div className="mt-2 max-w-sm text-xs text-muted-foreground">
      <div className="flex items-center gap-1.5">
        {busy && (
          <Loader2
            aria-hidden="true"
            className="icon-xs shrink-0 motion-safe:animate-spin"
          />
        )}
        <output>{status}</output>
        {busy && range && (
          <span className="ml-auto shrink-0 tabular-nums">{range}</span>
        )}
      </div>
      {busy && (
        <Progress
          value={done}
          max={parts}
          aria-label={status}
          className="mt-1"
        />
      )}
    </div>
  )
}
