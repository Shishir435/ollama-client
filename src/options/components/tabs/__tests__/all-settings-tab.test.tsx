import { fireEvent, render, screen } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { getSettingsEntry } from "@/features/settings/settings-registry"
import AllSettingsTab from "../all-settings-tab"

const mocks = vi.hoisted(() => ({
  changed: [] as unknown[],
  reset: vi.fn()
}))

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    i18n: { language: "en" },
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key}:${JSON.stringify(values)}` : key
  })
}))
vi.mock("@/components/settings", () => ({
  PresetPicker: () => <div>profiles</div>
}))
vi.mock("@/features/settings/use-recent-setting-changes", () => ({
  formatChangedAgo: () => "yesterday",
  useRecentSettingChanges: () => ({ recent: [], loading: false, undo: vi.fn() })
}))
vi.mock("@/features/settings/use-changed-settings", () => ({
  useChangedSettings: () => ({
    changed: mocks.changed,
    loading: false,
    reset: mocks.reset
  })
}))

describe("AllSettingsTab", () => {
  beforeEach(() => {
    mocks.changed = []
    mocks.reset.mockReset()
  })

  it("lists every page's settings and opens the one picked", () => {
    const navigateTo = vi.fn()
    render(<AllSettingsTab navigateTo={navigateTo} />)
    expect(screen.getByText("profiles")).toBeInTheDocument()
    expect(
      screen.getByRole("heading", { name: "settings.nav.pages.web" })
    ).toBeInTheDocument()

    fireEvent.click(
      screen.getByRole("button", {
        name: /^settings\.web_search\.enable\.label/
      })
    )
    expect(navigateTo).toHaveBeenCalledWith("web", "web-search-enabled")
  })

  it("narrows to a search by technical name", () => {
    render(<AllSettingsTab navigateTo={vi.fn()} />)
    fireEvent.change(
      screen.getByRole("searchbox", { name: "settings.all.search_label" }),
      { target: { value: "num_ctx" } }
    )
    expect(
      screen.getByRole("button", {
        name: /settings\.model\.parameters\.num_ctx\.label/
      })
    ).toBeInTheDocument()
    expect(
      screen.queryByRole("heading", { name: "settings.nav.pages.privacy" })
    ).toBeNull()
  })

  it("shows what changed beside its default and resets it", () => {
    const entry = getSettingsEntry("grounded-only-mode")
    const setting = {
      storageKey: "chat-grounded-only-mode",
      defaultValue: false,
      value: true,
      entry
    }
    mocks.changed = [setting]
    render(<AllSettingsTab navigateTo={vi.fn()} />)

    fireEvent.click(
      screen.getByRole("button", { name: /settings\.all\.filters\.changed/ })
    )
    expect(screen.getByText("common.toggle.on")).toBeInTheDocument()
    expect(screen.getByText("common.toggle.off")).toBeInTheDocument()

    fireEvent.click(
      screen.getByRole("button", {
        name: `settings.all.reset_named:${JSON.stringify({ name: entry?.labelKey })}`
      })
    )
    expect(mocks.reset).toHaveBeenCalledWith([setting])
  })

  it("narrows the changed rows to the search, and resets only those", () => {
    const grounded = {
      storageKey: "chat-grounded-only-mode",
      defaultValue: false,
      value: true,
      entry: getSettingsEntry("grounded-only-mode")
    }
    const chunk = {
      storageKey: "embeddings-config",
      field: "chunkSize",
      defaultValue: 1000,
      value: 1200,
      entry: getSettingsEntry("chunk-size")
    }
    mocks.changed = [grounded, chunk]
    render(<AllSettingsTab navigateTo={vi.fn()} />)
    fireEvent.click(
      screen.getByRole("button", { name: /settings\.all\.filters\.changed/ })
    )
    fireEvent.change(
      screen.getByRole("searchbox", { name: "settings.all.search_label" }),
      { target: { value: "chunk size" } }
    )

    fireEvent.click(
      screen.getByRole("button", { name: /^settings\.all\.reset_all/ })
    )
    expect(mocks.reset).toHaveBeenCalledWith([chunk])

    fireEvent.change(
      screen.getByRole("searchbox", { name: "settings.all.search_label" }),
      { target: { value: "zzxxqqvv" } }
    )
    expect(screen.getByText("settings.all.no_results")).toBeInTheDocument()
  })
})
