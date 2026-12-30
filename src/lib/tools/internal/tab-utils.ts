import type { PageDocument } from "@ollama-client/contracts/context"
import { browser, isFirefox } from "@/lib/browser-api"
import {
  accessDeniedMessage,
  classifyTabAccess,
  getAllTabs,
  listReadableTabs,
  type OpenTab,
  queryActiveTab,
  type TabAccess
} from "@/lib/browser-tab-access"
import { MESSAGE_KEYS } from "@/lib/constants"
import { logger } from "@/lib/logger"
import { identifyPage, isSamePage } from "@/lib/page-identity"
import { readPdfTab } from "@/lib/pdf-tab/pdf-tab-client"
import { isPdfTabUrl } from "@/lib/pdf-tab/pdf-tab-url"
import { isNeverReadUrl } from "@/lib/per-site-profiles"
import { TAB_ACCESS_SETTING } from "@/lib/storage/content-policy-settings"
import { readSetting } from "@/lib/storage/setting-access"
import type { TabReadIssue } from "@/lib/tab-read-issue"
import type { VideoChapter } from "@/lib/transcripts/youtube-chapters"
import type { ChromeResponse } from "@/types"
import type { ToolContext } from "../types"

export type { OpenTab, TabAccess }
export {
  accessDeniedMessage,
  classifyTabAccess,
  getAllTabs,
  listReadableTabs,
  queryActiveTab
}

/** Runtime-only extractor injected when a readable tab is requested. */
const CONTENT_SCRIPT_FILE = "content-scripts/content.js"

export type PageContentResponse = ChromeResponse & {
  transcript?: string
  chapters?: VideoChapter[]
  html?: string
  title?: string
  /** Why `success` is false, set by the extractor; never parsed from `html`. */
  reason?: "disabled" | "excluded" | "empty" | "error" | "pdf"
  /**
   * What a person should be told about this read, beside the model-facing
   * text in `html`. Set on a failure, and on a read that succeeded without the
   * part the user probably wanted (a video with no captions).
   */
  issue?: TabReadIssue
}

/**
 * What a read does with the tab's embedded frames. `read`, the default,
 * appends their text: an artifact or an embedded document is part of the page
 * the user is looking at, and leaving it out answers a different question.
 * `name` lists the frames that have something to say, by origin, and appends
 * none of it, for a user who asked to leave embedded content alone.
 */
export type EmbeddedFrames = "read" | "name"

interface TabContentCacheEntry {
  response: PageContentResponse
  frames: EmbeddedFrames
  allLinks: boolean
  url?: string
  title?: string
  readAt: number
  bytes: number
}

/**
 * Bounds on the page-content cache.
 *
 * Entries hold whole extracted pages, keyed by tab id, in a background context
 * that on Firefox MV2 never unloads. `browser.tabs.onRemoved` releases a closed
 * tab's entry, but a long session with many tabs still needs a ceiling, and one
 * enormous page must not be allowed to occupy the whole budget by itself.
 */
const MAX_TAB_CONTENT_CACHE_ENTRIES = 16
const MAX_CACHED_HTML_BYTES = 1_000_000
const MAX_TAB_CONTENT_CACHE_BYTES = 4_000_000

/** Insertion order is the LRU order: a hit re-inserts, eviction takes the head. */
const tabContentCache = new Map<number, TabContentCacheEntry>()
let tabContentCacheBytes = 0

const entryBytes = (response: PageContentResponse): number =>
  (response.html?.length ?? 0) + (response.title?.length ?? 0)

const dropCacheEntry = (tabId: number): void => {
  const existing = tabContentCache.get(tabId)
  if (!existing) return
  tabContentCacheBytes -= existing.bytes
  tabContentCache.delete(tabId)
}

const evictUntilWithinBounds = (): void => {
  // Snapshot cache keys before eviction mutates the cache.
  for (const tabId of Array.from(tabContentCache.keys())) {
    if (
      tabContentCache.size <= MAX_TAB_CONTENT_CACHE_ENTRIES &&
      tabContentCacheBytes <= MAX_TAB_CONTENT_CACHE_BYTES
    ) {
      return
    }
    dropCacheEntry(tabId)
  }
}

/** Move an entry to the LRU tail so the next eviction takes a colder one. */
const touchCacheEntry = (tabId: number, entry: TabContentCacheEntry): void => {
  tabContentCache.delete(tabId)
  tabContentCache.set(tabId, entry)
}

/** The extractor answers per frame, so a read names the frame it wants. */
const requestPageContent = (
  tabId: number,
  frameId = 0,
  {
    transcriptUrl,
    alreadyScrolled,
    allLinks,
    wholePage,
    keepReading
  }: {
    transcriptUrl?: string
    alreadyScrolled?: boolean
    allLinks?: boolean
    wholePage?: boolean
    keepReading?: boolean
  } = {}
): Promise<PageContentResponse> =>
  browser.tabs.sendMessage(
    tabId,
    {
      type: MESSAGE_KEYS.BROWSER.GET_PAGE_CONTENT,
      ...(transcriptUrl ? { transcriptUrl } : {}),
      ...(alreadyScrolled ? { alreadyScrolled } : {}),
      ...(allLinks ? { allLinks } : {}),
      ...(wholePage === undefined ? {} : { wholePage }),
      ...(keepReading ? { keepReading } : {})
    },
    { frameId }
  ) as Promise<PageContentResponse>

/** Embedded documents read per tab, and the text each may add to the page. */
const MAX_CHILD_FRAMES = 4
const MAX_CHILD_FRAME_CHARS = 20_000

const frameOrigin = (url: string | undefined): string | null => {
  try {
    const parsed = new URL(url ?? "")
    return parsed.protocol === "http:" || parsed.protocol === "https:"
      ? parsed.origin
      : null
  } catch {
    return null
  }
}

/**
 * The tab's child frames by id and address, without asking any of them for
 * content. `webNavigation` names every frame's address where it is granted;
 * elsewhere the content script's injection reports ids alone, which still
 * says how many frames there are. Neither runs the extractor, which scrolls
 * and can load what is lazy.
 */
const listChildFrames = async (
  tabId: number
): Promise<Array<{ frameId: number; url?: string }>> => {
  try {
    const frames = (await browser.webNavigation?.getAllFrames({ tabId })) as
      | Array<{ frameId: number; url?: string }>
      | null
      | undefined
    if (frames)
      return frames
        .filter((frame) => frame.frameId !== 0)
        .sort((a, b) => a.frameId - b.frameId)
  } catch (error) {
    logger.debug("listChildFrames: frame list failed", "tabUtils", { error })
  }
  try {
    const injected =
      (await browser.scripting.executeScript({
        target: { tabId, allFrames: true },
        files: [CONTENT_SCRIPT_FILE]
      })) ?? []
    return injected
      .map((result) => result.frameId)
      .filter((id): id is number => typeof id === "number" && id !== 0)
      .sort((a, b) => a - b)
      .map((frameId) => ({ frameId }))
  } catch (error) {
    logger.debug("listChildFrames: injection failed", "tabUtils", { error })
    return []
  }
}

/**
 * Name the tab's child frames and read none of them, for a user who asked to
 * leave embedded content alone. Nothing here asks a frame for its content, so
 * nothing is extracted, scrolled or loaded; an ad slot cannot be told from a
 * widget without looking, so every frame with an http(s) origin is named.
 */
const nameChildFrames = async (tabId: number): Promise<string> => {
  const frames = (await listChildFrames(tabId)).filter(
    (frame) => frame.url === undefined || frameOrigin(frame.url) !== null
  )
  const parts = frames
    .slice(0, MAX_CHILD_FRAMES)
    .map(
      (frame) =>
        `[Embedded frame ${frameOrigin(frame.url) ?? `frame ${frame.frameId}`} was left unread because the request asked to leave embedded content alone]`
    )
  const omitted = Math.max(0, frames.length - MAX_CHILD_FRAMES)
  if (omitted > 0)
    parts.push(`[${omitted} more embedded frames were left unread]`)
  return parts.join("\n\n")
}

/**
 * Read the tab's cross-origin and sandboxed child frames, which the parent
 * document cannot see into. The extractor is injected into every frame and each
 * one answers for itself, so its own exclusions and tab-access setting apply.
 * A frame that declines is named by origin, never silently treated as empty;
 * one that has nothing to say (ad slots, blank frames) is left out.
 */
const readChildFrames = async (
  tabId: number,
  {
    alreadyScrolled,
    allLinks,
    wholePage
  }: { alreadyScrolled?: boolean; allLinks?: boolean; wholePage?: boolean }
): Promise<{ text: string; hasContent: boolean }> => {
  let injected: Array<{ frameId?: number }> = []
  try {
    injected =
      (await browser.scripting.executeScript({
        target: { tabId, allFrames: true },
        files: [CONTENT_SCRIPT_FILE]
      })) ?? []
  } catch (error) {
    logger.debug("readChildFrames: injection failed", "tabUtils", { error })
    return { text: "", hasContent: false }
  }

  const frameIds = injected
    .map((result) => result.frameId)
    .filter((id): id is number => typeof id === "number" && id !== 0)
    .sort((a, b) => a - b)
  const omitted = Math.max(0, frameIds.length - MAX_CHILD_FRAMES)

  let hasContent = false
  const sections = await Promise.all(
    frameIds.slice(0, MAX_CHILD_FRAMES).map(async (frameId) => {
      try {
        const frame = await requestPageContent(tabId, frameId, {
          alreadyScrolled,
          allLinks,
          wholePage
        })
        const text = frame.html?.trim()
        if (!text) return ""
        const origin = frameOrigin(
          (frame as { extractionDebug?: { url?: string } }).extractionDebug?.url
        )
        const label = origin ?? `frame ${frameId}`
        if (frame.success === false) {
          // An empty frame (ad slot, blank document) has nothing to report.
          return frame.reason === "empty"
            ? ""
            : `[Embedded frame ${label} was not read: ${text}]`
        }
        const clipped =
          text.length > MAX_CHILD_FRAME_CHARS
            ? `${text.slice(0, MAX_CHILD_FRAME_CHARS)}\n[truncated]`
            : text
        hasContent = true
        return `--- Embedded frame ${label} ---\n${clipped}`
      } catch (error) {
        logger.debug("readChildFrames: frame unreadable", "tabUtils", {
          error,
          frameId
        })
        return `[Embedded frame ${frameId} could not be read]`
      }
    })
  )

  const parts = sections.filter(Boolean)
  if (omitted > 0) parts.push(`[${omitted} more embedded frames not read]`)
  return { text: parts.join("\n\n"), hasContent }
}

/** What the content script answers while tab access is off. */
const accessDisabled = (title?: string): PageContentResponse => ({
  success: false,
  reason: "disabled",
  html: "Tab access is disabled by the user.",
  title
})

const readPdfTabResponse = async (
  tab: Parameters<typeof readPdfTab>[0],
  options: { signal?: AbortSignal; force?: boolean }
): Promise<PageContentResponse> => {
  /** The content script refuses a page while tab access is off; a PDF skips it, so refuse here. */
  if (!(await readSetting(TAB_ACCESS_SETTING))) return accessDisabled(tab.title)
  if (await isNeverReadUrl(tab.url)) return accessDisabled()
  const read = await readPdfTab(tab, options)
  return read.ok
    ? { success: true, html: read.text, title: read.title }
    : {
        success: false,
        reason: "error",
        issue: read.issue,
        html: read.message,
        title: tab.title
      }
}

/**
 * Firefox runs no content script in its PDF viewer, so a PDF served without a
 * `.pdf` path cannot say what it is, and injecting into it is refused. There
 * the document itself is asked. Only an answer proving it parsed as a PDF is
 * kept; anything else leaves the refusal as it was, so an ordinary page that
 * merely refused a script is not reported as a broken PDF.
 */
const readUnmarkedPdf = async (
  tab: { url?: string; title?: string; incognito?: boolean },
  options: { signal?: AbortSignal; force?: boolean }
): Promise<PageContentResponse | undefined> => {
  if (!isFirefox() || !tab.url || !/^(https?|file):/i.test(tab.url)) return
  const read = await readPdfTabResponse({ ...tab, url: tab.url }, options)
  return read.success ||
    read.issue === "pdf_no_text" ||
    read.issue === "pdf_password"
    ? read
    : undefined
}

/**
 * Request page content through the runtime-only extractor. The first request
 * injects it into the tab and retries; later requests reuse that receiver until
 * navigation replaces the page. Embedded frames are read after the top
 * document and appended to it by default; `embeddedFrames: "name"` names them
 * and leaves their text out. Throws when injection is blocked (restricted
 * pages); callers should pre-check with {@link classifyTabAccess}.
 */
export const requestPageContentWithRecovery = async (
  tabId: number,
  embeddedFrames: EmbeddedFrames = "read",
  options: {
    signal?: AbortSignal
    force?: boolean
    expectedUrl?: string
    transcriptOnly?: boolean
    /** Leave the page where the user has it; an earlier read loaded it all. */
    alreadyScrolled?: boolean
    /** Give the address of every link, not only of those shown cut short. */
    allLinks?: boolean
    /** The user's choice between the whole page and its main text. */
    wholePage?: boolean
    /** Go on down the page from where the last read stopped. */
    keepReading?: boolean
  } = {}
): Promise<PageContentResponse> => {
  /**
   * A PDF is read by fetching the document, not by asking the page: the
   * content script cannot see inside the browser's viewer, and trying to
   * inject into it only produces a generic empty read.
   */
  const pdfTab = await getCurrentTabSignature(tabId)
  if (
    options.expectedUrl &&
    (pdfTab.url !== options.expectedUrl || pdfTab.incognito)
  ) {
    throw new Error("The tab changed before it could be read")
  }
  const transcriptUrl = options.transcriptOnly ? options.expectedUrl : undefined
  if (options.transcriptOnly && !transcriptUrl)
    throw new Error("Missing video URL")
  if (!transcriptUrl && isPdfTabUrl(pdfTab.url)) {
    return readPdfTabResponse({ ...pdfTab, url: pdfTab.url as string }, options)
  }
  const { alreadyScrolled, allLinks, wholePage, keepReading } = options
  const page = {
    transcriptUrl,
    alreadyScrolled,
    allLinks,
    wholePage,
    keepReading
  }
  let top: PageContentResponse
  try {
    top = await requestPageContent(tabId, 0, page)
  } catch (firstError) {
    logger.debug("requestPageContent: no receiver, injecting", "tabUtils", {
      error: firstError
    })
    try {
      await browser.scripting.executeScript({
        target: { tabId },
        files: [CONTENT_SCRIPT_FILE]
      })
    } catch (injectError) {
      if (transcriptUrl) throw injectError
      const pdf = await readUnmarkedPdf(pdfTab, options)
      if (pdf) return pdf
      throw injectError
    }
    top = await requestPageContent(tabId, 0, page)
  }
  if (transcriptUrl) return top
  /** A PDF served without a `.pdf` path: the page says what it is. */
  if (top.reason === "pdf" && pdfTab.url) {
    return readPdfTabResponse(
      { ...pdfTab, url: pdfTab.url, title: pdfTab.title ?? top.title },
      options
    )
  }
  // A page the user switched off or excluded is not read through its frames
  // either; one whose own document merely has no text may hold it all in an
  // iframe, as an embedded artifact does.
  if (top.success === false && top.reason !== "empty" && top.reason !== "error")
    return top

  /** Named, never extracted, when the user asked to leave embedded content alone. */
  const children =
    embeddedFrames === "name"
      ? { text: await nameChildFrames(tabId), hasContent: false }
      : await readChildFrames(tabId, { alreadyScrolled, allLinks, wholePage })
  if (!children.text) return top
  const html = `${top.html ?? ""}\n\n${children.text}`
  // A failed top document turns into a read only when a frame gave real text;
  // notices alone stay a failure so the cache never keeps them as the page.
  if (top.success === false) {
    return children.hasContent
      ? { ...top, success: true, reason: undefined, html: children.text }
      : { ...top, html }
  }
  return { ...top, html }
}

const getCurrentTabSignature = async (tabId: number) => {
  try {
    const tab = await browser.tabs.get(tabId)
    return { url: tab.url, title: tab.title, incognito: tab.incognito }
  } catch {
    return {}
  }
}

const cacheMatches = (
  cached: TabContentCacheEntry | undefined,
  signature: { url?: string; title?: string },
  frames: EmbeddedFrames,
  allLinks: boolean
) => {
  if (!cached) return false
  /** Text read with its frames must never answer a request that did not ask for them. */
  if (cached.frames !== frames) return false
  if (cached.allLinks !== allLinks) return false
  // No live signature means `tabs.get` failed (tab closed, navigating, or
  // restricted). We can't confirm the cached content still matches the tab, so
  // treat it as a miss and force a refetch rather than serve stale content.
  if (!signature.url) return false
  if (cached.url && signature.url && cached.url !== signature.url) return false
  if (cached.title && signature.title && cached.title !== signature.title) {
    return false
  }
  return true
}

/**
 * Attached pages the model has since refreshed. Kept apart from the cache,
 * which may have no room for the newer text, so the older never comes back.
 */
const refreshedPages = new WeakSet<PageDocument>()

const attachedDocument = (
  tabId: number,
  turn: Pick<ToolContext, "pages"> | undefined
) => turn?.pages?.find(({ id }) => id === String(tabId))

/**
 * The text this message already carries for a tab, if the tab still shows that
 * page. The side panel reads it in its own context, so without this the page
 * was scrolled and read a second time for the same question.
 */
const attachedPage = async (
  tabId: number,
  {
    url,
    title,
    incognito
  }: { url?: string; title?: string; incognito?: boolean },
  turn: Pick<ToolContext, "pages" | "sessionId"> | undefined
): Promise<PageDocument | undefined> => {
  const document = attachedDocument(tabId, turn)
  if (!document?.page || !document.content.trim()) return undefined
  if (refreshedPages.has(document)) return undefined
  if (!turn?.sessionId || !url || incognito) return undefined
  return isSamePage(
    document.page,
    await identifyPage(turn.sessionId, { url, title })
  )
    ? document
    : undefined
}

export const clearTabContentCache = (tabId?: number) => {
  if (tabId === undefined) {
    tabContentCache.clear()
    tabContentCacheBytes = 0
    return
  }
  dropCacheEntry(tabId)
}

/**
 * Read a tab's readable content via the content script's extractor (Defuddle →
 * Readability → basic, plus YouTube/Udemy transcripts), with the
 * missing-receiver recovery from {@link requestPageContentWithRecovery} and a
 * per-tab cache keyed by the tab's url/title signature.
 */
export const readTabContent = async (
  tabId: number,
  {
    force = false,
    embeddedFrames = "read",
    allLinks = false,
    asShown = false,
    signal,
    turn
  }: {
    force?: boolean
    embeddedFrames?: EmbeddedFrames
    allLinks?: boolean
    /** Do not scroll the page to load the rest. Such a read is not kept. */
    asShown?: boolean
    signal?: AbortSignal
    /** The turn asking, whose own copy of the page is used when it has one. */
    turn?: Pick<ToolContext, "pages" | "sessionId">
  } = {}
): Promise<PageContentResponse> => {
  const signature = await getCurrentTabSignature(tabId)
  /** Off means off: nothing read while access was on is served after. */
  if (!(await readSetting(TAB_ACCESS_SETTING))) {
    clearTabContentCache()
    return accessDisabled(signature.title)
  }
  const cached = tabContentCache.get(tabId)
  const attached =
    force || allLinks || embeddedFrames !== "read"
      ? undefined
      : await attachedPage(tabId, signature, turn)
  if (attached && !(cached && cached.readAt > (attached.capturedAt ?? 0))) {
    if (signature.url && (await isNeverReadUrl(signature.url)))
      return accessDisabled()
    return { success: true, html: attached.content, title: attached.title }
  }
  if (
    !force &&
    cached &&
    cacheMatches(cached, signature, embeddedFrames, allLinks)
  ) {
    // A newly restricted page must not be read through an older cache entry.
    if (signature.url && (await isNeverReadUrl(signature.url))) {
      dropCacheEntry(tabId)
      return accessDisabled()
    }
    touchCacheEntry(tabId, cached)
    return cached.response
  }

  // A forced refetch must not leave a stale entry behind if the new read fails.
  if (force) {
    dropCacheEntry(tabId)
    const document = attachedDocument(tabId, turn)
    if (document) refreshedPages.add(document)
  }

  const cacheAndReturn = (response: PageContentResponse) => {
    if (asShown) return response
    // Don't cache disabled/excluded/parse-failure placeholders — they carry an
    // explanatory string in `html` with `success: false`, and caching them
    // would pin that non-content message for the tab's lifetime.
    if (response.success === false) return response
    const bytes = entryBytes(response)
    // An oversized page is still returned in full; it is only denied a cache
    // slot, so it can't evict every other tab to hold one document.
    if (bytes > MAX_CACHED_HTML_BYTES) {
      dropCacheEntry(tabId)
      return response
    }
    dropCacheEntry(tabId)
    tabContentCache.set(tabId, {
      response,
      frames: embeddedFrames,
      allLinks,
      url: signature.url,
      title: response.title || signature.title,
      readAt: Date.now(),
      bytes
    })
    tabContentCacheBytes += bytes
    evictUntilWithinBounds()
    return response
  }

  try {
    return cacheAndReturn(
      await requestPageContentWithRecovery(tabId, embeddedFrames, {
        signal,
        force,
        ...(asShown ? { alreadyScrolled: true } : {}),
        ...(allLinks ? { allLinks } : {})
      })
    )
  } catch (error) {
    logger.debug("readTabContent: recovery failed", "tabUtils", { error })
    throw error
  }
}
