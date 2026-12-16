import { browser } from "@/lib/browser-api"
import { classifyTabAccess } from "@/lib/browser-tab-access"
import { TAB_ACCESS_SETTING } from "@/lib/storage/content-policy-settings"
import { readSetting } from "@/lib/storage/setting-access"

export function passageText(excerpt: string) {
  const line = excerpt
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(?:…|\.\.\.)\s*/, "")
  return line.length <= 100
    ? line.replace(/(?:…|\.\.\.)$/, "").trim()
    : line
        .slice(0, 100)
        .replace(/\s+\S*$/, "")
        .replace(/[\uD800-\uDBFF]$/, "")
}

export function passageLink(address: string, excerpt: string) {
  try {
    const url = new URL(address)
    const text = passageText(excerpt)
    if (!text || !/^https?:$/.test(url.protocol)) return
    url.hash =
      url.hash.split(":~:")[0] +
      ":~:text=" +
      encodeURIComponent(text).replaceAll("-", "%2D")
    return url.href
  } catch {
    return
  }
}

/** Older fallback citations quote the title and content together, without a tab id. */
export function pagePassage(title: string, excerpt: string, fileId?: string) {
  const fallback = excerpt.match(/(?:^|\n)Title: ([^\n]+)\nContent:\n([\s\S]+)/)
  const text = passageText(fallback?.[2] ?? excerpt)
  if (!text) return
  if (fileId && /^\d+$/.test(fileId))
    return { tabId: Number(fileId), title, text }
  if (fallback) return { title: fallback[1], text }
}

export type PassageResult = "ok" | "closed" | "denied" | "notFound"

/** Tab titles gain unread-count prefixes like "(3) Inbox" while the page stays the same. */
const stableTitle = (title: string | undefined) =>
  (title ?? "").replace(/^(?:\(\d+\)|\[\d+\]|•)\s*/, "").trim()

/** Only search the original open page. No saved browsing URL or navigation. */
export async function highlightPassage(passage: {
  tabId?: number
  title: string
  text: string
}): Promise<PassageResult> {
  if (!(await readSetting(TAB_ACCESS_SETTING))) return "denied"
  const candidates =
    passage.tabId !== undefined
      ? [await browser.tabs.get(passage.tabId).catch(() => undefined)]
      : (await browser.tabs.query({ currentWindow: true })).filter(
          (tab) => stableTitle(tab.title) === stableTitle(passage.title)
        )
  const tab = candidates[0]
  if (candidates.length > 1) return "notFound"
  if (!tab) return "closed"
  if (
    tab.id === undefined ||
    tab.incognito ||
    stableTitle(tab.title) !== stableTitle(passage.title) ||
    !tab.url ||
    (await classifyTabAccess(tab.url)) !== "ok"
  )
    return "denied"
  const [response] = await browser.scripting.executeScript({
    target: { tabId: tab.id },
    args: [tab.url, passage.text],
    func: (url: string, text: string) => {
      if (location.href !== url) return false
      // The browser's find operation selects and scrolls across inline markup.
      const view = window as Window & {
        find?: (
          s: string,
          caseSensitive: boolean,
          backwards: boolean,
          wrap: boolean
        ) => boolean
      }
      return view.find?.(text, false, false, true) ?? false
    }
  })
  if (!response?.result) return "notFound"
  await browser.tabs.update(tab.id, { active: true })
  if (tab.windowId !== undefined)
    await browser.windows.update(tab.windowId, { focused: true })
  return "ok"
}
