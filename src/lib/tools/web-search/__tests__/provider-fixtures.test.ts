import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { DEFAULT_WEB_SEARCH_CONFIG } from "../config"
import { getWebSearchBackend } from "../registry"
import type { WebSearchProviderId } from "../types"

const fixture = (file: string) =>
  readFileSync(resolve(import.meta.dirname, "fixtures", file), "utf8")

const searchBackend = (provider: WebSearchProviderId) => {
  const backend = getWebSearchBackend(provider)
  if (!backend) throw new Error(`Missing search backend ${provider}`)
  return backend
}

afterEach(() => vi.unstubAllGlobals())

describe("HTML search fixtures", () => {
  const cases = [
    {
      provider: "bing",
      queryField: "q",
      malformed:
        '<li class="b_algo"><h2><a href="https://www.bing.com/ck/a?u=bogus">Broken',
      insertBefore: '<li class="b_algo">',
      first: "https://sqlite.org/index.html",
      second: "https://sqlite.org/download.html"
    },
    {
      provider: "sogou",
      queryField: "keyword",
      malformed:
        '<a href="./tc?url=javascript%3Aalert(1)&amp;linkid=title">Broken',
      insertBefore: "<a href=",
      first: "https://www.sqlite.org/",
      second: "https://www.sqlite.net.cn/about.html"
    }
  ] as const

  it.each(cases)(
    "parses live $provider HTML after a broken entry",
    async ({
      provider,
      queryField,
      malformed,
      insertBefore,
      first,
      second
    }) => {
      const backend = searchBackend(provider)
      const body = fixture(`${provider}.html`).replace(
        insertBefore,
        malformed + insertBefore
      )
      const fetchMock = vi.fn().mockResolvedValue(new Response(body))
      vi.stubGlobal("fetch", fetchMock)
      vi.stubGlobal("DOMParser", undefined)
      const signal = new AbortController().signal

      const results = await backend.search(
        { query: "SQLite & SQL", count: 2 },
        { provider },
        signal
      )

      const [url, init] = fetchMock.mock.calls[0]
      expect(url.origin).toBe(new URL(backend.baseUrl).origin)
      expect(url.searchParams.get(queryField)).toBe("SQLite & SQL")
      expect(init).toMatchObject({ credentials: "omit", signal })
      expect(backend.validateConfig({ provider })).toEqual({ ok: true })
      expect(results.map((item) => item.url)).toEqual([first, second])
      expect(results[0]).toMatchObject({
        title: "SQLite Home Page",
        snippet: expect.stringContaining("SQLite is a C-language library")
      })
    }
  )

  it.each(cases)(
    "$provider classifies a challenge and an ordinary HTTP failure",
    async ({ provider }) => {
      const backend = searchBackend(provider)
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          new Response(
            '<html><title>Captcha</title><form id="challenge"></form></html>'
          )
        )
        .mockResolvedValueOnce(
          new Response('<form action="/captcha"></form>', {
            status: 403,
            headers: { "Content-Type": "text/html" }
          })
        )
        .mockResolvedValueOnce(new Response("", { status: 429 }))
      vi.stubGlobal("fetch", fetchMock)
      const query = { query: "SQLite" }

      await expect(backend.search(query, { provider })).rejects.toMatchObject({
        name: "WebSearchError",
        messageKey: "settings.web_search.failures.blocked"
      })
      await expect(backend.search(query, { provider })).rejects.toMatchObject({
        messageKey: "settings.web_search.failures.blocked"
      })
      await expect(backend.search(query, { provider })).rejects.toMatchObject({
        messageKey: "settings.web_search.failures.rate_limited"
      })
    }
  )

  it("keeps valid search results for a query about captchas", async () => {
    const backend = searchBackend("bing")
    const html = "<title>Captcha - Search</title>" + fixture("bing.html")
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(html)))

    await expect(
      backend.search({ query: "captcha" }, { provider: "bing" })
    ).resolves.toHaveLength(2)
  })

  it("starts with a provider that has free keys, and says where", () => {
    const backend = searchBackend(DEFAULT_WEB_SEARCH_CONFIG.provider)
    expect(backend.apiKeyUrl).toMatch(/^https:/)
  })
})

it("parses a live SearXNG response and skips malformed rows before capping", async () => {
  const backend = searchBackend("searxng")
  const payload = JSON.parse(fixture("searxng.json"))
  payload.results.unshift(null, { url: "https://sqlite.org/index.html" })
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(new Response(JSON.stringify(payload)))
  )

  const results = await backend.search(
    { query: "SQLite", count: 2 },
    { provider: "searxng", endpoint: "http://localhost:8080" }
  )

  expect(results).toMatchObject([
    {
      title: "SQLite Home Page",
      url: "https://sqlite.org/index.html",
      snippet: expect.stringContaining("SQLite is a C-language library")
    },
    {
      title: "SQLite Download Page",
      url: "https://sqlite.org/download.html",
      snippet: expect.stringContaining("See the How To Compile SQLite page")
    }
  ])
})

describe("keyed search fixtures derived from provider documentation", () => {
  const cases = [
    { provider: "brave", rows: (data) => data.web.results },
    { provider: "exa", rows: (data) => data.results },
    { provider: "firecrawl", rows: (data) => data.data.web },
    { provider: "jina", rows: (data) => data.data },
    { provider: "kagi", rows: (data) => data.data },
    { provider: "keenable", rows: (data) => data.results },
    { provider: "ollama", rows: (data) => data.results },
    { provider: "perplexity", rows: (data) => data.results },
    { provider: "serper", rows: (data) => data.organic },
    { provider: "tavily", rows: (data) => data.results }
  ] satisfies {
    provider: WebSearchProviderId
    rows: (data: any) => unknown[]
  }[]

  it.each(cases)(
    "skips invalid $provider rows before applying the result cap",
    async ({ provider, rows }) => {
      const backend = searchBackend(provider)
      const payload = JSON.parse(fixture(`${provider}.json`))
      rows(payload).unshift(
        null,
        { title: "Missing link" },
        {
          t: 0,
          title: "Invalid scheme",
          url: "javascript:alert(1)",
          link: "javascript:alert(1)",
          content: "bad"
        }
      )
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue(new Response(JSON.stringify(payload)))
      )

      const results = await backend.search(
        { query: "SQLite", count: 2 },
        { provider, apiKey: "key" }
      )

      expect(results).toMatchObject([
        {
          title: "SQLite Home Page",
          url: "https://sqlite.org/",
          snippet: "A self-contained SQL database engine."
        },
        {
          title: "SQLite Download Page",
          url: "https://sqlite.org/download.html",
          snippet: "Source code and prebuilt packages."
        }
      ])
    }
  )

  it.each([
    {
      provider: "exa",
      header: "X-API-Key",
      value: "key",
      body: {
        query: "SQLite",
        numResults: 2,
        contents: { highlights: { maxCharacters: 500 } }
      }
    },
    {
      provider: "firecrawl",
      header: "Authorization",
      value: "Bearer key",
      body: { query: "SQLite", limit: 2, tbs: "qdr:w", safe: false }
    },
    {
      provider: "jina",
      header: "Authorization",
      value: "Bearer key",
      body: { q: "SQLite", num: 2 }
    },
    {
      provider: "kagi",
      header: "Authorization",
      value: "Bot key",
      body: undefined
    },
    {
      provider: "perplexity",
      header: "Authorization",
      value: "Bearer key",
      body: { query: "SQLite", max_results: 2, search_recency_filter: "week" }
    },
    {
      provider: "serper",
      header: "X-API-KEY",
      value: "key",
      body: { q: "SQLite", num: 2 }
    }
  ] as const)(
    "$provider sends the documented query and credentials",
    async ({ provider, header, value, body }) => {
      const backend = searchBackend(provider)
      const fetchMock = vi
        .fn()
        .mockResolvedValue(new Response(fixture(`${provider}.json`)))
      vi.stubGlobal("fetch", fetchMock)
      const signal = new AbortController().signal

      await backend.search(
        { query: "SQLite", count: 2, timeRange: "week", safeSearch: "off" },
        { provider, apiKey: " key " },
        signal
      )

      const [url, init] = fetchMock.mock.calls[0]
      expect(`${url.origin}${url.pathname}`).toBe(backend.baseUrl)
      expect(init).toMatchObject({
        signal,
        credentials: "omit",
        redirect: "error"
      })
      expect(new Headers(init.headers).get(header)).toBe(value)
      expect(new Headers(init.headers).get("Accept")).toBe("application/json")
      if (body) {
        expect(init.method).toBe("POST")
        expect(JSON.parse(init.body)).toMatchObject(body)
      } else {
        expect(init.body).toBeUndefined()
        expect(url.searchParams.get("q")).toBe("SQLite")
        expect(url.searchParams.get("limit")).toBe("2")
      }
    }
  )
})
