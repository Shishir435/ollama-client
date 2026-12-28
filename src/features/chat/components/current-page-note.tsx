import { FileText, X } from "lucide-react"
import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { TooltipActionButton } from "@/components/actions"
import { useChatContextSwitch } from "@/features/chat/hooks/use-chat-context-switch"
import { useHasOwnSources } from "@/features/chat/hooks/use-has-own-sources"
import { useReadsOpenPage } from "@/features/chat/hooks/use-reads-open-page"
import { useChatInputStore } from "@/features/chat/stores/chat-input-store"
import { useSelectedTabs } from "@/features/tabs/stores/selected-tabs-store"
import { browser } from "@/lib/browser-api"
import { classifyTabAccess } from "@/lib/browser-tab-access"
import { isChatTab } from "@/lib/chat-tab"
import { queryCurrentPageTab } from "@/lib/current-page"
import type { ChatMessage } from "@/types"

const readCurrentPageTitle = async (): Promise<string | undefined> => {
  const tab = await queryCurrentPageTab()
  if (!tab?.url || (await classifyTabAccess(tab.url)) !== "ok") return undefined
  return tab.title || tab.url
}

const useCurrentPageTitle = () => {
  const [title, setTitle] = useState<string>()
  useEffect(() => {
    let request = 0
    const read = () => {
      const id = ++request
      void readCurrentPageTitle()
        .catch(() => undefined)
        .then((next) => {
          if (id === request) setTitle(next)
        })
    }
    read()
    const events = [
      browser.tabs.onActivated,
      browser.tabs.onUpdated,
      browser.tabs.onRemoved
    ]
    for (const event of events) event.addListener(read)
    return () => {
      request = -1
      for (const event of events) event.removeListener(read)
    }
  }, [])
  return title
}

interface NoteProps {
  onStop: () => void
  messages: ChatMessage[]
}

const PageTitle = ({ onStop }: Pick<NoteProps, "onStop">) => {
  const { t } = useTranslation()
  const title = useCurrentPageTitle()
  if (!title) return null
  return (
    <p className="flex min-w-0 items-center gap-1.5 px-1 pb-1.5 text-xs text-muted-foreground">
      <FileText aria-hidden className="icon-xs shrink-0" />
      <span className="truncate" title={title}>
        {t("chat.current_page", { title })}
      </span>
      <TooltipActionButton
        variant="ghost"
        size="icon-sm"
        type="button"
        className="size-6 shrink-0 rounded-control text-muted-foreground hover:text-foreground"
        label={t("chat.current_page_stop")}
        onClick={onStop}
        icon={X}
        iconClassName="icon-xs"
      />
    </p>
  )
}

/**
 * Beside a page, only a model that cannot ask for the page gets it with every
 * question, so there it is named, with the way to keep it out. A page, file,
 * picture or knowledge set the chat already has goes in its place.
 */
const OfferedPage = ({ onStop, messages }: NoteProps) => {
  const reads = useReadsOpenPage()
  const ownSources = useHasOwnSources(messages)
  const { selectedTabIds } = useSelectedTabs()
  const brought = useChatInputStore((state) =>
    Boolean(state.stagedSummaryPage || state.hasStagedAttachments)
  )
  return reads &&
    ownSources === false &&
    !brought &&
    selectedTabIds.length === 0 ? (
    <PageTitle onStop={onStop} />
  ) : null
}

/**
 * In a full tab nothing beside the chat shows which page "this page" is, so
 * the page that would be read is named before anything is sent.
 */
export const CurrentPageNote = ({ messages }: Pick<NoteProps, "messages">) => {
  const [pageAccess, setPageAccess] = useChatContextSwitch("tabs")
  if (!pageAccess) return null
  const onStop = () => void setPageAccess(false)
  return isChatTab() ? (
    <PageTitle onStop={onStop} />
  ) : (
    <OfferedPage onStop={onStop} messages={messages} />
  )
}
