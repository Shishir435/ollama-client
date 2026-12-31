import { beforeEach, describe, expect, it, vi } from "vitest"
import type { WebSearchProviderConfig } from "../types"

const configState: { current: WebSearchProviderConfig } = {
  current: {
    provider: "searxng",
    enabled: false,
    endpoint: "http://localhost:8080",
    count: 5,
    safeSearch: "moderate"
  }
}

vi.mock("../config", async () => {
  const actual = await vi.importActual<typeof import("../config")>("../config")
  return {
    ...actual,
    getWebSearchConfig: vi.fn(async () => configState.current)
  }
})

const chatWebSwitch = { on: true }
vi.mock("@/application/context/chat-context-switches", () => ({
  readChatContextSwitch: vi.fn(async () => chatWebSwitch.on)
}))

const resultsState: { current: Array<Record<string, unknown>> } = {
  current: [
    {
      title: "Result",
      url: "https://example.com",
      snippet: "Snippet",
      source: "example.com"
    }
  ]
}

const lastQuery: { current: Record<string, unknown> | null } = { current: null }

vi.mock("../registry", () => ({
  getWebSearchBackend: vi.fn((id: string) => ({
    id,
    labelKey: `settings.web_search.providers.${id}`,
    fields: [],
    supports: { safeSearch: true, timeRange: id !== "ollama" },
    validateConfig: vi.fn((config: WebSearchProviderConfig) =>
      config.endpoint ? { ok: true } : { ok: false, errorKey: "missing" }
    ),
    search: vi.fn(
      async (query: Record<string, unknown>, _config, signal?: AbortSignal) => {
        lastQuery.current = query
        if (signal?.aborted) {
          throw new DOMException("Aborted", "AbortError")
        }
        return resultsState.current
      }
    )
  }))
}))

const pages: { current: Map<string, string[]> } = { current: new Map() }
vi.mock("../read-results", () => ({
  readResults: vi.fn(async () => pages.current)
}))

const offerAnotherProvider = vi.hoisted(() => vi.fn())
vi.mock("../provider-hint", () => ({ offerAnotherProvider }))

describe("web_search tool", () => {
  it("offers another provider when the results are about something else", async () => {
    offerAnotherProvider.mockClear()
    configState.current = {
      ...configState.current,
      provider: "bing",
      enabled: true
    }
    const found = resultsState.current
    const { runWebSearch } = await import("../web-search-tool")
    await runWebSearch({ query: "current facts" }, {})
    expect(offerAnotherProvider).not.toHaveBeenCalled()

    resultsState.current = [1, 2, 3].map((index) => ({
      title: "South Korean won",
      url: `https://money${index}.example/`,
      snippet: "Exchange rates"
    }))
    const result = await runWebSearch(
      { query: "football championship winner history" },
      {}
    )
    resultsState.current = found
    configState.current = { ...configState.current, provider: "searxng" }
    expect(result.isError).toBe(true)
    expect(offerAnotherProvider).toHaveBeenCalledExactlyOnceWith("bing")
  })

  it("offers another provider when this one wants payment", async () => {
    offerAnotherProvider.mockClear()
    configState.current = { ...configState.current, enabled: true }
    const { getWebSearchBackend } = await import("../registry")
    const { webSearchHttpError } = await import("../failure")
    vi.mocked(getWebSearchBackend).mockReturnValueOnce({
      ...getWebSearchBackend("ollama"),
      search: async () => {
        throw webSearchHttpError("Ollama", 402)
      }
    } as unknown as ReturnType<typeof getWebSearchBackend>)
    const { runWebSearch } = await import("../web-search-tool")
    const result = await runWebSearch({ query: "news" }, {})
    expect(result).toMatchObject({ isError: true })
    expect(result.content).toContain("another provider")
    expect(offerAnotherProvider).toHaveBeenCalledOnce()
  })

  it("puts what a page says in place of its summary, and marks its source", async () => {
    configState.current = { ...configState.current, enabled: true }
    resultsState.current = [
      { title: "A", url: "https://a.example/", snippet: "Summary A" },
      { title: "B", url: "https://b.example/", snippet: "Summary B" }
    ]
    pages.current = new Map([["https://a.example/", ["First.", "Second."]]])
    const { runWebSearch } = await import("../web-search-tool")
    const { content, sources } = await runWebSearch({ query: "q" }, {})
    pages.current = new Map()
    expect(content).toContain("From the page:\nFirst.\n…\nSecond.")
    expect(content).not.toContain("Summary A")
    expect(content).toContain("Summary B")
    expect(sources?.map(({ excerpt, read }) => [excerpt, read])).toEqual([
      ["First.", true],
      ["Second.", true],
      ["Summary B", undefined]
    ])
  })

  it("keeps results about something else from the model, and says so", async () => {
    configState.current = { ...configState.current, enabled: true }
    resultsState.current = ["won", "Won meaning", "South Korean won"].map(
      (title, i) => ({ title, url: `https://${i}.example/`, snippet: title })
    )
    const { runWebSearch } = await import("../web-search-tool")
    const { content, isError, sources } = await runWebSearch(
      { query: "who won the 2026 FIFA World Cup" },
      {}
    )
    expect(isError).toBe(true)
    expect(content).not.toContain("South Korean")
    expect(sources?.every(({ used }) => !used)).toBe(true)
  })

  it("only advertises date filters for backends that can use them", async () => {
    const { webSearchDefinition, withWebSearchExecutionPolicy } =
      await import("../web-search-tool")
    const definition = withWebSearchExecutionPolicy(webSearchDefinition, {
      provider: "ollama",
      executionSource: "client"
    })
    expect(definition.parameters.properties).not.toHaveProperty("time_range")
    expect(definition.description).toContain("does not support date filters")
    expect(webSearchDefinition.parameters.properties).toHaveProperty(
      "time_range"
    )
    const native = withWebSearchExecutionPolicy(webSearchDefinition, {
      provider: "ollama",
      executionSource: "auto"
    })
    expect(native.parameters.properties).toHaveProperty("time_range")
  })
  beforeEach(() => {
    lastQuery.current = null
    configState.current = {
      provider: "searxng",
      enabled: false,
      endpoint: "http://localhost:8080",
      count: 5,
      safeSearch: "moderate"
    }
    resultsState.current = [
      {
        title: "Result",
        url: "https://example.com",
        snippet: "Snippet",
        source: "example.com"
      }
    ]
  })

  it("is absent from the source when disabled", async () => {
    const { createWebSearchToolSource } =
      await import("../web-search-tool-source")
    await expect(createWebSearchToolSource().listTools()).resolves.toEqual([])
  })

  it("is listed when config is enabled and valid", async () => {
    configState.current.enabled = true
    const { createWebSearchToolSource } =
      await import("../web-search-tool-source")
    const tools = await createWebSearchToolSource().listTools()
    expect(tools.map((tool) => tool.name)).toEqual(["web_search"])
  })

  it("is listed while configured and refused for a chat that switched it off", async () => {
    configState.current.enabled = true
    chatWebSwitch.on = false
    const { createWebSearchToolSource } =
      await import("../web-search-tool-source")
    const source = createWebSearchToolSource()
    expect((await source.listTools()).map((tool) => tool.name)).toEqual([
      "web_search"
    ])
    const result = await source.callTool(
      "web_search",
      { query: "news" },
      { sessionId: "chat-1" }
    )
    expect(result.isError).toBe(true)
    expect(lastQuery.current).toBeNull()
    chatWebSwitch.on = true
  })

  it("lists native intent without requiring a client backend", async () => {
    configState.current = {
      provider: "brave",
      enabled: true,
      executionSource: "native",
      nativeMode: "live"
    }
    const { createWebSearchToolSource } =
      await import("../web-search-tool-source")

    await expect(createWebSearchToolSource().listTools()).resolves.toHaveLength(
      1
    )
  })

  it("returns normalized content with sources", async () => {
    configState.current.enabled = true
    const { runWebSearch } = await import("../web-search-tool")
    const result = await runWebSearch({ query: "current facts" }, {})
    expect(result.isError).toBeUndefined()
    expect(result.content).toContain("Web search results")
    expect(result.content).toContain("Cite source URLs you use")
    expect(result.content).toContain("https://example.com")
    expect(result.sources).toEqual([
      {
        id: "web-0",
        title: "Result",
        url: "https://example.com",
        excerpt: "Snippet",
        source: "example.com",
        used: true
      }
    ])
  })

  it("discloses an unsupported date filter when automatic search falls back to Ollama", async () => {
    configState.current = {
      ...configState.current,
      provider: "ollama",
      enabled: true,
      executionSource: "auto"
    }
    const { runWebSearch } = await import("../web-search-tool")
    const result = await runWebSearch(
      { query: "current facts", time_range: "day" },
      {}
    )
    expect(result.isError).toBeUndefined()
    expect(result.content).toContain("these results are not date-filtered")
    expect(result.content.length).toBeLessThanOrEqual(6000)
  })

  it("fails closed when native-only intent reaches the client executor", async () => {
    configState.current.enabled = true
    configState.current.executionSource = "native"
    const { runWebSearch } = await import("../web-search-tool")

    await expect(runWebSearch({ query: "private query" }, {})).resolves.toEqual(
      expect.objectContaining({ isError: true })
    )
    expect(lastQuery.current).toBeNull()
  })

  it("marks results beyond the cap as unused and only sends the cap to the model", async () => {
    configState.current.enabled = true
    configState.current.count = 2
    resultsState.current = Array.from({ length: 5 }, (_, i) => ({
      title: `Result ${i + 1}`,
      url: `https://example.com/${i + 1}`,
      snippet: `Snippet ${i + 1}`,
      source: "example.com"
    }))
    const { runWebSearch } = await import("../web-search-tool")
    const result = await runWebSearch({ query: "facts" }, {})

    // All five surface in sources; only the first two are flagged used.
    expect(result.sources).toHaveLength(5)
    expect(result.sources?.filter((s) => s.used)).toHaveLength(2)
    expect(result.sources?.map((s) => s.used)).toEqual([
      true,
      true,
      false,
      false,
      false
    ])
    // The model-facing content lists only the used slice.
    expect(result.content).toContain("Result 1")
    expect(result.content).toContain("Result 2")
    expect(result.content).not.toContain("Result 3")
  })

  it("dedupes equivalent URLs before choosing used and unused sources", async () => {
    configState.current.enabled = true
    configState.current.count = 2
    resultsState.current = [
      {
        title: "Tracked",
        url: "https://www.example.com/page/?utm_source=x&b=2&a=1#section",
        snippet: "Short",
        source: "engine-a",
        score: 0.2
      },
      {
        title: "Canonical",
        url: "https://example.com/page?a=1&b=2",
        snippet: "Longer canonical snippet",
        source: "engine-b",
        score: 0.9
      },
      {
        title: "Other",
        url: "https://other.example/item",
        snippet: "Other snippet"
      }
    ]
    const { runWebSearch } = await import("../web-search-tool")
    const result = await runWebSearch({ query: "facts" }, {})

    expect(result.sources).toHaveLength(2)
    expect(result.sources?.[0]).toMatchObject({
      id: "web-0",
      title: "Tracked",
      url: "https://www.example.com/page/?utm_source=x&b=2&a=1#section",
      excerpt: "Longer canonical snippet",
      source: "engine-a",
      score: 0.9,
      used: true
    })
    expect(result.content.match(/example\.com\/page/g)).toHaveLength(1)
  })

  it("passes a valid time_range through to the backend and ignores invalid ones", async () => {
    configState.current.enabled = true
    const { runWebSearch } = await import("../web-search-tool")

    await runWebSearch({ query: "latest news", time_range: "week" }, {})
    expect(lastQuery.current?.timeRange).toBe("week")

    await runWebSearch({ query: "latest news", time_range: "decade" }, {})
    expect(lastQuery.current?.timeRange).toBeUndefined()
  })

  it("returns an error when query is missing", async () => {
    const { runWebSearch } = await import("../web-search-tool")
    const result = await runWebSearch({}, {})
    expect(result.isError).toBe(true)
    expect(result.content).toContain("non-empty")
  })

  it("returns an error when count cannot be parsed", async () => {
    const { runWebSearch } = await import("../web-search-tool")
    const result = await runWebSearch({ query: "x", count: "many" }, {})
    expect(result).toEqual({
      content: "web_search 'count' must be a number.",
      isError: true
    })
  })

  it("turns aborts into an error result", async () => {
    configState.current.enabled = true
    const controller = new AbortController()
    controller.abort()
    const { runWebSearch } = await import("../web-search-tool")
    const result = await runWebSearch(
      { query: "cancel" },
      { signal: controller.signal }
    )
    expect(result).toEqual({
      content: "Web search was cancelled.",
      isError: true
    })
  })

  it("defaults SearXNG endpoint to localhost", async () => {
    const { normalizeWebSearchConfig } = await import("../config")
    expect(
      normalizeWebSearchConfig({
        provider: "searxng",
        endpoint: ""
      }).endpoint
    ).toBe("http://localhost:8080")
  })

  it("clamps SearXNG pages and result count", async () => {
    const { normalizeWebSearchConfig } = await import("../config")
    expect(
      normalizeWebSearchConfig({
        provider: "searxng",
        count: 99,
        searxngPages: 99
      })
    ).toMatchObject({
      count: 10,
      searxngPages: 3
    })
  })
})
