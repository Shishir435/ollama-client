import {
  AppWindow,
  Captions,
  Check as CheckIcon,
  Eye,
  Loader2,
  RefreshCw,
  Search,
  SquareCheck,
  SquareMinus
} from "lucide-react"
import { useId, useState } from "react"
import { useTranslation } from "react-i18next"
import { TooltipActionButton } from "@/components/actions"
import { EmptyState } from "@/components/feedback"
import { ListRow, ListRowTitleButton } from "@/components/layout"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ScrollArea } from "@/components/ui/scroll-area"
import { isPartlyRead, pageReadKey } from "@/features/chat/components/page-read"
import { SourceMark } from "@/features/chat/components/source-mark"
import type { TabListEmptyReason } from "@/features/chat/hooks/use-context-tab-options"
import type { VideoSource } from "@/features/chat/lib/video-reader"
import { cn } from "@/lib/class-names"
import { type TabReadIssue, tabReadIssueMessageKey } from "@/lib/tab-read-issue"
import type { PageRead } from "@/types"

const trimPreview = (text: string, max = 140) => {
  const compact = text.replace(/\s+/g, " ").trim()
  return compact.length > max ? `${compact.slice(0, max)}...` : compact
}

type TabOption = {
  value: string
  label: string
  url?: string
  videoUrl?: string
}

interface TabOptionRowProps {
  openVideo?: (source: VideoSource) => void
  option: TabOption
  content: string | undefined
  read?: PageRead
  isSelected: boolean
  isLoading: boolean
  /** Why this tab did not read, or read without what the user wanted. */
  issue?: TabReadIssue | null
  onToggle: () => void
  onPreview: () => void
}

const TabOptionRow = ({
  option,
  content,
  read,
  isSelected,
  isLoading,
  issue,
  openVideo,
  onToggle,
  onPreview
}: TabOptionRowProps) => {
  const { t } = useTranslation()
  return (
    <ListRow
      density="compact"
      /**
       * The row sits inside the scroll list's own padding, so it pays only the
       * remainder of the shared content inset.
       */
      inset="nested"
      trailingKind="control"
      active={isSelected}
      leading={
        <SourceMark
          source={{
            kind: "tab",
            title: option.label,
            url: option.url,
            fileId: option.value
          }}
        />
      }
      trailing={
        <>
          {isLoading && <Loader2 className="icon-xs shrink-0 animate-spin" />}
          {isSelected && !isLoading && (
            <CheckIcon className="icon-xs shrink-0 text-app-primary" />
          )}
          {(isSelected || content) && (
            <TooltipActionButton
              type="button"
              variant="ghost"
              size="icon-xs"
              className="rounded-control text-muted-foreground hover:text-foreground"
              onClick={onPreview}
              label={t("tabs.select.view_content")}
              icon={<Eye className="icon-xs" />}
            />
          )}
        </>
      }
      below={
        <>
          {issue && (
            <output className="px-1.5 py-0.5 text-2xs text-status-warning-text">
              {t(tabReadIssueMessageKey(issue))}
            </output>
          )}
          {content && read && isPartlyRead(read) && (
            <span className="px-1.5 text-2xs text-muted-foreground">
              {t(pageReadKey(read), { percent: read.percent })}
            </span>
          )}
          {content && read?.more && (
            <span className="px-1.5 text-2xs text-muted-foreground">
              {t("tabs.read.goes_on")}
            </span>
          )}
          {option.videoUrl && openVideo && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="self-start text-app-primary"
              onClick={() => {
                if (option.videoUrl)
                  openVideo({
                    id: Number(option.value),
                    url: option.videoUrl,
                    title: option.label
                  })
              }}>
              <Captions className="icon-sm" />
              {t("media.title")}
            </Button>
          )}
          {(content ||
            (isSelected && !isLoading && !issue && !option.videoUrl)) && (
            <button
              type="button"
              className={cn(
                "w-full truncate rounded-control px-1.5 py-0.5 text-left text-2xs transition-colors",
                content
                  ? "bg-surface-sunken text-muted-foreground hover:bg-state-hover hover:text-foreground"
                  : "text-foreground-tertiary italic hover:text-muted-foreground"
              )}
              aria-label={t("tabs.select.view_content_named", {
                title: option.label
              })}
              onClick={onPreview}>
              {content
                ? trimPreview(content, 90)
                : t("tabs.inspector.no_content")}
            </button>
          )}
        </>
      }>
      <ListRowTitleButton
        onClick={onToggle}
        title={option.label}
        aria-pressed={isSelected}
        aria-label={option.label}>
        {option.label}
      </ListRowTitleButton>
    </ListRow>
  )
}

interface TabContextPanelProps {
  filteredTabOptions: TabOption[]
  emptyReason?: TabListEmptyReason | null
  allVisibleSelected: boolean
  toggleAllVisible: () => void
  tabContents: Record<
    number,
    { html?: string; title?: string; read?: PageRead } | undefined
  >
  getTabStatus: (id: string) => {
    loading: boolean
    error?: string | null
    issue?: TabReadIssue | null
  }
  selectedTabIds: string[]
  tabSearch: string
  setTabSearch: (value: string) => void
  refreshTabs: () => void
  toggleTab: (id: string) => void
  openPreview: (id: string) => void
  /** The active provider is a public host: page text leaves the user's network. */
  openVideo?: (source: VideoSource) => void
  /** Gets the ids of the selected tabs that read successfully. */
  onCompare?: (readyIds: string[]) => void
  remoteProvider?: boolean
}

export const TabContextPanel = ({
  filteredTabOptions,
  emptyReason = null,
  allVisibleSelected,
  toggleAllVisible,
  tabContents,
  getTabStatus,
  selectedTabIds,
  tabSearch,
  setTabSearch,
  refreshTabs,
  toggleTab,
  openPreview,
  openVideo,
  onCompare,
  remoteProvider = false
}: TabContextPanelProps) => {
  const { t } = useTranslation()
  const [confirmingAll, setConfirmingAll] = useState(false)
  const compareHintId = useId()
  const readyIds: string[] = []
  let failedCount = 0
  for (const id of selectedTabIds) {
    const { loading, error } = getTabStatus(id)
    if (loading) continue
    if (error) failedCount++
    else if (tabContents[Number(id)]?.html?.trim()) readyIds.push(id)
  }
  const readyCount = readyIds.length
  const addedCount = filteredTabOptions.filter(
    (option) => !selectedTabIds.includes(option.value)
  ).length
  const needsConfirm = !allVisibleSelected && remoteProvider && addedCount > 1
  const handleToggleAll = () => {
    if (needsConfirm) {
      setConfirmingAll(true)
      return
    }
    setConfirmingAll(false)
    toggleAllVisible()
  }
  return (
    <section className="flex shrink-0 flex-col gap-1.5">
      <div className="flex shrink-0 items-center justify-between gap-2 pr-1 pl-2.5">
        {/* Search only filters the list. Hidden selections still feed the next turn. */}
        <h3 className="shrink-0 text-sm font-semibold">
          {t("chat.context.tabs_group")}
        </h3>
        <output
          className="min-w-0 flex-1 truncate text-2xs text-muted-foreground"
          aria-live="polite">
          {selectedTabIds.length > 0
            ? t("tabs.select.ready", {
                ready: readyCount,
                selected: selectedTabIds.length
              })
            : null}
          {failedCount > 0 && (
            <span>
              {" "}
              · {t("tabs.select.unreadable", { count: failedCount })}
            </span>
          )}
        </output>
        <div className="flex shrink-0 items-center">
          {filteredTabOptions.length > 1 && (
            <TooltipActionButton
              type="button"
              variant="ghost"
              size="icon"
              className="size-6 rounded-control"
              onClick={handleToggleAll}
              label={
                allVisibleSelected
                  ? t("tabs.select.clear_selection")
                  : t("tabs.select.select_all")
              }
              icon={
                allVisibleSelected ? (
                  <SquareMinus className="icon-xs" />
                ) : (
                  <SquareCheck className="icon-xs" />
                )
              }
            />
          )}
          <TooltipActionButton
            type="button"
            variant="ghost"
            size="icon"
            className="size-6 rounded-control"
            onClick={refreshTabs}
            label={t("tabs.select.refresh_now")}
            icon={<RefreshCw className="icon-xs" />}
          />
        </div>
      </div>
      {confirmingAll && needsConfirm && (
        <div
          role="alert"
          className="flex shrink-0 flex-col gap-1.5 rounded-control border border-status-warning bg-surface-sunken p-2 text-2xs text-foreground">
          <p className="min-w-0 break-words">
            {t("tabs.select.remote_confirm", { count: addedCount })}
          </p>
          <div className="flex flex-wrap justify-end gap-1.5">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setConfirmingAll(false)}>
              {t("tabs.select.remote_confirm_cancel")}
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setConfirmingAll(false)
                toggleAllVisible()
              }}>
              {t("tabs.select.remote_confirm_apply", { count: addedCount })}
            </Button>
          </div>
        </div>
      )}
      <div className="relative mx-2.5 shrink-0">
        <Search className="-translate-y-1/2 pointer-events-none absolute top-1/2 left-2.5 icon-sm text-muted-foreground" />
        <Input
          value={tabSearch}
          onChange={(event) => setTabSearch(event.target.value)}
          placeholder={t("tabs.select.search_placeholder")}
          className="h-7 rounded-control pl-8 text-xs"
          aria-label={t("tabs.select.search_placeholder")}
        />
      </div>
      <ScrollArea
        hideScrollbar
        className="*:data-[slot=scroll-area-viewport]:max-h-[min(18rem,40dvh)]">
        <div className="grid gap-0.5 px-1">
          {filteredTabOptions.map((option) => {
            const tabId = parseInt(option.value, 10)
            const content = tabContents[tabId]?.html?.trim()
            const status = getTabStatus(option.value)
            return (
              <TabOptionRow
                key={option.value}
                option={option}
                openVideo={openVideo}
                content={content}
                read={tabContents[tabId]?.read}
                isSelected={selectedTabIds.includes(option.value)}
                isLoading={status.loading}
                issue={status.issue}
                onToggle={() => toggleTab(option.value)}
                onPreview={() => openPreview(option.value)}
              />
            )
          })}
          {filteredTabOptions.length === 0 && (
            <EmptyState
              density="compact"
              icon={emptyReason === "search" ? Search : AppWindow}
              title={
                emptyReason === "search"
                  ? t("tabs.select.no_matches", { query: tabSearch.trim() })
                  : emptyReason === "excluded"
                    ? t("tabs.select.all_excluded")
                    : t("tabs.select.no_tabs")
              }
            />
          )}
        </div>
      </ScrollArea>
      {onCompare && selectedTabIds.length > 1 && (
        <>
          <Button
            className="mx-2.5"
            type="button"
            variant="secondary"
            disabled={readyCount < 2}
            aria-describedby={readyCount < 2 ? compareHintId : undefined}
            onClick={() => onCompare(readyIds)}>
            {t("smart.compare")}
          </Button>
          {readyCount < 2 && (
            <output
              id={compareHintId}
              className="px-2.5 text-2xs text-muted-foreground">
              {t("smart.compareNeedsTwo")}
            </output>
          )}
        </>
      )}
    </section>
  )
}
