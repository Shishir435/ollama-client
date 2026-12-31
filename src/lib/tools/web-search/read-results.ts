import { isExcludedUrl } from "@/contents/url-filter"
import { abortableDelay } from "@/lib/abortable-delay"
import { browser } from "@/lib/browser-api"
import { chunkText } from "@/lib/embeddings/chunker"
import { rankByKeyword } from "@/lib/embeddings/keyword-index"
import { rankWithBundledModel } from "@/lib/embeddings/native/client"
import { fuseRankings, isMostlyNonLatin } from "@/lib/embeddings/rank-fusion"
import { logger } from "@/lib/logger"
import { ensurePersistenceHost } from "@/lib/persistence/client"
import { textWeight } from "@/lib/text-utils"
import { isPublicSite } from "./public-address"
import {
  RESULT_PAGE_REQUEST,
  RESULT_PAGE_TIMEOUT_MS,
  type ResultPageResponse
} from "./result-page-protocol"
import type { WebSearchResult } from "./types"

/** Pages opened for one search. About one in four refuses to be read. */
const PAGES_OPENED = 4
export const PAGES_USED = 3
/** A provider that sends this much text has read the page itself. */
const FULL_TEXT_CHARS = 1500
export const PAGE_CHARS = 1800
const PASSAGE_TOKENS = 160
/** Passages of one page the model compares with the question. */
const PASSAGES_COMPARED = 6
const COMPARE_BUDGET_MS = 1_500
const MODEL_WEIGHT = 0.6
const RANK_SOFTENING = 10
/** The host page may still be starting. */
const RETRY_DELAYS_MS = [50, 150, 400, 800]

const fetchText = async (
  url: string,
  signal: AbortSignal
): Promise<string | undefined> => {
  await ensurePersistenceHost()
  for (const delay of [...RETRY_DELAYS_MS, undefined]) {
    signal.throwIfAborted()
    const response = (await browser.runtime
      .sendMessage({ type: RESULT_PAGE_REQUEST, url })
      .catch(() => undefined)) as ResultPageResponse | undefined
    if (response?.ok) return response.text
    if (response) {
      logger.verbose("A search result could not be read", "WebSearch", {
        error: response.error
      })
      return undefined
    }
    if (delay === undefined) return undefined
    await abortableDelay(delay, signal)
  }
}

/** Never waits longer than a page may take, whatever its host does. */
const readPage = (
  url: string,
  signal?: AbortSignal
): Promise<string | undefined> => {
  const limit = AbortSignal.timeout(RESULT_PAGE_TIMEOUT_MS + 500)
  const both = signal ? AbortSignal.any([signal, limit]) : limit
  return Promise.race([
    fetchText(url, both).catch(() => undefined),
    new Promise<undefined>((resolve) => {
      if (both.aborted) resolve(undefined)
      both.addEventListener("abort", () => resolve(undefined), { once: true })
    })
  ])
}

const splitPassages = (text: string): string[] =>
  chunkText(text, {
    chunkSize: PASSAGE_TOKENS,
    chunkOverlap: 0,
    strategy: "hybrid"
  }).map((chunk) => chunk.text.trim())

/** The bundled model only knows English. */
const isEnglish = (query: string, passages: string[]): boolean =>
  !isMostlyNonLatin(query) &&
  /\b(?:the|and|with)\b/i.test(passages.join("\n").slice(0, 5000))

/** A paragraph, not a menu or a heading. */
const PROSE_WEIGHT = 150

/** The opening says what a page is about, and often has the answer itself. */
const openingOf = (passages: string[]): number =>
  passages.findIndex((passage) =>
    passage.split("\n").some((line) => textWeight(line) >= PROSE_WEIGHT)
  )

const isTable = (passage: string): boolean =>
  passage.split("\n").filter((line) => line.split("|").length > 2).length > 2

/**
 * Versions, prices and dates stand in tables, whose cells share few words with
 * a question, so neither ranking finds them. The top of one that matches at all
 * is taken along.
 */
const tableOf = (passages: string[], matches: number[]): number =>
  Math.min(...matches.filter((place) => isTable(passages[place])))

interface Candidate {
  page: number
  /** Where the passage stands on its page. */
  place: number
  text: string
}

/** The best passages of each page, in the order the page has them. */
const choosePassages = async (
  query: string,
  pages: string[][],
  signal?: AbortSignal
): Promise<string[][]> => {
  const matches = pages.map((passages) => rankByKeyword(query, passages))
  /** Taken whatever the ranking says. */
  const certain = pages.map((passages, page) =>
    [openingOf(passages), tableOf(passages, matches[page])].filter(
      (place, index, all) => passages[place] && all.indexOf(place) === index
    )
  )
  /** Best first across all pages, so a slow computer skips the weakest. */
  const candidates: Candidate[] = pages
    .flatMap((passages, page) =>
      matches[page]
        .slice(0, PASSAGES_COMPARED)
        .map((place, rank) => ({ page, place, rank, text: passages[place] }))
    )
    .sort((a, b) => a.rank - b.rank)
  const texts = candidates.map(({ text }) => text)
  let scores: number[] = []
  if (texts.length && isEnglish(query, texts))
    try {
      scores = await rankWithBundledModel(query, texts, {
        signal,
        budgetMs: COMPARE_BUDGET_MS
      })
    } catch (error) {
      signal?.throwIfAborted()
      logger.warn("Passages are ranked by their words only", "WebSearch", {
        error
      })
    }
  return pages.map((_, page) => {
    const own = candidates.flatMap((candidate, index) =>
      candidate.page === page ? [index] : []
    )
    const fused = fuseRankings(
      [
        { ranked: own, weight: 1 - MODEL_WEIGHT },
        {
          ranked: own
            .filter((index) => scores[index] !== undefined)
            .sort((a, b) => scores[b] - scores[a]),
          weight: MODEL_WEIGHT
        }
      ],
      RANK_SOFTENING
    )
    if (!own.length) return []
    const chosen: Array<Pick<Candidate, "place" | "text">> = certain[page].map(
      (place) => ({ place, text: pages[page][place] })
    )
    let room = PAGE_CHARS
    for (const { text } of chosen) room -= text.length
    for (const index of fused.keys()) {
      const { text } = candidates[index]
      if (text.length > room || certain[page].includes(candidates[index].place))
        continue
      room -= text.length
      chosen.push(candidates[index])
    }
    return chosen.sort((a, b) => a.place - b.place).map(({ text }) => text)
  })
}

/**
 * What the first results say about the question, by address. A search summary
 * is a line or two and rarely holds the answer, so the pages are opened. One
 * that refuses, takes too long or never mentions the question is left out, and
 * its summary stands. So are the user's excluded sites and local addresses.
 */
export const readResults = async (
  query: string,
  results: WebSearchResult[],
  { signal, open }: { signal?: AbortSignal; open: boolean }
): Promise<Map<string, string[]>> => {
  const allowed: WebSearchResult[] = []
  for (const result of results) {
    if (allowed.length === PAGES_OPENED) break
    const hasText = result.snippet.length >= FULL_TEXT_CHARS
    if (!hasText && !open) continue
    if (
      hasText ||
      (isPublicSite(result.url) && !(await isExcludedUrl(result.url)))
    )
      allowed.push(result)
  }
  const texts = await Promise.all(
    allowed.map(({ url, snippet }) =>
      snippet.length >= FULL_TEXT_CHARS ? snippet : readPage(url, signal)
    )
  )
  signal?.throwIfAborted()
  const passages = await choosePassages(
    query,
    texts.map((text) => (text ? splitPassages(text) : [])),
    signal
  )
  const read = new Map<string, string[]>()
  allowed.forEach(({ url }, index) => {
    if (passages[index].length && read.size < PAGES_USED)
      read.set(url, passages[index])
  })
  return read
}
