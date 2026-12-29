import { Scissors } from "lucide-react"
import { useMemo } from "react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { useChatContextSwitch } from "@/features/chat/hooks/use-chat-context-switch"
import {
  openPageLimitSettings,
  pageCharLimit
} from "@/features/chat/lib/page-limit"
import { useSetting } from "@/hooks/use-setting"
import { pageSummaryStyle } from "@/lib/page-summary/summary-request"
import { SETTINGS } from "@/lib/storage/settings"
import { withJoinedCaptions } from "@/lib/transcripts/caption-blocks"

/**
 * Warns, before a message is sent, that its page will be cut. That is only so
 * with file search off: otherwise a question gets the passages that match it,
 * and a summary reads all of the page either way.
 */
export const PageCutNotice = ({
  pages,
  draft
}: {
  pages: string[]
  draft: string
}) => {
  const { t } = useTranslation()
  const [searches] = useChatContextSwitch("knowledge")
  const [maxTabChars] = useSetting(SETTINGS.MAX_TAB_CONTEXT_CHARS)
  const [maxRagChars] = useSetting(SETTINGS.MAX_RAG_CONTEXT_CHARS)
  const length = useMemo(
    () =>
      searches
        ? 0
        : pages.reduce((sum, page) => sum + withJoinedCaptions(page).length, 0),
    [pages, searches]
  )
  const percent = Math.floor(
    (100 * pageCharLimit(maxTabChars, maxRagChars)) / length
  )
  if (!length || percent >= 100 || pageSummaryStyle(draft, true)) return null
  return (
    <output className="flex flex-wrap items-center gap-x-2 pt-2 pr-14 pl-3 text-xs text-status-warning-text">
      <Scissors aria-hidden="true" className="icon-xs shrink-0" />
      <span>
        {t("chat.context.will_trim", { percent: Math.max(1, percent) })}
      </span>
      <Button
        type="button"
        variant="link"
        className="h-auto p-0 text-xs"
        onClick={() => void openPageLimitSettings()}>
        {t("chat.context.trimmed_action")}
      </Button>
    </output>
  )
}
