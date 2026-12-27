import { browser } from "@/lib/browser-api"
import { classifyTabAccess } from "@/lib/browser-tab-access"
import { stripLinkAddresses } from "@/lib/link-addresses"
import { stableTitle } from "@/lib/page-identity"
import { TAB_ACCESS_SETTING } from "@/lib/storage/content-policy-settings"
import { readSetting } from "@/lib/storage/setting-access"

const MIN_LINE_CHARS = 30
const MAX_PASSAGE_CHARS = 100
/** With any footnote marks after it. The point in "3.5" ends nothing. */
const SENTENCE_END =
  /(?<=\D[.!?]["”’)]?)(?:\d{1,3}(?:\s+\d{1,3})*)?\s+|(?<=[。！？।])/
/** Each is one search of the page. */
const MAX_TEXTS = 20

/** A line as the page shows it, without the marks and link addresses we add. */
const shownText = (line: string): string => {
  const text = stripLinkAddresses(line).replace(/\s+/g, " ").trim()
  if (/^\|.*\|$/.test(text))
    return text
      .split("|")
      .map((cell) => cell.trim())
      .filter((cell) => !/^-*$/.test(cell))
      .reduce(
        (longest, cell) => (cell.length > longest.length ? cell : longest),
        ""
      )
  return text
    .replace(/^```.*$/, "")
    .replace(/^(?:#{1,6}|[-*]|\d+\.)\s+/, "")
    .replace(/^(?:…|\.\.\.)\s*/, "")
}

const clipped = (line: string): string =>
  line.length <= MAX_PASSAGE_CHARS
    ? line.replace(/(?:…|\.\.\.)$/, "").trim()
    : line
        .slice(0, MAX_PASSAGE_CHARS)
        .replace(/\s+\S*$/, "")
        .replace(/[\uD800-\uDBFF]$/, "")

/**
 * Words from an excerpt that can be found on its page, best first. The browser
 * searches within one block of the page, so each comes from a single line: all
 * those long enough to be distinctive, or else only the longest.
 */
const passageTexts = (excerpt: string): string[] => {
  const lines = excerpt.split("\n").map(shownText)
  const distinctive = lines.filter((text) => text.length >= MIN_LINE_CHARS)
  const chosen = distinctive.length
    ? distinctive
    : [
        lines.reduce((longest, text) =>
          text.length > longest.length ? text : longest
        )
      ]
  /**
   * A footnote mark reads "[90]" on the page and "90" in the excerpt, so the
   * start of a line may not be found where a later sentence of it is.
   */
  const sentences = distinctive
    .flatMap((line) => line.split(SENTENCE_END))
    .filter((text) => text.length >= MIN_LINE_CHARS)
  return [...new Set([...chosen, ...sentences].map(clipped))]
    .filter(Boolean)
    .slice(0, MAX_TEXTS)
}

export const passageText = (excerpt: string): string =>
  passageTexts(excerpt)[0] ?? ""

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
  const texts = passageTexts(fallback?.[2] ?? excerpt)
  if (!texts.length) return
  if (fileId && /^\d+$/.test(fileId))
    return { tabId: Number(fileId), title, texts }
  if (fallback) return { title: fallback[1], texts }
}

export type PassageResult = "ok" | "closed" | "denied" | "notFound"

/**
 * Only search the original open page. No saved browsing URL or navigation.
 * A page edited since may have lost some of the passage's lines and kept
 * others, so the first line still there is shown.
 */
export async function highlightPassage(passage: {
  tabId?: number
  title: string
  texts: string[]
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
    args: [tab.url, passage.texts],
    func: (url: string, texts: string[]) => {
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
      return texts.some(
        (text) => view.find?.(text, false, false, true) ?? false
      )
    }
  })
  if (!response?.result) return "notFound"
  await browser.tabs.update(tab.id, { active: true })
  if (tab.windowId !== undefined)
    await browser.windows.update(tab.windowId, { focused: true })
  return "ok"
}
