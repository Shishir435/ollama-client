import { useTranslation } from "react-i18next"
import type { AnswerSources } from "@/features/chat/lib/answer-sources"
import { SourceMark } from "./source-mark"

const SHOWN_MARKS = 3

export const SourcesButton = ({
  sources: { sources, unused },
  onClick
}: {
  sources: AnswerSources
  onClick: () => void
}) => {
  const { t } = useTranslation()
  const shown = sources.length > 0 ? sources : unused
  if (shown.length === 0) return null
  return (
    <button
      type="button"
      aria-label={t("chat.sources.unified_aria", { count: shown.length })}
      onClick={onClick}
      className="flex h-6 shrink-0 items-center gap-1.5 rounded-full px-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground">
      <span className="flex items-center">
        {shown.slice(0, SHOWN_MARKS).map((source) => (
          <SourceMark
            key={source.id}
            source={source}
            className="not-first:-ml-1 box-content border-[1.5px] border-surface-chat"
          />
        ))}
      </span>
      {t("chat.sources.title")}
    </button>
  )
}
