import type {
  PageDocument,
  PageIdentity
} from "@ollama-client/contracts/context"
import { saveContextChoice } from "@/features/chat/hooks/use-chat-context-switch"
import type { StagedSummaryPage } from "@/features/chat/lib/summary-page"
import { chatSessionStore } from "@/features/sessions/stores/chat-session-store"
import { readTabUrl } from "@/features/tabs/hooks/use-tab-contents"
import { useSelectedTabsStore } from "@/features/tabs/stores/selected-tabs-store"
import { browser } from "@/lib/browser-api"
import { identifyPage } from "@/lib/page-identity"

export const pageOf = async (
  sessionId: string,
  id: string,
  url: string | undefined
): Promise<PageIdentity | undefined> => {
  if (!url) return undefined
  try {
    const tab = await browser.tabs.get(Number(id))
    if (tab.incognito) return undefined
    return await identifyPage(sessionId, {
      url,
      title: tab.url === url ? tab.title : undefined
    })
  } catch {
    return undefined
  }
}

/**
 * Mark which page each text came from, so a later question may read that page
 * again. The address is the one the text was read from, since the tab may have
 * moved on. A closed or private tab stays unmarked.
 */
export const markPages = async (
  sessionId: string,
  documents: PageDocument[],
  stagedPage?: StagedSummaryPage
): Promise<PageDocument[]> => {
  const marked = await Promise.all(
    documents.map(async (document) => {
      const page = await pageOf(
        sessionId,
        document.id,
        document.id === stagedPage?.id
          ? stagedPage.url
          : readTabUrl(document.id)
      )
      return page ? { ...document, page } : document
    })
  )
  /** Sending a page again lifts an earlier untick, unless it came meanwhile. */
  await saveContextChoice(async () => {
    const { selectedTabIds } = useSelectedTabsStore.getState()
    const pages = marked.flatMap(({ id, page }) =>
      page && (id === stagedPage?.id || selectedTabIds.includes(id))
        ? [page]
        : []
    )
    if (pages.length)
      await chatSessionStore
        .getState()
        .setSessionPagesStopped(sessionId, { pages, stopped: false })
  })
  return marked
}
