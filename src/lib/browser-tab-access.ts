import {
  resolveExcludedUrlPatterns,
  urlMatchesAny
} from "@/contents/url-filter"
import { browser, isFirefox } from "@/lib/browser-api"
import { STORAGE_KEYS } from "@/lib/constants"
import { isNeverReadUrl } from "@/lib/per-site-profiles"
import { overflowKey } from "@/lib/storage/portable-overflow"

/** URL schemes where a content script can run at all. */
export const isReadableTabScheme = (url?: string): boolean =>
  !!url && /^(https?|file|ftp):/i.test(url)

/** Browser-owned extension galleries block content scripts despite HTTPS. */
export const isExtensionGalleryUrl = (url?: string): boolean => {
  if (!url) return false
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  return (
    parsed.hostname === "chromewebstore.google.com" ||
    parsed.hostname === "microsoftedge.microsoft.com" ||
    (parsed.hostname === "chrome.google.com" &&
      parsed.pathname.includes("/webstore")) ||
    (parsed.hostname === "addons.mozilla.org" && isFirefox())
  )
}

export const isContentScriptReadableUrl = (url?: string): boolean =>
  isReadableTabScheme(url) && !isExtensionGalleryUrl(url)

export const blockedTabAccessMessage = (label: string): string =>
  `Can't read ${label} — the browser blocks extensions on browser internal pages and extension stores. Do not retry this same tab; answer from visible tab metadata or ask the user to switch/share details.`

export interface OpenTab {
  id: number
  title: string
  url: string
  active: boolean
}

export type TabAccess = "ok" | "restricted" | "excluded"

export const classifyTabAccess = async (url?: string): Promise<TabAccess> => {
  if (!isContentScriptReadableUrl(url)) return "restricted"
  const patterns = await resolveExcludedUrlPatterns()
  return urlMatchesAny(url as string, patterns) ||
    (await isNeverReadUrl(url as string))
    ? "excluded"
    : "ok"
}

/** Settings that decide which pages may be read. */
const ACCESS_KEYS: string[] = [
  STORAGE_KEYS.BROWSER.TABS_ACCESS,
  STORAGE_KEYS.BROWSER.EXCLUDE_URL_PATTERNS,
  STORAGE_KEYS.BROWSER.CONTENT_EXTRACTION_CONFIG,
  STORAGE_KEYS.BROWSER.PER_SITE_PROFILES
]

/** Tells a page reader that stays open when it has to check its access again. */
export const watchTabAccess = (onChange: () => void): (() => void) => {
  /** A list too long for synced storage is saved beside it under another key. */
  const keys = new Set([...ACCESS_KEYS, ...ACCESS_KEYS.map(overflowKey)])
  const changed = (changes: Record<string, unknown>) => {
    if (Object.keys(changes).some((key) => keys.has(key))) onChange()
  }
  browser.storage.onChanged.addListener(changed)
  return () => browser.storage.onChanged.removeListener(changed)
}

export const accessDeniedMessage = (
  access: "restricted" | "excluded",
  label: string
): string =>
  access === "restricted"
    ? blockedTabAccessMessage(label)
    : `Can't read ${label} — this site is excluded in your content-extraction settings.`

const toOpenTab = (tab: {
  id?: number
  title?: string
  url?: string
  active?: boolean
}): OpenTab => ({
  id: tab.id as number,
  title: tab.title || "Untitled",
  url: tab.url || "",
  active: Boolean(tab.active)
})

export const queryActiveTab = async () =>
  (await browser.tabs.query({ active: true, lastFocusedWindow: true }))[0] ??
  (await browser.tabs.query({ active: true, currentWindow: true }))[0]

export const getAllTabs = async (): Promise<OpenTab[]> => {
  const tabs = await browser.tabs.query({})
  return tabs.filter((tab) => tab.id !== undefined).map(toOpenTab)
}

export const listReadableTabs = async (): Promise<OpenTab[]> => {
  const tabs = await getAllTabs()
  const patterns = await resolveExcludedUrlPatterns()
  const readable: OpenTab[] = []
  for (const tab of tabs) {
    if (!isContentScriptReadableUrl(tab.url)) continue
    if (urlMatchesAny(tab.url, patterns)) continue
    if (await isNeverReadUrl(tab.url)) continue
    readable.push(tab)
  }
  return readable
}
