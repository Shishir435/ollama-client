import { Loader2, TriangleAlert, X } from "lucide-react"
import { useTranslation } from "react-i18next"
import { TooltipActionButton } from "@/components/actions"
import {
  PageLengthNote,
  PageReadButton
} from "@/features/chat/components/page-read"
import { SourceMark } from "@/features/chat/components/source-mark"
import { useTabChoice } from "@/features/chat/hooks/use-tab-choice"
import { useOpenTabs } from "@/features/tabs/hooks/use-open-tab"
import { rereadTab } from "@/features/tabs/hooks/use-tab-contents"
import { useTabStatusMap } from "@/features/tabs/hooks/use-tab-status-map"
import { useSelectedTabs } from "@/features/tabs/stores/selected-tabs-store"
import { tabReadIssueMessageKey } from "@/lib/tab-read-issue"

/**
 * The tabs the next message reads, named beside the attached files. They stay
 * chosen from one message to the next, so they have to stay in sight.
 */
export const SelectedTabChips = ({
  stagedPageId
}: {
  /** A page already shown as its own chip. */
  stagedPageId?: string
}) => {
  const { t } = useTranslation()
  const { tabs } = useOpenTabs(true)
  const { selectedTabIds } = useSelectedTabs()
  const getTabStatus = useTabStatusMap()
  const chooseTabs = useTabChoice()
  const shown = selectedTabIds.flatMap((id) => {
    const tab = tabs.find((open) => String(open.id) === id)
    return tab && id !== stagedPageId
      ? [
          {
            id,
            url: tab.url,
            title: tab.title || tab.url || t("tabs.inspector.untitled")
          }
        ]
      : []
  })
  if (shown.length === 0) return null

  return (
    <ul
      aria-label={t("chat.context.chosen_tabs")}
      className="flex max-h-[min(6rem,18dvh)] flex-wrap gap-1 overflow-y-auto overscroll-contain pt-2 pr-14 pl-2">
      {shown.map(({ id, url, title }) => {
        const { loading, error, issue, data } = getTabStatus(id)
        return (
          <li
            key={id}
            title={issue ? t(tabReadIssueMessageKey(issue)) : title}
            className="flex max-w-56 items-center gap-1.5 rounded-control border border-border bg-surface-sunken py-0.5 pr-0.5 pl-1.5 text-xs text-muted-foreground">
            {loading ? (
              <Loader2
                aria-hidden="true"
                className="icon-xs shrink-0 animate-spin"
              />
            ) : error ? (
              <TriangleAlert
                aria-hidden="true"
                className="icon-xs shrink-0 text-status-warning-text"
              />
            ) : (
              <SourceMark source={{ kind: "tab", title, url, fileId: id }} />
            )}
            <span className="min-w-0 truncate">{title}</span>
            {data?.html.trim() && !error && !loading && (
              <PageLengthNote text={data.html} />
            )}
            {data?.html.trim() && !error && (
              <PageReadButton
                title={title}
                text={data.html.trim()}
                read={data.read}
                busy={loading}
                onChange={(wholePage) => void rereadTab(id, wholePage)}
              />
            )}
            <TooltipActionButton
              variant="ghost"
              size="icon-sm"
              type="button"
              className="size-6 shrink-0 rounded-control text-muted-foreground hover:text-foreground"
              label={t("welcome.prompts.summarize.remove", { title })}
              onClick={() =>
                chooseTabs(selectedTabIds.filter((other) => other !== id))
              }
              icon={X}
              iconClassName="icon-xs"
            />
          </li>
        )
      })}
    </ul>
  )
}
