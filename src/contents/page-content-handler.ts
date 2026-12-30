import {
  detectPagePatterns,
  extractContentWithLoading
} from "@/lib/content-extractor"
import { logger } from "@/lib/logger"
import { withoutScrollPosition } from "@/lib/page-identity"
import { TAB_ACCESS_SETTING } from "@/lib/storage/content-policy-settings"
import { readSetting } from "@/lib/storage/setting-access"
import type { TabReadIssue } from "@/lib/tab-read-issue"
import { getTranscript } from "@/lib/transcript-extractor"
import {
  getYouTubeTranscriptIssue,
  type YouTubeTranscriptIssue
} from "@/lib/transcripts/youtube"
import type { VideoChapter } from "@/lib/transcripts/youtube-chapters"
import { getYouTubeVideoId } from "@/lib/youtube-url"
import { resolveActiveConfig } from "./content-config"
import { contentDebugLog } from "./content-debug"
import {
  extractReadableContent,
  otherPageLinks,
  resolvePageTitle,
  shownText
} from "./content-extraction"
import {
  buildExtractionDebug,
  sendTranscriptOnlyResponse
} from "./extraction-debug"
import { safeSendResponse } from "./message-response"
import { type Harvest, harvestPage, type HarvestPosition } from "./page-harvest"
import {
  isVideoPage,
  isUdemyLecturePage,
  isYouTubeVideoPage
} from "./page-platforms"
import { isExcludedUrl } from "./url-filter"
import { isArticle, shareOf } from "./whole-page"

const youtubeIssue = (issue: YouTubeTranscriptIssue): TabReadIssue =>
  issue === "no_captions"
    ? "transcript_no_captions"
    : issue === "live"
      ? "transcript_live"
      : "transcript_failed"

const normalizeText = (value: string | null | undefined): string =>
  value?.replace(/\s+/g, " ").trim() || ""

const firstText = (selectors: string[]): string => {
  for (const selector of selectors) {
    const value = normalizeText(
      document.querySelector<HTMLElement>(selector)?.textContent
    )
    if (value) return value
  }
  return ""
}

const firstAttribute = (selectors: string[], attribute: string): string => {
  for (const selector of selectors) {
    const value = normalizeText(
      document.querySelector<HTMLElement>(selector)?.getAttribute(attribute)
    )
    if (value) return value
  }
  return ""
}

const canonicalVideoUrl = (url: string): string => {
  try {
    const videoId = getYouTubeVideoId(url)
    return videoId ? `https://www.youtube.com/watch?v=${videoId}` : url
  } catch {
    return url
  }
}

const extractYouTubeMetadata = (currentUrl: string, pageTitle: string) => {
  const channel =
    firstText([
      "ytd-video-owner-renderer ytd-channel-name a",
      "#owner ytd-channel-name a",
      "#channel-name a",
      "ytd-watch-metadata ytd-channel-name a"
    ]) || "unknown"

  const likes =
    firstAttribute(
      [
        'segmented-like-dislike-button-view-model button[aria-label*="like" i]',
        '#top-level-buttons-computed button[aria-label*="like" i]',
        'ytd-toggle-button-renderer:first-child button[aria-label*="like" i]'
      ],
      "aria-label"
    ) ||
    firstText([
      "segmented-like-dislike-button-view-model like-button-view-model",
      "#top-level-buttons-computed ytd-toggle-button-renderer:first-child"
    ]) ||
    "unavailable"

  const dislikes =
    firstAttribute(
      [
        'segmented-like-dislike-button-view-model button[aria-label*="dislike" i]',
        '#top-level-buttons-computed button[aria-label*="dislike" i]'
      ],
      "aria-label"
    ) || "unavailable"

  return [
    `Video URL: ${canonicalVideoUrl(currentUrl)}`,
    `Title: ${pageTitle}`,
    `Channel: ${channel}`,
    `Likes: ${likes}`,
    `Dislikes: ${dislikes}`,
    "Transcript:"
  ].join("\n")
}

/** Below this, readable extraction is taken to have missed the page. */
const MIN_READABLE_CHARS = 50
/** The visible-text fallback's ceiling, for a page no extractor could read. */
const MAX_VISIBLE_TEXT_CHARS = 50_000

/**
 * A short page is still a page. Readability-style extractors look for an
 * article and return nothing for a status line beside a button, and the
 * handler used to reject anything under fifty characters outright — so the
 * chat model, asked about a confirmation page, told the user it could not
 * read it. When extraction comes back short, the page's own visible text is
 * used instead; only a page showing no text at all is a failure.
 */
const pageText = (doc: Document, readableText: string): string => {
  if (readableText.trim().length >= MIN_READABLE_CHARS) return readableText
  const visible = (doc.body?.innerText ?? "")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim()
    .slice(0, MAX_VISIBLE_TEXT_CHARS)
  return visible.length > readableText.trim().length ? visible : readableText
}

/** A page with nothing extractable: no text at all, as in a blank or ad frame. */
export class EmptyPageContentError extends Error {}

/**
 * The user's choice for this page. It lives with the page, so every later read
 * of it, whoever asks, gives the same text.
 */
let chosen: { page: string; whole: boolean } | undefined

/** A jump to a heading stays on the page. */
const pageAddress = (url: string): string => withoutScrollPosition(url) ?? url

/**
 * What scrolling through this page brought. A list that drops its rows no
 * longer shows them, so a follow-up question reads them from here.
 */
let harvested:
  | { page: string; shown: string; more: boolean; position: HarvestPosition }
  | undefined

/** The page still shows what was harvested, and not something newer. */
const SAME_PAGE_SHARE = 0.7

const earlierHarvest = (page: string, linkMode: "all" | "shortened") => {
  if (harvested?.page !== page) return undefined
  const now = shownText(document, linkMode)
  return shareOf(now, harvested.shown) >= SAME_PAGE_SHARE
    ? harvested
    : undefined
}

/** Reads the page now, and scrolls through it only when it holds more. */
const harvest = async (
  page: string,
  maxWaitTime: number,
  linkMode: "all" | "shortened",
  keepReading: boolean
): Promise<Harvest> => {
  const signal = AbortSignal.timeout(maxWaitTime)
  const earlier = keepReading ? earlierHarvest(page, linkMode) : undefined
  const result = await harvestPage({
    read: () => shownText(document, linkMode),
    isArticle: (text) => isArticle(document, text),
    signal,
    resume: earlier?.position
  })
  const { shown, more, position } = result
  if (!shown) {
    /** A tab in the background cannot be scrolled, but was read before. */
    const known = document.hidden ? earlierHarvest(page, linkMode) : earlier
    if (known) return { ...result, shown: known.shown, more: known.more }
  }
  harvested =
    shown && position && pageAddress(window.location.href) === page
      ? { page, shown, more, position }
      : undefined
  return result
}

/** Why a read returned no content, so callers need not parse the message. */
export type PageContentFailureReason =
  | "disabled"
  | "excluded"
  | "empty"
  | "error"
  /** The document is a PDF the viewer shows; the caller reads the file itself. */
  | "pdf"

export const handleGetPageContent = async (
  sendResponse: (response: unknown) => void,
  transcriptUrl?: string,
  alreadyScrolled = false,
  allLinks = false,
  wholePage?: boolean,
  /** Goes on down a page whose end the last read did not reach. */
  keepReading = false
): Promise<void> => {
  const tabAccessEnabled = await readSetting(TAB_ACCESS_SETTING)

  if (!tabAccessEnabled) {
    contentDebugLog("[Content Script] Tab access is disabled")
    safeSendResponse(sendResponse, {
      success: false,
      reason: "disabled" satisfies PageContentFailureReason,
      html: "Tab access is disabled by the user.",
      title: document.title || "Untitled"
    })
    return
  }

  const currentUrl = window.location.href
  contentDebugLog(`[Content Script] Processing URL: ${currentUrl}`)
  const youtubeVideoPage = isYouTubeVideoPage(currentUrl)
  const udemyLecturePage = isUdemyLecturePage(currentUrl)

  if (await isExcludedUrl(currentUrl)) {
    contentDebugLog("[Content Script] URL is excluded")
    safeSendResponse(sendResponse, {
      success: false,
      reason: "excluded" satisfies PageContentFailureReason,
      html: "This page is excluded by your settings.",
      title: document.title || "Untitled"
    })
    return
  }

  if (wholePage !== undefined)
    chosen = { page: pageAddress(currentUrl), whole: wholePage }

  if (transcriptUrl !== undefined) {
    let chapters: VideoChapter[] = []
    const transcript =
      transcriptUrl === currentUrl &&
      isVideoPage(currentUrl) &&
      location.href === currentUrl
        ? (
            await getTranscript((items) => {
              chapters = items
            })
          )?.trim()
        : undefined
    if (transcript && location.href === transcriptUrl) {
      safeSendResponse(sendResponse, { success: true, transcript, chapters })
    } else {
      safeSendResponse(sendResponse, {
        success: false,
        issue: youtubeVideoPage
          ? youtubeIssue(getYouTubeTranscriptIssue())
          : "transcript_failed"
      })
    }
    return
  }

  /**
   * The viewer's wrapper document has no text to read. Say what it is so the
   * caller fetches the file, instead of reporting an empty page.
   */
  if (document.contentType === "application/pdf") {
    safeSendResponse(sendResponse, {
      success: false,
      reason: "pdf" satisfies PageContentFailureReason,
      html: "This tab is a PDF document.",
      title: document.title || "Untitled"
    })
    return
  }

  const { effectiveConfig, hasSiteOverride } =
    await resolveActiveConfig(currentUrl)

  contentDebugLog("[Content Script] Using config:", {
    enabled: effectiveConfig.enabled,
    scrollStrategy: effectiveConfig.scrollStrategy,
    scrollDepth: `${(effectiveConfig.scrollDepth * 100).toFixed(0)}%`,
    site: hasSiteOverride ? "Custom site config" : "Global config"
  })

  if (youtubeVideoPage) {
    logger.info(
      "YouTube video page detected; extracting title and transcript only",
      "ContentScript",
      { url: currentUrl }
    )
    const pageTitle = resolvePageTitle(document, "")
    const transcript = await getTranscript()
    /** The video's own links, without those of every recommended video. */
    const links = allLinks
      ? otherPageLinks(
          document,
          "",
          document.querySelector("ytd-watch-metadata") ?? document
        )
      : ""
    const metadata = [links, extractYouTubeMetadata(currentUrl, pageTitle)]
      .filter(Boolean)
      .join("\n\n")

    if (!transcript?.trim()) {
      logger.warn("YouTube transcript extraction failed", "ContentScript", {
        url: currentUrl,
        transcriptLength: transcript?.length || 0
      })
    }

    /**
     * The model is told the specific reason in the page text, and the user
     * gets the same reason as a structured issue they can read in their own
     * language. "No transcript found" alone read as a broken read.
     */
    const issue = youtubeIssue(getYouTubeTranscriptIssue())
    sendTranscriptOnlyResponse({
      sendResponse,
      currentUrl,
      pageTitle,
      transcript,
      platform: "youtube",
      missingMessage:
        issue === "transcript_no_captions"
          ? "No transcript is available for this YouTube video: it has no captions (the uploader may have turned them off)."
          : issue === "transcript_live"
            ? "No transcript is available yet: this YouTube video is a live stream that is still on air."
            : "The transcript for this YouTube video could not be loaded.",
      missingIssue: issue,
      metadata,
      allowMissing: true
    })
    return
  }

  if (udemyLecturePage) {
    logger.info(
      "Udemy lecture page detected; trying transcript before page extraction",
      "ContentScript",
      { url: currentUrl }
    )
    const pageTitle = resolvePageTitle(document, "")
    const transcript = await getTranscript()
    /** Before the transcript, whose length would push them past a size limit. */
    const links = allLinks ? otherPageLinks(document, "") : ""
    const sent = sendTranscriptOnlyResponse({
      sendResponse,
      currentUrl,
      pageTitle,
      transcript,
      platform: "udemy",
      missingMessage: "No transcript found for this Udemy lecture.",
      ...(links ? { metadata: `${links}\n\nTranscript:` } : {})
    })

    if (sent) return

    logger.info(
      "Udemy transcript not found; falling back to regular page extraction",
      "ContentScript",
      { url: currentUrl }
    )
  }

  let extractionResult: Awaited<
    ReturnType<typeof extractContentWithLoading>
  > | null = null
  const { scrollStrategy } = effectiveConfig
  const linkMode = allLinks ? "all" : "shortened"
  const page = pageAddress(currentUrl)
  const startedAt = Date.now()
  let steps = 0
  let scrolled: Pick<Harvest, "shown" | "more"> | undefined
  if (alreadyScrolled) scrolled = earlierHarvest(page, linkMode)
  else if (effectiveConfig.enabled && scrollStrategy === "smart") {
    try {
      const result = await harvest(
        page,
        effectiveConfig.maxWaitTime,
        linkMode,
        keepReading
      )
      scrolled = result
      steps = result.steps
    } catch (error) {
      logger.warn("Could not scroll through the page", "ContentScript", {
        error
      })
    }
  } else if (effectiveConfig.enabled && scrollStrategy !== "smart") {
    contentDebugLog("[Content Script] Starting enhanced content extraction...")
    const limit = new AbortController()
    const timer = setTimeout(
      () => limit.abort(new Error("Extraction timeout")),
      effectiveConfig.maxWaitTime
    )
    try {
      extractionResult = await Promise.race([
        extractContentWithLoading(
          { ...effectiveConfig, scrollStrategy },
          limit.signal
        ),
        new Promise<never>((_, reject) =>
          limit.signal.addEventListener("abort", () =>
            reject(limit.signal.reason)
          )
        )
      ])
    } catch (error) {
      logger.warn(
        "Enhanced extraction failed, falling back to basic extraction",
        "ContentScript",
        { error }
      )
    } finally {
      clearTimeout(timer)
    }
  }

  const scraper = effectiveConfig.contentScraper || "auto"
  contentDebugLog(`[Content Script] Using scraper: ${scraper}`)

  const readable = extractReadableContent(
    document,
    scraper,
    linkMode,
    chosen?.page === page ? chosen.whole : undefined,
    scrolled?.shown
  )
  const pageTitle = resolvePageTitle(document, readable.pageTitle)

  contentDebugLog(`[Content Script] Extracted title: "${pageTitle}"`)
  contentDebugLog(
    `[Content Script] Extracted ${readable.readableText.length} chars of readable text via ${readable.selectedExtractor}`
  )

  contentDebugLog("[Content Script] Starting transcript extraction...")
  const transcript = await getTranscript()
  contentDebugLog(
    `[Content Script] Transcript extraction completed. Result: ${transcript ? `${transcript.length} chars` : "null"}`
  )

  const text = pageText(document, readable.readableText)
  const pageContent =
    (transcript ? `\n\n Transcript:\n${transcript}` : "") + text
  /** Last, so a size limit cuts these before it cuts the page. */
  const otherLinks = allLinks ? otherPageLinks(document, pageContent) : ""
  const finalContent = [pageContent, otherLinks].filter(Boolean).join("\n\n")

  if (!finalContent.trim()) {
    logger.error(
      `Extraction failed: Only ${finalContent?.length || 0} chars extracted`,
      "ContentScript"
    )
    throw new EmptyPageContentError(
      `Failed to extract meaningful content (only ${finalContent?.length || 0} chars). URL: ${currentUrl}`
    )
  }

  const extractionDebug = buildExtractionDebug({
    currentUrl,
    pageTitle,
    scraper,
    transcript,
    finalContent,
    extractionMetrics: extractionResult?.metrics ?? {
      duration: Date.now() - startedAt,
      scrollSteps: steps,
      detectedPatterns: detectPagePatterns()
    },
    selectedExtractor: readable.selectedExtractor,
    selectedReason: readable.selectedReason
  })

  ;(
    window as unknown as { __lastProviderExtractionResult?: unknown }
  ).__lastProviderExtractionResult = extractionDebug

  safeSendResponse(sendResponse, {
    success: true,
    html: finalContent,
    title: pageTitle,
    /** The fallback for a short page is all of its text. */
    ...(readable.read && text === readable.readableText
      ? { read: { ...readable.read, ...(scrolled?.more && { more: true }) } }
      : {}),
    extractionDebug
  })
}
