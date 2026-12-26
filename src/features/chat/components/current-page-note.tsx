import { FileText } from "lucide-react"
import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { useChatContextSwitch } from "@/features/chat/hooks/use-chat-context-switch"
import { browser } from "@/lib/browser-api"
import { classifyTabAccess } from "@/lib/browser-tab-access"
import { isChatTab } from "@/lib/chat-tab"
import { queryCurrentPageTab } from "@/lib/current-page"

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

const PageTitle = () => {
  const { t } = useTranslation()
  const title = useCurrentPageTitle()
  if (!title) return null
  return (
    <p className="flex min-w-0 items-center gap-1.5 px-1 pb-1.5 text-xs text-muted-foreground">
      <FileText aria-hidden className="icon-xs shrink-0" />
      <span className="truncate" title={title}>
        {t("chat.current_page", { title })}
      </span>
    </p>
  )
}

/**
 * In a full tab nothing beside the chat shows which page "this page" is, so
 * the page that would be read is named before anything is sent.
 */
export const CurrentPageNote = () => {
  const [pageAccess] = useChatContextSwitch("tabs")
  return isChatTab() && pageAccess ? <PageTitle /> : null
}
