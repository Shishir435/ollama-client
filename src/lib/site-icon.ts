import { browser, isChromiumBased } from "@/lib/browser-api"
import { stableTitle } from "@/lib/page-identity"

export interface SiteIconRequest {
  title: string
  url?: string
  tabId?: number
}

/** An address nothing can be saved for, to learn what "no icon" looks like. */
const UNKNOWN_PAGE = "https://no-icon.invalid/"

const storedIconUrl = (page: string): string => {
  const address = new URL(browser.runtime.getURL("_favicon/"))
  address.searchParams.set("pageUrl", page)
  address.searchParams.set("size", "32")
  return address.href
}

const bytesOf = async (address: string): Promise<string> =>
  new Uint8Array(await (await fetch(address)).arrayBuffer()).join()

/**
 * Chromium answers from its own icon store, and draws a globe for a page it has
 * no icon for. That globe says nothing, so it counts as no icon. The store goes
 * by page, so a page never opened can still have its site's home page icon.
 */
const storedIcon = async (page: string): Promise<string | undefined> => {
  const icons = [page, new URL("/", page).href].map(storedIconUrl)
  const [none, ...found] = await Promise.all(
    [storedIconUrl(UNKNOWN_PAGE), ...icons].map(bytesOf)
  )
  return icons.find((_, index) => found[index] && found[index] !== none)
}

const openTab = async ({ tabId, title, url }: SiteIconRequest) => {
  if (tabId === undefined) return undefined
  const tab = await browser.tabs.get(tabId).catch(() => undefined)
  /** The tab may show another page by now, or its number may be reused. */
  const isSamePage = url
    ? tab?.url === url
    : stableTitle(tab?.title) === stableTitle(title)
  return isSamePage ? tab : undefined
}

/**
 * The icon the browser already has for a page. It never asks the site for one,
 * which would tell the site what the user is reading.
 */
export const findSiteIcon = async (
  request: SiteIconRequest
): Promise<string | undefined> => {
  const tab = await openTab(request)
  /** Firefox hands over the icon itself; an address here would be fetched. */
  if (tab?.favIconUrl?.startsWith("data:image/")) return tab.favIconUrl
  const page = request.url ?? tab?.url
  if (!page || !/^https?:/.test(page) || !isChromiumBased()) return undefined
  return storedIcon(page).catch(() => undefined)
}
