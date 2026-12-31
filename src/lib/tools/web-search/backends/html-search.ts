import type { WebSearchBackend, WebSearchResult } from "../types"
import { readSearchHtml } from "./html"
import { clampSearchCount, collectSearchResults } from "./shared"

export const defineHtmlSearch = ({
  id,
  name,
  baseUrl,
  queryParam,
  languageParam,
  blockedUrl,
  noteKey,
  parse
}: {
  id: WebSearchBackend["id"]
  name: string
  baseUrl: string
  queryParam: string
  languageParam?: string
  blockedUrl: RegExp
  noteKey?: string
  parse: (html: string) => Iterable<Partial<WebSearchResult>>
}): WebSearchBackend => ({
  id,
  labelKey: `settings.web_search.providers.${id}`,
  access: "keyless",
  fields: [],
  baseUrl,
  noteKey,
  supports: { safeSearch: false, timeRange: false },
  validateConfig: () => ({ ok: true }),
  search: async (q, config, signal) => {
    const url = new URL(baseUrl)
    url.searchParams.set(queryParam, q.query)
    if (languageParam && q.lang) url.searchParams.set(languageParam, q.lang)
    const response = await fetch(url, {
      cache: "no-store",
      credentials: "omit",
      signal
    })
    const html = await readSearchHtml(response, name, blockedUrl)
    return collectSearchResults(
      parse(html),
      clampSearchCount(q.count ?? config.count),
      (result) => result
    )
  }
})
