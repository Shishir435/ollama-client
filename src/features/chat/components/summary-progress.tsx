import { Loader2 } from "lucide-react"
import { useTranslation } from "react-i18next"
import type { SummaryProgress as Progress } from "@/types"

/**
 * How far a long page has been read while it is summed up part by part, and,
 * once a summary was stopped, how far it got.
 */
export const SummaryProgress = ({
  progress: { done, parts },
  busy,
  failed
}: {
  progress: Progress
  busy: boolean
  failed: boolean
}) => {
  const { t } = useTranslation()
  if (!busy && (failed || done >= parts)) return null
  return (
    <output className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
      {busy && (
        <Loader2
          aria-hidden="true"
          className="icon-xs shrink-0 motion-safe:animate-spin"
        />
      )}
      {busy
        ? done < parts
          ? t("chat.page_summary.reading", { part: done + 1, parts })
          : t("chat.page_summary.finishing")
        : t("chat.page_summary.stopped", { done, parts })}
    </output>
  )
}
