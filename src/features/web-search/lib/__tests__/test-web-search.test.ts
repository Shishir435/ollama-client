import { describe, expect, it, vi } from "vitest"
import {
  DEFAULT_WEB_SEARCH_CONFIG,
  WebSearchError
} from "@/lib/tools/web-search"
import { testWebSearch } from "../test-web-search"

const backend = vi.hoisted(() => ({
  validateConfig: vi.fn(() => ({ ok: true })),
  search: vi.fn()
}))

vi.mock("@/lib/tools/web-search", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tools/web-search")>()),
  getWebSearchBackend: () => backend
}))

const config = { ...DEFAULT_WEB_SEARCH_CONFIG, enabled: true }

describe("testWebSearch", () => {
  it("answers with the count of a search that returned results", async () => {
    backend.search.mockResolvedValueOnce([{ title: "a" }, { title: "b" }])
    await expect(
      testWebSearch(config, new AbortController().signal)
    ).resolves.toEqual({ ok: true, count: 2 })
  })

  it("does not accept results about something else", async () => {
    backend.search.mockResolvedValueOnce(
      ["Welcome", "News", "Weather"].map((title) => ({
        title,
        url: "https://example.com",
        snippet: ""
      }))
    )
    await expect(
      testWebSearch(config, new AbortController().signal)
    ).resolves.toEqual({
      ok: false,
      key: "settings.web_search.failures.unrelated"
    })
  })

  it("does not accept a test that returned zero results", async () => {
    backend.search.mockResolvedValueOnce([])
    await expect(
      testWebSearch(config, new AbortController().signal)
    ).resolves.toEqual({ ok: false, key: "settings.web_search.test.error" })
  })

  it("turns a classified backend failure into its message key", async () => {
    backend.search.mockRejectedValueOnce(
      new WebSearchError("no json", "settings.web_search.test.formats")
    )
    await expect(
      testWebSearch(config, new AbortController().signal)
    ).resolves.toMatchObject({
      ok: false,
      key: "settings.web_search.test.formats"
    })
  })

  it("reports an invalid configuration without searching", async () => {
    backend.validateConfig.mockReturnValueOnce({
      ok: false,
      errorKey: "settings.web_search.test.missing_endpoint"
    } as never)
    backend.search.mockClear()
    await expect(
      testWebSearch(config, new AbortController().signal)
    ).resolves.toEqual({
      ok: false,
      key: "settings.web_search.test.missing_endpoint"
    })
    expect(backend.search).not.toHaveBeenCalled()
  })
})
