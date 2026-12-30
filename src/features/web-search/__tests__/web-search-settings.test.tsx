import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import {
  getWebSearchBackend,
  WebSearchError,
  type WebSearchProviderConfig
} from "@/lib/tools/web-search"
import { WebSearchSettings } from "../components/web-search-settings"

const toast = vi.hoisted(() => vi.fn())
let config: WebSearchProviderConfig
const updateConfig = vi.fn((updates: Partial<WebSearchProviderConfig>) => {
  config = { ...config, ...updates }
})

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key}:${JSON.stringify(values)}` : key
  })
}))

vi.mock("@/hooks/use-toast", () => ({
  toast,
  useToast: () => ({ toast })
}))

vi.mock("../stores/web-search-config-store", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useWebSearchConfig: () => ({ config, updateConfig })
}))

describe("WebSearchSettings", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    config = {
      provider: "searxng",
      enabled: false,
      endpoint: "http://localhost:8080",
      count: 5,
      safeSearch: "moderate"
    }
  })

  it("groups the picker by access with a keyless default", async () => {
    config = { provider: "bing", enabled: false }
    render(<WebSearchSettings />)

    const trigger = screen.getByLabelText("settings.web_search.provider.label")
    expect(trigger).toHaveTextContent("settings.web_search.providers.bing")
    expect(
      screen.queryByLabelText("settings.web_search.api_key.label")
    ).not.toBeInTheDocument()
    fireEvent.click(trigger)

    expect(
      await screen.findByText("settings.web_search.access.keyless")
    ).toBeInTheDocument()
    expect(
      screen.getByText("settings.web_search.access.self_hosted")
    ).toBeInTheDocument()
    expect(
      screen.getByText("settings.web_search.access.api_key")
    ).toBeInTheDocument()
    expect(screen.getAllByRole("option")).toHaveLength(13)
  })

  it("can recover the saved key after clearing replacement text", () => {
    config = { ...config, provider: "brave", apiKey: "original-secret" }
    const { rerender, container } = render(<WebSearchSettings />)
    fireEvent.click(
      screen.getByRole("button", { name: "settings.secret_key.replace" })
    )
    fireEvent.change(container.querySelector("input[type=password]")!, {
      target: { value: "replacement" }
    })
    rerender(<WebSearchSettings />)
    fireEvent.change(container.querySelector("input[type=password]")!, {
      target: { value: "" }
    })
    rerender(<WebSearchSettings />)
    fireEvent.click(
      screen.getByRole("button", { name: "settings.secret_key.cancel" })
    )
    expect(updateConfig).toHaveBeenLastCalledWith({ apiKey: "original-secret" })
    rerender(<WebSearchSettings />)
    expect(screen.getByText("settings.secret_key.saved")).toBeInTheDocument()
  })

  it("renders SearXNG endpoint config when selected", () => {
    render(<WebSearchSettings />)

    expect(
      screen.getByLabelText("settings.web_search.endpoint.label")
    ).toHaveAttribute("type", "url")
    expect(
      screen.queryByLabelText("settings.web_search.api_key.label")
    ).not.toBeInTheDocument()
    expect(
      screen.queryByText("https://api.search.brave.com/res/v1/web/search")
    ).not.toBeInTheDocument()
    expect(
      screen.getByText("settings.web_search.searxng_pages.label")
    ).toBeInTheDocument()
  })

  it("masks API keys for key-based providers", () => {
    config = {
      provider: "brave",
      enabled: true,
      apiKey: "secret",
      count: 5,
      safeSearch: "moderate"
    }

    render(<WebSearchSettings />)

    expect(screen.getByText("settings.secret_key.saved")).toBeInTheDocument()
    fireEvent.click(screen.getByText("settings.secret_key.replace"))
    expect(
      screen.getByLabelText("settings.web_search.api_key.label")
    ).toHaveAttribute("type", "password")
    fireEvent.click(screen.getByLabelText("settings.secret_key.show"))
    expect(
      screen.getByLabelText("settings.web_search.api_key.label")
    ).toHaveAttribute("type", "text")
    expect(
      screen.queryByLabelText("settings.web_search.endpoint.label")
    ).not.toBeInTheDocument()
    expect(
      screen.getByText("https://api.search.brave.com/res/v1/web/search")
    ).toBeInTheDocument()
    expect(
      screen.queryByText("settings.web_search.searxng_pages.label")
    ).not.toBeInTheDocument()
  })

  it("offers Ollama search with a masked key and explains unsupported filters", () => {
    config = { provider: "ollama", enabled: true, apiKey: "secret" }
    render(<WebSearchSettings />)
    expect(screen.getByText("settings.secret_key.saved")).toBeInTheDocument()
    fireEvent.click(screen.getByText("settings.secret_key.replace"))
    expect(
      screen.getByLabelText("settings.web_search.api_key.label")
    ).toHaveAttribute("type", "password")
    fireEvent.click(screen.getByLabelText("settings.secret_key.show"))
    expect(
      screen.getByLabelText("settings.web_search.api_key.label")
    ).toHaveAttribute("type", "text")
    expect(
      screen.getByText("https://ollama.com/api/web_search")
    ).toBeInTheDocument()
    expect(
      screen.getByText("settings.web_search.ollama_description")
    ).toBeInTheDocument()
    expect(
      screen.queryByLabelText("settings.web_search.safe_search.label")
    ).not.toBeInTheDocument()
    expect(
      screen.queryByLabelText("settings.web_search.endpoint.label")
    ).not.toBeInTheDocument()
  })

  it("persists enable toggle updates", () => {
    render(<WebSearchSettings />)

    fireEvent.click(
      screen.getByRole("switch", {
        name: "settings.web_search.enable.label"
      })
    )

    expect(updateConfig).toHaveBeenCalledWith({ enabled: true })
  })

  it("shows the execution source and client privacy disclosure", () => {
    render(<WebSearchSettings />)

    expect(
      screen.getByLabelText("settings.web_search.execution_source.label")
    ).toHaveTextContent("settings.web_search.execution_source.client")
    expect(
      screen.getByText("settings.web_search.privacy.client")
    ).toBeInTheDocument()
    expect(
      screen.queryByLabelText("settings.web_search.native_mode.label")
    ).not.toBeInTheDocument()
  })

  it("shows native freshness and disclosure for native-only search", () => {
    config.executionSource = "native"
    config.nativeMode = "live"
    render(<WebSearchSettings />)

    expect(
      screen.getByLabelText("settings.web_search.native_mode.label")
    ).toHaveTextContent("settings.web_search.native_mode.live")
    expect(
      screen.getByText("settings.web_search.privacy.native")
    ).toBeInTheDocument()
    expect(
      screen.queryByLabelText("settings.web_search.provider.label")
    ).not.toBeInTheDocument()
  })

  it("shows friendly provider and safety labels while selects are closed", () => {
    render(<WebSearchSettings />)

    expect(
      screen.getByLabelText("settings.web_search.provider.label")
    ).toHaveTextContent("settings.web_search.providers.searxng")
    expect(
      screen.getByLabelText("settings.web_search.safe_search.label")
    ).toHaveTextContent("settings.web_search.safe_search.moderate")
  })

  it("validates config before test search", async () => {
    config = {
      provider: "brave",
      enabled: true,
      count: 5,
      safeSearch: "moderate"
    }

    render(<WebSearchSettings />)
    fireEvent.click(
      screen.getByRole("button", {
        name: "settings.web_search.test.button"
      })
    )

    await waitFor(() => {
      expect(
        screen.getByText("settings.web_search.test.error_title")
      ).toBeInTheDocument()
    })
  })

  it("shows why a test search failed", async () => {
    config = { ...config, enabled: true }
    const backend = getWebSearchBackend("searxng")
    if (!backend) throw new Error("missing searxng backend")
    const search = vi
      .spyOn(backend, "search")
      .mockRejectedValueOnce(
        new WebSearchError(
          "json disabled",
          "settings.web_search.errors.searxng_json_disabled"
        )
      )

    render(<WebSearchSettings />)
    fireEvent.click(
      screen.getByRole("button", {
        name: "settings.web_search.test.button"
      })
    )

    await waitFor(() => {
      expect(
        screen.getByText("settings.web_search.errors.searxng_json_disabled")
      ).toBeInTheDocument()
    })
    search.mockRestore()
  })

  it("falls back to the generic message for an unknown failure", async () => {
    config = { ...config, enabled: true }
    const backend = getWebSearchBackend("searxng")
    if (!backend) throw new Error("missing searxng backend")
    const search = vi
      .spyOn(backend, "search")
      .mockRejectedValueOnce(new Error("boom"))

    render(<WebSearchSettings />)
    fireEvent.click(
      screen.getByRole("button", {
        name: "settings.web_search.test.button"
      })
    )

    await waitFor(() => {
      expect(
        screen.getByText("settings.web_search.test.error")
      ).toBeInTheDocument()
    })
    search.mockRestore()
  })

  const runTest = () =>
    fireEvent.click(
      screen.getByRole("button", { name: "settings.web_search.test.button" })
    )
  const searxng = () => {
    const backend = getWebSearchBackend("searxng")
    if (!backend) throw new Error("missing searxng backend")
    return backend
  }

  it("turns web search on by itself once a test returns results", async () => {
    const search = vi
      .spyOn(searxng(), "search")
      .mockResolvedValueOnce([
        { title: "A result", url: "https://example.com", snippet: "" }
      ])

    render(<WebSearchSettings />)
    runTest()

    await waitFor(() =>
      expect(updateConfig).toHaveBeenCalledWith({ enabled: true })
    )
    expect(
      await screen.findByText("settings.web_search.test.success_title")
    ).toBeInTheDocument()
    search.mockRestore()
  })

  it("discards a test that succeeds after the endpoint was edited", async () => {
    let finish!: (
      results: { title: string; url: string; snippet: string }[]
    ) => void
    let testSignal: AbortSignal | undefined
    const search = vi
      .spyOn(searxng(), "search")
      .mockImplementationOnce((_request, _config, signal) => {
        testSignal = signal
        return new Promise((resolve) => {
          finish = resolve
        })
      })

    const { rerender } = render(<WebSearchSettings />)
    runTest()
    expect(
      screen.getByRole("button", { name: "settings.web_search.test.button" })
    ).toBeDisabled()

    fireEvent.change(
      screen.getByLabelText("settings.web_search.endpoint.label"),
      { target: { value: "http://untested:9999" } }
    )
    rerender(<WebSearchSettings />)
    expect(testSignal?.aborted).toBe(true)
    expect(
      screen.getByRole("button", { name: "settings.web_search.test.button" })
    ).toBeEnabled()

    finish([{ title: "A result", url: "https://example.com", snippet: "" }])
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(updateConfig).not.toHaveBeenCalledWith({ enabled: true })
    expect(config.enabled).toBe(false)
    expect(
      screen.queryByText("settings.web_search.test.success_title")
    ).toBeNull()
    search.mockRestore()
  })

  it("discards a test whose settings another page changed meanwhile", async () => {
    let finish!: (
      results: { title: string; url: string; snippet: string }[]
    ) => void
    let testSignal: AbortSignal | undefined
    const search = vi
      .spyOn(searxng(), "search")
      .mockImplementationOnce((_request, _config, signal) => {
        testSignal = signal
        return new Promise((resolve) => {
          finish = resolve
        })
      })

    const { rerender } = render(<WebSearchSettings />)
    runTest()

    // The storage watcher delivers a write made elsewhere.
    config = { ...config, endpoint: "http://untested:9999" }
    rerender(<WebSearchSettings />)
    expect(testSignal?.aborted).toBe(true)

    finish([{ title: "A result", url: "https://example.com", snippet: "" }])
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(updateConfig).not.toHaveBeenCalledWith({ enabled: true })
    expect(
      screen.queryByText("settings.web_search.test.success_title")
    ).toBeNull()
    search.mockRestore()
  })

  it("does not report enabling search that was turned on meanwhile", async () => {
    let finish!: (
      results: { title: string; url: string; snippet: string }[]
    ) => void
    const search = vi.spyOn(searxng(), "search").mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        })
    )

    const { rerender } = render(<WebSearchSettings />)
    runTest()
    config = { ...config, enabled: true }
    rerender(<WebSearchSettings />)

    finish([{ title: "A result", url: "https://example.com", snippet: "" }])
    expect(
      await screen.findByText("settings.web_search.test.success_title")
    ).toBeInTheDocument()
    expect(updateConfig).not.toHaveBeenCalledWith({ enabled: true })
    search.mockRestore()
  })

  it("leaves web search off when the test fails", async () => {
    const search = vi
      .spyOn(searxng(), "search")
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))

    render(<WebSearchSettings />)
    runTest()

    await screen.findByText("settings.web_search.failures.searxng_unreachable")
    expect(updateConfig).not.toHaveBeenCalled()
    search.mockRestore()
  })

  it.each([
    [new TypeError("Failed to fetch"), "failures.searxng_unreachable"],
    [
      Object.assign(new Error("slow"), { name: "TimeoutError" }),
      "failures.timeout"
    ],
    [
      new WebSearchError(
        "SearXNG search failed with HTTP 503",
        "settings.web_search.failures.http",
        { status: 503 }
      ),
      "failures.http"
    ]
  ])("names the specific fix for %s", async (error, key) => {
    config = { ...config, enabled: true }
    const search = vi.spyOn(searxng(), "search").mockRejectedValueOnce(error)

    render(<WebSearchSettings />)
    runTest()

    await waitFor(() =>
      expect(
        screen.getByText(new RegExp(`settings\\.web_search\\.${key}`))
      ).toBeInTheDocument()
    )
    // The title no longer repeats as the body.
    expect(
      screen.queryByText("settings.web_search.test.error")
    ).not.toBeInTheDocument()
    search.mockRestore()
  })
})
