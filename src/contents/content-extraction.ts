import { Readability } from "@mozilla/readability"
import Defuddle from "defuddle"
import { stripLinkAddresses } from "@/lib/link-addresses"
import { logger } from "@/lib/logger"
import { stableTitle } from "@/lib/page-identity"
import { normalizeWhitespaceForLLM } from "@/lib/text-utils"
import type { ContentExtractionConfig, PageRead } from "@/types"
import { restoreDatedOpening } from "./dated-opening"
import { htmlToText } from "./extraction-helpers"
import { type LinkMode, PageLinks, UNRENDERED_SELECTOR } from "./page-links"
import { structuredText } from "./structured-text"
import { isArticle, shareOf, shownCopy } from "./whole-page"

export type SelectedExtractor = "defuddle" | "readability" | "basic"

export interface ReadableContent {
  readableText: string
  pageTitle: string
  selectedExtractor: SelectedExtractor
  selectedReason: string
  /** How much of the page the text covers; absent when it shows none. */
  read?: PageRead
}

/** Below this, text that is not an article is a piece of the page. */
const MIN_PAGE_SHARE = 0.8
/** A page that has yet to show itself does not replace a longer text. */
const MIN_WHOLE_LENGTH = 0.5
const MIN_DEFUDDLE_FALLBACK_THRESHOLD = 100
const MIN_READABILITY_FALLBACK_THRESHOLD = 50
const MIN_BASIC_FALLBACK_THRESHOLD = 200

/**
 * A copy of the page without what it is not displaying. Readability and the
 * body-text fallback read a copy with no styles, so a closed dialog's text
 * came through as though it were on screen, and the chat model reported a
 * status it had never opened. Defuddle reads computed styles off the live
 * document and is not given this copy.
 */
const renderedCopy = (doc: Document): Document => {
  const copy = doc.cloneNode(true) as Document
  for (const element of copy.querySelectorAll(UNRENDERED_SELECTOR)) {
    element.remove()
  }
  return copy
}

/**
 * Words only, lowercased: the text read from a page carries list and table
 * marks, so `| Status | Active |` has to compare equal to "Status Active".
 */
const comparableText = (text: string | null | undefined): string =>
  ` ${(text ?? "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()} `

/**
 * Every run of `HIDDEN_RUN_WORDS` consecutive words in a hidden piece, or the
 * whole piece when it is shorter. Defuddle may keep part of a hidden
 * sentence — "Account status: Active" of "Account status: Active since
 * March" — so the whole piece need not appear for its text to have leaked.
 */
const HIDDEN_RUN_WORDS = 3
const wordRuns = (piece: string): string[] => {
  const words = comparableText(piece).trim().split(" ").filter(Boolean)
  if (words.length === 0) return []
  if (words.length <= HIDDEN_RUN_WORDS) return [` ${words.join(" ")} `]
  return words
    .slice(0, words.length - HIDDEN_RUN_WORDS + 1)
    .map(
      (_, start) =>
        ` ${words.slice(start, start + HIDDEN_RUN_WORDS).join(" ")} `
    )
}

/** Each run of text an element holds, so formatting between them cannot hide one. */
const textPieces = (node: Node): string[] =>
  node.nodeType === 3
    ? [node.textContent ?? ""]
    : [...node.childNodes].flatMap(textPieces)

/**
 * Whether Defuddle's result carries text only an unrendered element holds.
 *
 * Defuddle has to read the live document for its computed styles, so it
 * cannot be handed the rendered copy — and when a page yields under fifty
 * words it parses again with hidden-element removal off, which brings a
 * closed dialog's or a `hidden` section's text straight back. Text that the
 * rendered copy also shows is not a leak; text only a hidden element holds
 * is, and the result is dropped for the fallbacks, which read the copy.
 */
const showsUnrenderedText = (
  doc: Document,
  rendered: Document,
  extracted: string
): boolean => {
  /** An added address can repeat words that a hidden element also holds. */
  const haystack = comparableText(stripLinkAddresses(extracted))
  const shown = comparableText(rendered.body?.textContent)
  for (const element of doc.querySelectorAll(UNRENDERED_SELECTOR)) {
    for (const piece of textPieces(element)) {
      for (const run of wordRuns(piece)) {
        if (haystack.includes(run) && !shown.includes(run)) return true
      }
    }
  }
  return false
}

/** The `defuddle` entry returns HTML only; its Markdown build is 400 KB larger. */
const tryDefuddle = (
  doc: Document,
  links: PageLinks
): ReadableContent | null => {
  try {
    const defuddle = new Defuddle(doc, {
      removeExactSelectors: true
    })
    const result = defuddle.parse()
    if (!result?.content) return null

    return {
      readableText: htmlToText(restoreDatedOpening(doc, result.content), links),
      pageTitle: result.title || "",
      selectedExtractor: "defuddle",
      selectedReason: "defuddle-html"
    }
  } catch (error) {
    logger.warn("Defuddle failed", "ContentExtraction", { error })
    return null
  }
}

const tryReadability = (
  rendered: Document,
  forced: boolean,
  links: PageLinks
): ReadableContent | null => {
  try {
    const article = new Readability(
      rendered.cloneNode(true) as Document
    ).parse()
    const text = article?.content
      ? htmlToText(article.content, links)
      : normalizeWhitespaceForLLM(article?.textContent || "")
    if (!text) return null

    return {
      readableText: text,
      pageTitle: article?.title || "",
      selectedExtractor: "readability",
      selectedReason: forced ? "forced-readability" : "auto-readability-better"
    }
  } catch (error) {
    logger.error("Readability failed", "ContentExtraction", { error })
    return null
  }
}

const tryBasic = (
  rendered: Document,
  shown: string,
  links: PageLinks
): ReadableContent | null => {
  /** A page that is all menu shows nothing once menus are left out. */
  const text =
    shown.length > MIN_BASIC_FALLBACK_THRESHOLD
      ? shown
      : rendered.body
        ? structuredText(rendered.body, links)
        : ""
  if (text.length <= MIN_BASIC_FALLBACK_THRESHOLD) return null
  return {
    readableText: text,
    pageTitle: "",
    selectedExtractor: "basic",
    selectedReason: "basic-body-fallback"
  }
}

const shouldTryReadability = (
  scraper: ContentExtractionConfig["contentScraper"],
  current: ReadableContent | null
): boolean => {
  if (scraper === "readability") return true
  if (scraper !== "auto") return false
  const readableText = current?.readableText.trim()
  return !readableText || readableText.length < MIN_DEFUDDLE_FALLBACK_THRESHOLD
}

const mergeReadability = (
  current: ReadableContent | null,
  readability: ReadableContent,
  forced: boolean
): ReadableContent => {
  const useReadability =
    forced ||
    !current ||
    readability.readableText.length > current.readableText.length ||
    current.readableText.trim().length < MIN_READABILITY_FALLBACK_THRESHOLD

  if (useReadability) {
    if (!readability.pageTitle && current?.pageTitle) {
      readability.pageTitle = current.pageTitle
    }
    return readability
  }
  if (!current.pageTitle && readability.pageTitle) {
    current.pageTitle = readability.pageTitle
  }
  return current
}

const applyBasicFallback = (
  rendered: Document,
  current: ReadableContent | null,
  shown: string,
  links: PageLinks
): ReadableContent | null => {
  const hasUsefulContent =
    current?.readableText &&
    current.readableText.trim().length >= MIN_READABILITY_FALLBACK_THRESHOLD
  if (hasUsefulContent) return current

  const basic = tryBasic(rendered, shown, links)
  if (!basic) return current
  if (current?.pageTitle) basic.pageTitle = current.pageTitle
  return basic
}

/**
 * Extractors look for an article, and on a front page, a shop or a list they
 * keep one part and drop the rest. There the whole page is sent instead.
 */
const applyWholePage = (
  doc: Document,
  current: ReadableContent | null,
  shown: string,
  whole: boolean | undefined,
  scraper: ContentExtractionConfig["contentScraper"]
): ReadableContent | null => {
  if (!shown || !current) return current
  const share = shareOf(shown, current.readableText)
  const article = isArticle(doc, current.readableText)
  const takeWhole =
    whole ??
    (scraper === "auto" &&
      share < MIN_PAGE_SHARE &&
      shown.length > current.readableText.length * MIN_WHOLE_LENGTH &&
      !article)
  if (!takeWhole) {
    const percent = Math.floor(share * 100)
    /** An article behind a paywall is not on show, so no share describes it. */
    if (percent === 0 && whole === undefined) return current
    return { ...current, read: { percent, whole: false, article } }
  }
  return {
    readableText: shown,
    pageTitle: current.pageTitle,
    selectedExtractor: "basic",
    selectedReason: "whole-page",
    read: { percent: 100, whole: true }
  }
}

export const extractReadableContent = (
  doc: Document,
  scraper: ContentExtractionConfig["contentScraper"],
  linkMode: LinkMode = "shortened",
  /** The user's own choice between the whole page and its main text. */
  whole?: boolean,
  /** Text the page showed while it was scrolled, which it may have dropped. */
  harvested?: string
): ReadableContent => {
  const rendered = renderedCopy(doc)
  const links = new PageLinks(doc, linkMode)
  const shown = harvested ?? structuredText(shownCopy(doc), links)
  let current =
    scraper === "auto" || scraper === "defuddle"
      ? tryDefuddle(doc, links)
      : null
  if (current && showsUnrenderedText(doc, rendered, current.readableText))
    current = null

  if (shouldTryReadability(scraper, current)) {
    const readability = tryReadability(
      rendered,
      scraper === "readability",
      links
    )
    if (readability) {
      current = mergeReadability(
        current,
        readability,
        scraper === "readability"
      )
    }
  }

  current = applyBasicFallback(rendered, current, shown, links)
  current = applyWholePage(doc, current, shown, whole, scraper)
  return (
    current ?? {
      readableText: "",
      pageTitle: "",
      selectedExtractor: "basic",
      selectedReason: "fallback-basic"
    }
  )
}

/** All text the page shows now, menus and footer left out. */
export const shownText = (doc: Document, linkMode: LinkMode): string =>
  structuredText(shownCopy(doc), new PageLinks(doc, linkMode))

/** The page's displayed links whose address `text` does not give. */
export const otherPageLinks = (
  doc: Document,
  text: string,
  root?: ParentNode
): string => new PageLinks(doc, "all").missingFrom(text, root)

const named = (title: string | null | undefined): string => {
  const name = stableTitle(title ?? undefined)
  return name.toLowerCase().includes("untitled") ? "" : name
}

/**
 * The title the user sees on the tab. Extractors guess at which part is the
 * site's name and can keep only that, and "Show passage" finds the tab by this
 * title.
 */
export const resolvePageTitle = (
  doc: Document,
  extractorTitle: string
): string => {
  const meta = (selector: string) =>
    doc.querySelector(selector)?.getAttribute("content")
  return (
    named(doc.title) ||
    named(extractorTitle) ||
    named(meta('meta[property="og:title"]')) ||
    named(meta('meta[name="twitter:title"]')) ||
    named(meta('meta[name="title"]')) ||
    doc.title ||
    "Untitled"
  )
}
