import { z } from "zod"
import { DEFAULT_SEARXNG_ENDPOINT } from "../config"
import {
  type WebSearchBackend,
  WebSearchError,
  type WebSearchProviderConfig,
  type WebSearchTimeRange,
  type WebSearchResult
} from "../types"
import {
  assertOkResponse,
  clampSearchCount,
  clampSearchPages,
  decodeSearchJson,
  collectSearchResults,
  searchResultRows,
  requireEndpoint
} from "./shared"

const OptionalString = z.string().optional().catch(undefined)
const SearxngResultSchema = z
  .object({
    title: OptionalString,
    url: OptionalString,
    content: OptionalString,
    publishedDate: OptionalString,
    engine: OptionalString,
    score: z.number().optional().catch(undefined),
    category: OptionalString
  })
  .passthrough()

const SearxngResponseSchema = z
  .object({ results: searchResultRows(SearxngResultSchema) })
  .passthrough()

const safeSearchMap = {
  off: "0",
  moderate: "1",
  strict: "2"
} as const

const buildSearchUrl = (
  config: WebSearchProviderConfig,
  query: string,
  page: number,
  safeSearch?: keyof typeof safeSearchMap,
  timeRange?: WebSearchTimeRange
) => {
  const base = new URL(config.endpoint?.trim() ?? "")
  const path = base.pathname.endsWith("/search")
    ? base.pathname
    : `${base.pathname.replace(/\/$/, "")}/search`
  base.pathname = path
  base.searchParams.set("q", query)
  base.searchParams.set("format", "json")
  base.searchParams.set("pageno", String(page))
  base.searchParams.set("safesearch", safeSearchMap[safeSearch ?? "moderate"])
  // SearXNG accepts day/week/month/year directly.
  if (timeRange) base.searchParams.set("time_range", timeRange)
  return base
}

/**
 * SearXNG serves only the formats listed under `search.formats` in its
 * settings.yml, and the stock file lists `html` alone. A request for
 * `format=json` is then refused with 403, and a proxy in front of it may hand
 * back the HTML page instead; both mean the same fix.
 */
const jsonFormatDisabled = () =>
  new WebSearchError(
    "SearXNG refused JSON results. Add json to search.formats in settings.yml and restart it. If it sits behind a login or proxy, let this extension through.",
    "settings.web_search.errors.searxng_json_disabled"
  )

const isHtmlResponse = (response: Response) =>
  /text\/html/i.test(response.headers.get("Content-Type") ?? "")

const dedupeResults = (results: WebSearchResult[]) => {
  const seen = new Set<string>()
  return results.filter((result) => {
    if (seen.has(result.url)) return false
    seen.add(result.url)
    return true
  })
}

export const searxngBackend: WebSearchBackend = {
  id: "searxng",
  labelKey: "settings.web_search.providers.searxng",
  access: "self-hosted",
  fields: ["endpoint"],
  baseUrl: DEFAULT_SEARXNG_ENDPOINT,
  supports: { safeSearch: true, timeRange: true },
  validateConfig: (config) =>
    requireEndpoint(config, "settings.web_search.errors.endpoint_required"),
  search: async (q, config, signal) => {
    const count = clampSearchCount(q.count ?? config.count)
    const pages = clampSearchPages(config.searxngPages)
    const pageNumbers = Array.from({ length: pages }, (_, i) => i + 1)

    const pageResults = await Promise.all(
      pageNumbers.map(async (page) => {
        const url = buildSearchUrl(
          config,
          q.query,
          page,
          q.safeSearch ?? config.safeSearch,
          q.timeRange
        )
        const response = await fetch(url, {
          cache: "no-store",
          signal,
          headers: { Accept: "application/json" }
        })
        if (
          response.status === 403 ||
          (response.ok && isHtmlResponse(response))
        )
          throw jsonFormatDisabled()
        await assertOkResponse(response, "SearXNG")
        const data = await decodeSearchJson(
          response,
          SearxngResponseSchema,
          "SearXNG"
        )
        return data.results
      })
    )
    const results = pageResults.flat()
    const normalized = collectSearchResults(
      results,
      results.length,
      (item) => ({
        title: item.title,
        url: item.url,
        snippet: item.content,
        publishedAt: item.publishedDate,
        source: item.engine,
        score: item.score,
        category: item.category
      })
    )
    return dedupeResults(normalized).slice(0, count)
  }
}
