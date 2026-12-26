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

const PAGE_SEPARATOR = "\n\n---\n\n"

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
 * The pages a message takes along. A summarized page that is also a selected
 * tab goes in once: its tab is dropped from the documents, and the page text is
 * rebuilt from the tabs left, so a second copy does not spend the shared page
 * budget.
 */
export const attachedPages = (
  stagedPage: StagedSummaryPage | undefined,
  tabDocuments: PageDocument[],
  contextText: string | undefined
): { documents: PageDocument[]; text: string } => {
  if (!stagedPage) return { documents: tabDocuments, text: contextText || "" }
  const { id, title, content, capturedAt } = stagedPage
  const otherTabs = tabDocuments.filter((tab) => tab.id !== id)
  const selectedTabsText =
    otherTabs.length === tabDocuments.length
      ? contextText
      : otherTabs
          .map(
            (tab, index) =>
              `Context-${index + 1}\nTitle: ${tab.title}\nContent:\n${tab.content}`
          )
          .join(PAGE_SEPARATOR)
  return {
    documents: [{ id, title, content, capturedAt }, ...otherTabs],
    text: [`Title: ${title}\nContent:\n${content}`, selectedTabsText]
      .filter(Boolean)
      .join(PAGE_SEPARATOR)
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
