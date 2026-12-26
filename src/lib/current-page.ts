import type { Tabs } from "webextension-polyfill"
import { browser } from "@/lib/browser-api"
import { isReadableTabScheme } from "@/lib/browser-tab-access"
import { isChatTab, isChatTabUrl } from "@/lib/chat-tab"

const activeTab = async (): Promise<Tabs.Tab | undefined> =>
  (await browser.tabs.query({ active: true, currentWindow: true }))[0]

/**
 * The tab "this page" means to the chat on screen.
 *
 * Beside a page, that is the page. In a full tab the active tab is the chat
 * itself, so it is the web page the user was last on in the same window, which
 * `CurrentPageNote` names above the composer. Which one that was comes from
 * `lastAccessed`; a browser without it, or a window without a web page, gets
 * the chat's own tab, which every reader already refuses. The last page is
 * returned even when the user excluded it: reading an older one in its place
 * would answer about a page nobody asked for.
 */
export const queryCurrentPageTab = async (): Promise<Tabs.Tab | undefined> => {
  const active = await activeTab()
  if (!isChatTab() || !isChatTabUrl(active?.url)) return active
  const pages = (await browser.tabs.query({ currentWindow: true })).filter(
    (tab) => isReadableTabScheme(tab.url) && tab.lastAccessed !== undefined
  )
  return (
    pages.reduce<Tabs.Tab | undefined>(
      (latest, tab) =>
        (tab.lastAccessed ?? 0) > (latest?.lastAccessed ?? 0) ? tab : latest,
      undefined
    ) ?? active
  )
}

/** A capture shows whatever is on screen, so it cannot reach the page behind a chat tab. */
export const isChatTabOnScreen = async (windowId: number): Promise<boolean> => {
  const [tab] = await browser.tabs.query({ active: true, windowId })
  return isChatTabUrl(tab?.url)
}
