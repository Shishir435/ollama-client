import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { SettingsCard } from "@/components/settings/settings-card"
import { SettingsLevelGate } from "@/components/settings/settings-disclosure"
import { PROVIDER_SELECTED_EVENT } from "@/features/model/hooks/use-provider-settings-state"
import { useUnsavedChangesStore } from "@/features/settings/stores/unsaved-changes-store"
import { STORAGE_KEYS } from "@/lib/constants"
import {
  getPlasmoStoredValue,
  setPlasmoStoredValue
} from "@/lib/plasmo-global-storage"
import { SettingsPage } from "../settings-page"

const { useProviderModels } = vi.hoisted(() => ({
  useProviderModels: vi.fn()
}))

vi.mock("@/features/model/hooks/use-provider-models", () => ({
  useProviderModels
}))

const modelControls = vi.hoisted(() => ({ showProviderPicker: true }))
const statusChecks = vi.hoisted(() => ({ attention: [] as unknown[] }))
vi.mock("../status/status-attention-probe", async () => {
  const { useEffect } = await import("react")
  return {
    default: ({ onAttention }: { onAttention: (count: number) => void }) => {
      useEffect(() => onAttention(statusChecks.attention.length), [onAttention])
      return null
    }
  }
})
vi.mock("../status/settings-status-panel", () => ({
  default: ({
    navigateTo
  }: {
    navigateTo: (tab: string, focusId?: string) => void
  }) => (
    <div>
      <p>status panel</p>
      <button
        type="button"
        onClick={() => navigateTo("models", "provider-picker")}>
        open providers
      </button>
      <button
        type="button"
        onClick={() => navigateTo("privacy", "privacy-section-backup")}>
        open backup
      </button>
    </div>
  )
}))
vi.mock("@/features/privacy/components/data-destinations-card", () => ({
  DataDestinationsCard: () => null
}))

vi.mock("@/features/model/components/model-menu", () => ({
  ModelMenu: ({ trigger }: { trigger: React.ReactElement }) => trigger
}))

vi.mock("react-i18next", () => ({
  Trans: () => null,
  useTranslation: () => ({ i18n: { language: "en" }, t: (key: string) => key })
}))

vi.mock("@/components/language-selector", () => ({
  LanguageSelector: () => <div>language</div>
}))
vi.mock("@/components/social-handles", () => ({
  SocialHandles: () => <div>social handles</div>
}))
vi.mock("@/components/social-link-button", () => ({
  SocialLinkButton: () => <a href="https://example.com">social</a>
}))
vi.mock("@/components/theme-toggle", () => ({
  ThemeToggle: () => <button type="button">theme</button>
}))
vi.mock("@/features/chat/components/chat-display-settings", () => ({
  ChatDisplaySettings: () => <div>chat display</div>
}))
vi.mock("@/features/chat/components/speech-settings", () => ({
  SpeechSettings: () => <div>speech</div>
}))
vi.mock("@/features/context/components/context-settings", () => ({
  ContextSettings: () => <div>context</div>
}))
vi.mock("@/features/knowledge/components/data-migration-settings", () => ({
  DataMigrationSettings: () => <div data-testid="backup-controls" />
}))
vi.mock("@/features/permissions/components/permissions-panel", () => ({
  PermissionsPanel: () => null
}))
vi.mock(
  "@/features/permissions/components/restore-sessions-limit-settings",
  () => ({
    RestoreSessionsLimitSettings: () => null
  })
)
vi.mock("@/features/privacy/components/export-privacy-settings", () => ({
  ExportPrivacySettings: () => null
}))
vi.mock("@/features/privacy/components/privacy-data-inventory", () => ({
  PrivacyDataInventory: () => null
}))
vi.mock("@/features/model/components/embedding-settings", () => ({
  EmbeddingSettings: () => <div>embeddings</div>
}))
vi.mock("@/features/model/components/model-management-card", () => ({
  ModelManagementCard: () => <div>model management</div>
}))
vi.mock("@/features/model/components/model-settings-form", () => ({
  ModelSettingsForm: () => (
    <SettingsLevelGate settingId="temperature">
      <SettingsCard title="parameters" description="sampling">
        <button type="button" data-settings-focus-id="temperature">
          temperature control
        </button>
      </SettingsCard>
    </SettingsLevelGate>
  )
}))
vi.mock("@/features/model/components/provider-settings", () => ({
  ProviderSettings: () => (
    <div>
      <div data-settings-focus-id="provider-base-url">providers</div>
      {modelControls.showProviderPicker && (
        <div data-settings-focus-id="provider-picker">provider picker</div>
      )}
    </div>
  )
}))
vi.mock("@/features/prompt/components/prompt-template-manager", () => ({
  PromptTemplateManager: () => <div>prompts</div>
}))
vi.mock("@/options/components/guides", () => ({
  Guides: () => <div>guides</div>
}))
vi.mock("@/options/components/reset-storage", () => ({
  ResetStorage: () => <div>reset</div>
}))
vi.mock("@/options/components/shortcuts-settings", () => ({
  ShortcutsSettings: () => <div>shortcuts</div>
}))

describe("SettingsPage", () => {
  const noModels = {
    models: [],
    selectedModel: "",
    selectedModelRef: null,
    selectedProviderId: "ollama",
    selectedProviderKnown: false,
    providerCatalogs: {},
    providersKnown: true,
    isLoading: false,
    error: null
  }

  beforeEach(() => {
    useProviderModels.mockReturnValue(noModels)
    modelControls.showProviderPicker = true
  })

  afterEach(() => {
    useUnsavedChangesStore.getState().clear()
    window.history.replaceState({}, "", "/")
  })

  it("opens the only page access switch from the privacy summary", async () => {
    window.history.replaceState({}, "", "/?tab=privacy&focus=permissions-host")
    render(<SettingsPage />)
    const access = await screen.findByRole("button", {
      name: /settings.presets.fields.tab_access/
    })
    expect(document.getElementById("browser-tab-access")).toBeNull()
    fireEvent.click(access)
    const control = await screen.findByRole("switch", {
      name: "settings.presets.fields.tab_access"
    })
    await waitFor(() => expect(control).toHaveFocus())
    fireEvent.click(
      screen.getByRole("button", { name: "settings.permissions.host.title" })
    )
    fireEvent.click(
      await screen.findByRole("button", { name: /model.exclude_urls.title/ })
    )
    await waitFor(() =>
      expect(document.getElementById("exclude-url")).toHaveFocus()
    )
  })

  it("expands and focuses toolbar actions from a search link", async () => {
    window.history.replaceState(
      {},
      "",
      "/?tab=browser&focus=selection-actions-list"
    )
    render(<SettingsPage />)
    const list = await screen.findByRole("group", {
      name: "settings.content_extraction.selection_actions_list.description"
    })
    await waitFor(() =>
      expect(within(list).getAllByRole("checkbox")[0]).toHaveFocus()
    )
  })

  it("keeps old links to page-only answers on the new Browser page", async () => {
    window.history.replaceState(
      {},
      "",
      "/?tab=knowledge&focus=grounded-only-mode"
    )
    render(<SettingsPage />)
    const toggle = await screen.findByRole("switch", {
      name: "settings.grounding_mode.label"
    })
    await waitFor(() => expect(toggle).toHaveFocus())
  })

  it("still opens All settings directly", async () => {
    window.history.replaceState({}, "", "/?tab=all")
    render(<SettingsPage />)
    expect(
      await screen.findByRole("searchbox", {
        name: "settings.all.search_label"
      })
    ).toBeInTheDocument()
  })

  it("opens Status by default and links into a page", async () => {
    render(<SettingsPage />)

    expect(await screen.findByText("status panel")).toBeInTheDocument()
    expect(window.location.search).toBe("")
    expect(screen.getByRole("button", { current: "page" })).toHaveTextContent(
      "settings.status.nav"
    )

    fireEvent.click(screen.getByRole("button", { name: "open providers" }))
    await screen.findByText("provider picker")
    const params = new URLSearchParams(window.location.search)
    expect(params.get("tab")).toBe("models")
    expect(params.get("focus")).toBe("provider-picker")
  })

  it("marks Status in the sidebar while a check needs attention", async () => {
    statusChecks.attention = [{ id: "web" }]
    try {
      render(<SettingsPage />)
      expect(
        (await screen.findAllByText("settings.status.summary.attention")).length
      ).toBeGreaterThan(0)
    } finally {
      statusChecks.attention = []
    }
  })

  it("keeps the Status warning in view under the narrow picker", async () => {
    statusChecks.attention = [{ id: "web" }]
    window.history.replaceState({}, "", "/?tab=models")
    try {
      render(<SettingsPage />)
      const warning = await screen.findByRole("button", {
        name: "settings.status.nav · settings.status.summary.attention"
      })
      fireEvent.click(warning)
      expect(
        screen.getByRole("combobox", { name: "settings.nav_label" })
      ).toHaveValue("home")
      expect(
        screen.queryByRole("button", {
          name: "settings.status.nav · settings.status.summary.attention"
        })
      ).toBeNull()
    } finally {
      statusChecks.attention = []
    }
  })

  it("shows the Experimental badge in the narrow picker", () => {
    render(<SettingsPage />)
    expect(
      screen.getByRole("option", {
        name: "settings.nav.pages.tools · settings.experimental_badge"
      })
    ).toHaveTextContent(
      "settings.nav.pages.tools · settings.experimental_badge"
    )
  })

  it("gives web search, tools and all settings their own pages", async () => {
    render(<SettingsPage />)
    for (const key of ["web", "tools", "all"]) {
      expect(
        screen.getAllByRole("button", {
          name: new RegExp(`^settings\\.nav\\.pages\\.${key}`)
        }).length
      ).toBeGreaterThan(0)
    }
  })

  it("returns Home on Back and restores the backup anchor on Forward", async () => {
    render(<SettingsPage />)
    fireEvent.click(await screen.findByRole("button", { name: "open backup" }))
    expect(
      await screen.findByTestId("backup-controls", undefined, {
        timeout: 3_000
      })
    ).toBeInTheDocument()
    expect(new URLSearchParams(window.location.search).get("focus")).toBe(
      "privacy-section-backup"
    )

    act(() => window.history.back())
    expect(await screen.findByText("status panel")).toBeInTheDocument()
    expect(window.location.search).toBe("")

    act(() => window.history.forward())
    expect(
      await screen.findByTestId("backup-controls", undefined, {
        timeout: 3_000
      })
    ).toBeInTheDocument()
    expect(
      screen.getByRole("button", { name: "settings.nav.pages.privacy" })
    ).toHaveAttribute("aria-current", "page")
  })

  it("keeps a tab named by the URL even with no provider", async () => {
    window.history.replaceState({}, "", "/?tab=privacy")

    render(<SettingsPage />)

    await screen.findByText("reset", undefined, { timeout: 10_000 })
    expect(useProviderModels).not.toHaveBeenCalled()
    expect(new URLSearchParams(window.location.search).get("tab")).toBe(
      "privacy"
    )
  })

  it("resolves a legacy tab name to its current tab", () => {
    window.history.replaceState({}, "", "/?tab=model-behavior")

    render(<SettingsPage />)

    expect(new URLSearchParams(window.location.search).get("tab")).toBe(
      "models"
    )
  })

  it("retains the provider on a legacy connection deep link", async () => {
    window.history.replaceState(
      {},
      "",
      "/?tab=providers&focus=provider-settings&provider=custom%3Alab"
    )
    render(<SettingsPage />)

    await screen.findByText("provider picker")
    const params = new URLSearchParams(window.location.search)
    expect(params.get("tab")).toBe("models")
    expect(params.get("focus")).toBe("provider-picker")
    expect(params.get("provider")).toBe("custom:lab")
  })

  it("moves the provider in the URL to the one picked, without remounting", async () => {
    window.history.replaceState(
      {},
      "",
      "/?tab=models&focus=provider-picker&provider=custom%3Alab"
    )
    render(<SettingsPage />)
    const picker = await screen.findByText("provider picker")

    act(() => {
      window.dispatchEvent(
        new CustomEvent(PROVIDER_SELECTED_EVENT, { detail: "ollama" })
      )
    })

    const params = new URLSearchParams(window.location.search)
    expect(params.get("provider")).toBe("ollama")
    expect(params.has("focus")).toBe(false)
    expect(screen.getByText("provider picker")).toBe(picker)

    /** Back returns to the provider picked before. */
    act(() => window.history.back())
    await waitFor(() =>
      expect(new URLSearchParams(window.location.search).get("provider")).toBe(
        "custom:lab"
      )
    )
  })

  it("uses one search for the header and Ctrl+K at every width", () => {
    render(<SettingsPage />)
    const search = screen.getByRole("combobox", {
      name: "settings.search.placeholder"
    })
    fireEvent.keyDown(window, { key: "k", ctrlKey: true })
    expect(search).toHaveFocus()
    expect(search.closest("header")).not.toBeNull()
  })

  it("puts the one disclosure switch on General, not in the header", () => {
    window.history.replaceState({}, "", "/?tab=general")
    render(<SettingsPage />)

    const header = document.querySelector("header")
    const main = document.querySelector("main")

    expect(header).not.toBeNull()
    expect(main).not.toBeNull()
    expect(
      within(main as HTMLElement).getByRole("switch", {
        name: "settings.disclosure.switch_label"
      })
    ).toBeInTheDocument()
    expect(within(header as HTMLElement).queryByRole("switch")).toBeNull()
    expect(
      document.querySelectorAll(
        '[data-settings-focus-id="settings-disclosure-level"]'
      )
    ).toHaveLength(1)
  })

  it("keeps the narrow picker, sidebar and URL on the same page", async () => {
    render(<SettingsPage />)
    const picker = screen.getByRole("combobox", { name: "settings.nav_label" })
    expect(picker).toHaveValue("home")
    fireEvent.change(picker, { target: { value: "browser" } })
    expect(screen.getByRole("button", { current: "page" })).toHaveTextContent(
      "settings.nav.pages.browser"
    )
    expect(window.location.search).toBe("?tab=browser")
    act(() => window.history.back())
    await waitFor(() => expect(picker).toHaveValue("home"))
  })

  it("asks before leaving a tab that holds an unsaved draft", async () => {
    window.history.replaceState({}, "", "/?tab=general")
    render(<SettingsPage />)
    act(() => useUnsavedChangesStore.getState().setDirty("providers", true))

    fireEvent.click(
      screen.getAllByRole("button", { name: "settings.nav.pages.knowledge" })[0]
    )
    expect(
      await screen.findByText("settings.unsaved_guard.title")
    ).toBeInTheDocument()
    expect(new URLSearchParams(window.location.search).get("tab")).toBe(
      "general"
    )

    fireEvent.click(
      screen.getByRole("button", { name: "settings.unsaved_guard.discard" })
    )
    await waitFor(() =>
      expect(new URLSearchParams(window.location.search).get("tab")).toBe(
        "knowledge"
      )
    )
    act(() => useUnsavedChangesStore.getState().clear())
  })

  it("warns before the page closes while a draft is unsaved", () => {
    render(<SettingsPage />)
    act(() => useUnsavedChangesStore.getState().setDirty("providers", true))

    const event = new Event("beforeunload", { cancelable: true })
    window.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
    act(() => useUnsavedChangesStore.getState().clear())
  })

  it("leaves Ctrl+K to an editable field outside the search", () => {
    render(<SettingsPage />)
    const field = document.createElement("textarea")
    document.body.appendChild(field)
    field.focus()

    const event = new KeyboardEvent("keydown", {
      key: "k",
      ctrlKey: true,
      bubbles: true,
      cancelable: true
    })
    field.dispatchEvent(event)

    expect(event.defaultPrevented).toBe(false)
    field.remove()
  })

  it("writes the selected record focus id into the URL", () => {
    render(<SettingsPage />)
    const search = screen.getByRole("combobox", {
      name: "settings.search.placeholder"
    })

    fireEvent.change(search, { target: { value: "base url" } })
    const result = screen.getByRole("option", {
      name: /^settings\.providers\.base_url/
    })
    fireEvent.click(result)

    const params = new URLSearchParams(window.location.search)
    expect(params.get("tab")).toBe("models")
    expect(params.get("focus")).toBe("provider-base-url")
  })

  it("temporarily reveals a searched advanced setting without writing the level", async () => {
    window.history.replaceState({}, "", "/?tab=models")
    render(<SettingsPage />)
    expect(screen.queryByText("temperature control")).toBeNull()
    fireEvent.change(
      screen.getByRole("combobox", { name: "settings.search.placeholder" }),
      {
        target: { value: "temperature" }
      }
    )
    fireEvent.click(screen.getByRole("option", { name: /temperature/ }))

    const control = await screen.findByRole("button", {
      name: "temperature control"
    })
    await waitFor(() => expect(control).toHaveFocus())

    fireEvent.click(
      screen.getByRole("button", { name: "settings.nav.pages.models" })
    )
    expect(screen.queryByText("temperature control")).toBeNull()
    expect(new URLSearchParams(window.location.search).has("focus")).toBe(false)
    expect(setPlasmoStoredValue).not.toHaveBeenCalledWith(
      STORAGE_KEYS.UI.SETTINGS_LEVEL,
      expect.anything()
    )
  })

  it.each([false, true])(
    "handles a focus target mounting after 3 seconds (navigated away: %s)",
    async (navigated) => {
      modelControls.showProviderPicker = false
      window.history.replaceState({}, "", "/?tab=models")
      render(<SettingsPage />)
      await screen.findByText("providers")

      vi.useFakeTimers()
      try {
        window.history.pushState({}, "", "/?tab=models&focus=provider-picker")
        fireEvent(window, new PopStateEvent("popstate"))
        act(() => vi.advanceTimersByTime(3000))
      } finally {
        vi.useRealTimers()
      }

      if (navigated) {
        fireEvent.click(
          screen.getByRole("button", { name: "settings.nav.pages.general" })
        )
        await screen.findByText("language")
      }

      const row = document.createElement("div")
      row.dataset.settingsFocus = "true"
      row.dataset.settingsFocusId = "provider-picker"
      const target = document.createElement("button")
      target.id = "provider-picker"
      row.appendChild(target)
      const scroll = vi.spyOn(row, "scrollIntoView")
      const loading = document.createElement("div")
      loading.setAttribute("aria-busy", "true")
      screen.getByRole("main").append(loading, row)
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(scroll).not.toHaveBeenCalled()
      loading.removeAttribute("aria-busy")

      if (navigated) {
        await new Promise((resolve) => setTimeout(resolve, 0))
        expect(scroll).not.toHaveBeenCalled()
        expect(target).not.toHaveFocus()
      } else {
        await waitFor(() => expect(target).toHaveFocus())
        expect(scroll).toHaveBeenCalledWith(
          expect.objectContaining({ block: "center" })
        )
        expect(row).toHaveClass("ring-primary")
      }
    }
  )

  it("temporarily opens the timeout group for a direct link with a stale tab", async () => {
    window.history.replaceState({}, "", "/?tab=general&focus=mutation-timeout")
    render(<SettingsPage />)

    await waitFor(() =>
      expect(
        document.querySelector('[data-settings-focus-id="mutation-timeout"]')
      ).toBeInTheDocument()
    )
    expect(new URLSearchParams(window.location.search).get("tab")).toBe(
      "browser"
    )
    expect(setPlasmoStoredValue).not.toHaveBeenCalledWith(
      STORAGE_KEYS.UI.SETTINGS_LEVEL,
      expect.anything()
    )
  })

  it("holds browser Back while a draft is unsaved", async () => {
    render(<SettingsPage />)
    fireEvent.click(
      screen.getByRole("button", { name: "settings.nav.pages.models" })
    )
    await screen.findByText("providers")
    act(() => useUnsavedChangesStore.getState().setDirty("providers", true))

    act(() => window.history.back())
    expect(
      await screen.findByText("settings.unsaved_guard.title")
    ).toBeInTheDocument()
    expect(new URLSearchParams(window.location.search).get("tab")).toBe(
      "models"
    )

    fireEvent.click(
      screen.getByRole("button", { name: "settings.unsaved_guard.stay" })
    )
    await waitFor(() =>
      expect(screen.queryByText("settings.unsaved_guard.title")).toBeNull()
    )
    expect(screen.getByText("providers")).toBeInTheDocument()

    act(() => window.history.back())
    expect(
      await screen.findByText("settings.unsaved_guard.title")
    ).toBeInTheDocument()
    fireEvent.click(
      screen.getByRole("button", { name: "settings.unsaved_guard.discard" })
    )
    expect(await screen.findByText("status panel")).toBeInTheDocument()
    expect(window.location.search).toBe("")
  })

  it("unfolds speech and shortcuts when Always show every option is on", async () => {
    window.history.replaceState({}, "", "/?tab=general")
    const getStored = vi.mocked(getPlasmoStoredValue)
    getStored.mockImplementation(async (key) =>
      key === STORAGE_KEYS.UI.SETTINGS_LEVEL ? ("advanced" as never) : undefined
    )
    try {
      render(<SettingsPage />)
      expect(await screen.findByText("speech")).toBeInTheDocument()
      expect(screen.getByText("shortcuts")).toBeInTheDocument()
    } finally {
      getStored.mockResolvedValue(undefined)
    }
  })

  it("stores Always show every option from the General switch", async () => {
    window.history.replaceState({}, "", "/?tab=general")
    render(<SettingsPage />)

    fireEvent.click(
      screen.getByRole("switch", { name: "settings.disclosure.switch_label" })
    )

    await waitFor(() =>
      expect(setPlasmoStoredValue).toHaveBeenCalledWith(
        STORAGE_KEYS.UI.SETTINGS_LEVEL,
        "advanced"
      )
    )
  })

  it("does not let a late storage read undo a user selection", async () => {
    window.history.replaceState({}, "", "/?tab=general")
    let resolveStoredLevel: (value: "basic") => void = () => undefined
    vi.mocked(getPlasmoStoredValue).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveStoredLevel = resolve
      })
    )

    render(<SettingsPage />)

    const toggle = screen.getByRole("switch", {
      name: "settings.disclosure.switch_label"
    })
    fireEvent.click(toggle)
    resolveStoredLevel("basic")

    await waitFor(() => {
      expect(toggle).toBeChecked()
    })
  })

  it("reads the old middle level as advanced options switched on", async () => {
    window.history.replaceState({}, "", "/?tab=models")
    vi.mocked(getPlasmoStoredValue).mockResolvedValueOnce("power")
    render(<SettingsPage />)
    expect(await screen.findByText("temperature control")).toBeInTheDocument()
  })

  it("applies the stored level independently of a deep link", async () => {
    let resolveStoredLevel: (value: "advanced") => void = () => undefined
    vi.mocked(getPlasmoStoredValue).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveStoredLevel = resolve
      })
    )
    window.history.replaceState({}, "", "/?tab=general&focus=voice-selection")

    render(<SettingsPage />)

    expect(
      screen.getByRole("switch", { name: "settings.disclosure.switch_label" })
    ).not.toBeChecked()
    expect(screen.getByText("speech")).toBeInTheDocument()

    resolveStoredLevel("advanced")

    await waitFor(() => {
      expect(
        screen.getByRole("switch", {
          name: "settings.disclosure.switch_label"
        })
      ).toBeChecked()
    })
    expect(setPlasmoStoredValue).not.toHaveBeenCalledWith(
      STORAGE_KEYS.UI.SETTINGS_LEVEL,
      "power"
    )
  })
})
