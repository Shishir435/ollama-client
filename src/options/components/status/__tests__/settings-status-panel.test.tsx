import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import type React from "react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import SettingsStatusPanel from "../settings-status-panel"
import type { StatusCheck } from "../use-status-checks"

const mocks = vi.hoisted(() => ({
  providerModels: {} as Record<string, unknown>,
  offDevice: [] as { host: string }[],
  changed: [] as unknown[],
  testWebSearch: vi.fn(),
  webConfig: { enabled: true, provider: "searxng" } as Record<string, unknown>,
  recent: [] as unknown[],
  undo: vi.fn(),
  toast: vi.fn(),
  status: { checks: [], checking: false, attention: [] } as unknown
}))

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    i18n: { language: "en" },
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key}:${JSON.stringify(values)}` : key
  })
}))
vi.mock("@/features/model/hooks/use-provider-models", () => ({
  useProviderModels: () => mocks.providerModels
}))
vi.mock("@/features/model/components/model-menu", () => ({
  ModelMenu: ({ trigger }: { trigger: React.ReactElement }) => trigger
}))
vi.mock("@/features/privacy/hooks/use-data-destinations", () => ({
  useDataDestinations: () => ({ offDevice: mocks.offDevice, loading: false })
}))
vi.mock("@/features/settings/use-changed-settings", () => ({
  useChangedSettings: () => ({ changed: mocks.changed, loading: false })
}))
vi.mock("@/features/settings/use-recent-setting-changes", () => ({
  formatChangedAgo: () => "yesterday",
  useRecentSettingChanges: () => ({
    recent: mocks.recent,
    loading: false,
    undo: mocks.undo
  })
}))
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: mocks.toast })
}))
vi.mock("@/features/web-search/stores/web-search-config-store", () => ({
  useWebSearchConfig: () => ({ config: mocks.webConfig })
}))
vi.mock("../use-status-checks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../use-status-checks")>()),
  useStatusChecks: () => mocks.status
}))
vi.mock("@/features/web-search/lib/test-web-search", () => ({
  testWebSearch: mocks.testWebSearch
}))

const check = (
  id: StatusCheck["id"],
  tone: StatusCheck["tone"],
  tab: StatusCheck["tab"]
): StatusCheck => ({
  id,
  tone,
  title: `title-${id}`,
  detail: `detail-${id}`,
  tab
})

const status = (checks: StatusCheck[]) => ({
  checks,
  checking: false,
  attention: checks.filter((item) => item.tone === "warning")
})

const renderPanel = (checks: StatusCheck[]) => {
  const navigateTo = vi.fn()
  mocks.status = status(checks)
  render(<SettingsStatusPanel navigateTo={navigateTo} />)
  return navigateTo
}

describe("SettingsStatusPanel", () => {
  beforeEach(() => {
    mocks.providerModels = {
      models: [],
      selectedModel: "",
      selectedProviderId: "ollama",
      providerCatalogs: {},
      isLoading: false,
      refresh: vi.fn()
    }
    mocks.offDevice = []
    mocks.changed = []
    mocks.testWebSearch.mockReset()
  })

  it("summarises what needs attention and opens the page that fixes it", () => {
    const navigateTo = renderPanel([
      check("tools", "warning", "tools"),
      check("pages", "off", "privacy")
    ])
    expect(
      screen.getByText('settings.status.summary.attention:{"count":1}')
    ).toBeInTheDocument()
    expect(screen.getByText("detail-tools")).toBeInTheDocument()

    fireEvent.click(
      screen.getByRole("button", {
        name: 'settings.status.actions.open_named:{"name":"title-pages"}'
      })
    )
    expect(navigateTo).toHaveBeenCalledWith("privacy", undefined)
  })

  it("tests web search only when asked and shows the failure in place", async () => {
    mocks.testWebSearch.mockResolvedValue({
      ok: false,
      key: "settings.web_search.test.formats"
    })
    renderPanel([check("web", "success", "web")])
    expect(mocks.testWebSearch).not.toHaveBeenCalled()
    expect(screen.getByText("settings.status.summary.ok")).toBeInTheDocument()

    fireEvent.click(
      screen.getByRole("button", { name: "settings.status.actions.test" })
    )
    expect(
      await screen.findByText("settings.web_search.test.formats")
    ).toBeInTheDocument()
    expect(
      screen.getByText('settings.status.summary.attention:{"count":1}')
    ).toBeInTheDocument()
  })

  it("drops a test that was running when the search settings changed", async () => {
    let finish: (value: unknown) => void = () => undefined
    mocks.testWebSearch.mockImplementation(
      (_config: unknown, signal: AbortSignal) =>
        new Promise((resolve) => {
          finish = resolve
          signal.addEventListener("abort", () =>
            resolve({ ok: true, count: 1 })
          )
        })
    )
    mocks.status = status([check("web", "success", "web")])
    const view = render(<SettingsStatusPanel navigateTo={vi.fn()} />)
    fireEvent.click(
      screen.getByRole("button", { name: "settings.status.actions.test" })
    )
    await waitFor(() => expect(mocks.testWebSearch).toHaveBeenCalled())
    const signal = mocks.testWebSearch.mock.calls[0]?.[1] as AbortSignal

    mocks.webConfig = { enabled: true, provider: "bing" }
    view.rerender(<SettingsStatusPanel navigateTo={vi.fn()} />)
    finish({ ok: false, key: "settings.web_search.test.formats" })

    await waitFor(() => expect(signal.aborted).toBe(true))
    expect(screen.queryByText("settings.web_search.test.formats")).toBeNull()
    mocks.webConfig = { enabled: true, provider: "searxng" }
    view.rerender(<SettingsStatusPanel navigateTo={vi.fn()} />)

    const test = screen.getByRole("button", {
      name: "settings.status.actions.test"
    })
    expect(test).toBeEnabled()
    fireEvent.click(test)
    expect(mocks.testWebSearch).toHaveBeenCalledTimes(2)
  })

  it("does not show a spinner or claim readiness for an unverified model", () => {
    renderPanel([check("chat", "neutral", "models")])
    expect(screen.getByText("settings.status.summary.unverified")).toBeVisible()
    expect(screen.queryByText("settings.status.checking")).toBeNull()
    expect(screen.queryByText("settings.status.summary.ok")).toBeNull()
  })

  it("offers a download when Ollama lists only embedding models", () => {
    mocks.providerModels = {
      ...mocks.providerModels,
      models: [{ name: "nomic-embed-text", providerId: "ollama" }],
      providerCatalogs: {
        ollama: { providerName: "Ollama", state: { status: "listed" } }
      }
    }
    const navigateTo = renderPanel([check("chat", "warning", "models")])
    expect(screen.queryByText("settings.home.choose_model")).toBeNull()
    fireEvent.click(
      screen.getByRole("button", { name: "settings.model_management.download" })
    )
    expect(navigateTo).toHaveBeenCalledWith("models", "model-download")
  })

  it("offers the model picker once a chat model is listed", () => {
    mocks.providerModels = {
      ...mocks.providerModels,
      models: [{ name: "llama3.2", providerId: "ollama" }]
    }
    renderPanel([check("chat", "success", "models")])
    expect(
      screen.getByRole("button", { name: /settings\.home\.choose_model/ })
    ).toBeInTheDocument()
  })

  it("shows the selected model and its server separately from feature settings", () => {
    mocks.providerModels = {
      ...mocks.providerModels,
      selectedModel: "qwen3:8b",
      models: [{ name: "qwen3:8b", providerId: "ollama" }],
      providerCatalogs: {
        ollama: { providerName: "Home Ollama", state: { status: "listed" } }
      }
    }
    const navigateTo = renderPanel([
      check("chat", "success", "models"),
      check("files", "success", "knowledge")
    ])
    expect(screen.getByText("qwen3:8b")).toBeVisible()
    expect(screen.getByText("Home Ollama")).toBeVisible()
    expect(screen.getByText("detail-chat")).toBeVisible()
    expect(screen.getByRole("list")).not.toHaveTextContent("qwen3:8b")
    expect(
      screen.getByRole("button", { name: "settings.home.change_model" })
    ).toBeVisible()
    fireEvent.click(
      screen.getByRole("button", { name: "settings.status.actions.servers" })
    )
    expect(navigateTo).toHaveBeenCalledWith("models", "provider-picker")
    const files = screen.getByRole("button", { name: /title-files/ })
    expect(files).toHaveAccessibleDescription("detail-files")
    fireEvent.click(files)
    expect(navigateTo).toHaveBeenCalledWith("knowledge", undefined)
  })

  it("names where data goes and how many settings were changed", async () => {
    mocks.offDevice = [
      "searx.lan",
      "searx.lan",
      "a.test",
      "b.test",
      "c.test"
    ].map((host) => ({ host }))
    mocks.changed = [{}, {}]
    const navigateTo = renderPanel([check("chat", "success", "models")])
    expect(
      screen.getByText('settings.status.data.some:{"count":4}')
    ).toBeInTheDocument()
    expect(
      screen.getAllByRole("listitem").map((item) => item.textContent)
    ).toEqual(
      expect.arrayContaining([
        "searx.lan",
        "a.test",
        "b.test",
        'settings.status.data.more:{"count":1}'
      ])
    )
    expect(screen.queryByText("c.test")).toBeNull()
    fireEvent.click(
      screen.getByRole("button", { name: "settings.status.data.action" })
    )
    expect(navigateTo).toHaveBeenCalledWith("privacy")
    expect(screen.getByText(/settings.status.changed.some/)).toHaveTextContent(
      'settings.status.changed.some:{"count":2}'
    )
    fireEvent.click(
      screen.getByRole("button", { name: "settings.status.changed.action" })
    )
    await waitFor(() =>
      expect(navigateTo).toHaveBeenCalledWith("all", undefined)
    )
  })

  it("undoes a recent change, and says so when it was changed again since", async () => {
    const item = {
      change: { id: 1, at: 1, storageKey: "k", from: false, to: true },
      setting: {
        storageKey: "k",
        defaultValue: false,
        entry: { labelKey: "label.grounded" }
      }
    }
    mocks.recent = [item]
    mocks.undo.mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    renderPanel([check("chat", "success", "models")])
    const undo = screen.getByRole("button", {
      name: 'settings.history.undo_named:{"name":"label.grounded"}'
    })

    fireEvent.click(undo)
    await waitFor(() => expect(mocks.undo).toHaveBeenCalledWith(item))
    expect(mocks.toast).not.toHaveBeenCalled()

    fireEvent.click(undo)
    await waitFor(() =>
      expect(mocks.toast).toHaveBeenCalledWith({
        description: "settings.history.undo_stale"
      })
    )
    mocks.recent = []
  })
})
