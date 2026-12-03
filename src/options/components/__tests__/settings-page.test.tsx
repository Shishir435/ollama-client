import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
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
vi.mock("@/components/performance-warning", () => ({
  PerformanceWarning: () => <div>performance</div>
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
      <button type="button" data-settings-focus-id="temperature">
        temperature control
      </button>
    </SettingsLevelGate>
  )
}))
vi.mock("@/features/model/components/provider-settings", () => ({
  ProviderSettings: () => (
    <div>
      <div data-settings-focus-id="provider-base-url">providers</div>
      <div data-settings-focus-id="provider-picker">provider picker</div>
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
  })

  afterEach(() => {
    useUnsavedChangesStore.getState().clear()
    window.history.replaceState({}, "", "/")
  })

  it("opens Home with a provider setup action when no chat models are available", async () => {
    render(<SettingsPage />)

    const setup = await screen.findByRole("button", {
      name: "settings.home.set_up_provider"
    })
    expect(window.location.search).toBe("")
    expect(screen.getByRole("tab", { selected: true })).toHaveTextContent(
      "settings.home.nav"
    )

    fireEvent.click(setup)
    await screen.findByText("provider picker")
    const params = new URLSearchParams(window.location.search)
    expect(params.get("tab")).toBe("models")
    expect(params.get("focus")).toBe("provider-picker")
  })

  it("offers a model download when Ollama answers with only embedding models", async () => {
    useProviderModels.mockReturnValue({
      ...noModels,
      models: [{ name: "nomic-embed-text", providerId: "ollama" }],
      providerCatalogs: {
        ollama: { providerName: "Ollama", state: { status: "listed" } }
      }
    })
    render(<SettingsPage />)
    const download = await screen.findByRole("button", {
      name: "settings.model_management.download"
    })
    expect(screen.queryByText("settings.home.choose_model")).toBeNull()
    fireEvent.click(download)
    expect(new URLSearchParams(window.location.search).get("focus")).toBe(
      "model-download"
    )
  })

  it("offers model selection when a catalog is ready and no model is selected", async () => {
    useProviderModels.mockReturnValue({
      ...noModels,
      models: [{ name: "llama3.2", providerId: "ollama" }]
    })
    render(<SettingsPage />)
    expect(
      await screen.findByRole("button", { name: "settings.home.choose_model" })
    ).toBeInTheDocument()
  })

  it("shows the selected model and its exact provider when model names collide", async () => {
    useProviderModels.mockReturnValue({
      ...noModels,
      models: [
        { name: "llama3.2", providerId: "ollama", providerName: "Ollama" },
        { name: "llama3.2", providerId: "custom:lab", providerName: "Lab" }
      ],
      selectedModel: "llama3.2",
      selectedModelRef: { modelId: "llama3.2", providerId: "custom:lab" },
      selectedProviderId: "custom:lab",
      selectedProviderKnown: true
    })
    render(<SettingsPage />)

    expect(await screen.findByText("llama3.2")).toBeInTheDocument()
    expect(screen.getByText("Lab")).toBeInTheDocument()
    expect(screen.queryByText("Ollama")).toBeNull()
    expect(
      screen.getByRole("button", { name: "settings.home.change_model" })
    ).toBeInTheDocument()
  })

  it("keeps shortcuts available during a provider error", async () => {
    useProviderModels.mockReturnValue({
      ...noModels,
      providersKnown: false,
      error: "Catalog unavailable"
    })
    render(<SettingsPage />)

    expect(
      await screen.findByText("model.provider_status.error")
    ).toBeInTheDocument()
    expect(window.location.search).toBe("")
    fireEvent.click(
      screen.getByRole("button", { name: "settings.home.manage_context" })
    )
    expect(await screen.findByText("context")).toBeInTheDocument()
  })

  it("returns Home on Back and restores the backup anchor on Forward", async () => {
    render(<SettingsPage />)
    fireEvent.click(
      await screen.findByRole("button", { name: "settings.home.chat_backup" })
    )
    expect(
      await screen.findByTestId("backup-controls", undefined, {
        timeout: 3_000
      })
    ).toBeInTheDocument()
    expect(new URLSearchParams(window.location.search).get("focus")).toBe(
      "privacy-section-backup"
    )

    act(() => window.history.back())
    expect(
      await screen.findByText("settings.home.chat_model")
    ).toBeInTheDocument()
    expect(window.location.search).toBe("")

    act(() => window.history.forward())
    expect(
      await screen.findByTestId("backup-controls", undefined, {
        timeout: 3_000
      })
    ).toBeInTheDocument()
    expect(
      screen.getByRole("tab", { name: "settings.tabs.reset" })
    ).toHaveAttribute("aria-selected", "true")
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
  })

  it("focuses settings search with Ctrl+K", () => {
    render(<SettingsPage />)
    const searches = screen.getAllByRole("combobox")

    fireEvent.keyDown(window, { key: "k", ctrlKey: true })

    expect(searches.some((search) => search === document.activeElement)).toBe(
      true
    )
  })

  it("renders mobile search before mobile navigation", () => {
    render(<SettingsPage />)

    const mobileSearch = screen.getAllByRole("combobox")[1]
    const nav = screen.getAllByRole("navigation", {
      name: "settings.nav_label"
    })[1]

    expect(
      mobileSearch.compareDocumentPosition(nav) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
  })

  it("renders one disclosure control in the main column", () => {
    window.history.replaceState({}, "", "/?tab=general")
    render(<SettingsPage />)

    const header = document.querySelector("header")
    const main = document.querySelector("main")

    expect(header).not.toBeNull()
    expect(main).not.toBeNull()
    expect(
      within(main as HTMLElement).getByRole("tablist", {
        name: "settings.disclosure.title"
      })
    ).toBeInTheDocument()
    expect(within(header as HTMLElement).queryByRole("tablist")).toBeNull()
    expect(
      document.querySelectorAll(
        '[data-settings-focus-id="settings-disclosure-level"]'
      )
    ).toHaveLength(1)
  })

  it("gives the mobile tab strip tab semantics and the panel its label", () => {
    render(<SettingsPage />)

    const tabs = screen.getByRole("tablist", { name: "settings.nav_label" })
    const selected = within(tabs).getByRole("tab", { selected: true })
    expect(selected).toHaveAttribute("aria-controls", "settings-tabpanel")
    expect(screen.getByRole("tabpanel")).toHaveAttribute(
      "aria-labelledby",
      selected.id
    )
  })

  it("asks before leaving a tab that holds an unsaved draft", async () => {
    window.history.replaceState({}, "", "/?tab=general")
    render(<SettingsPage />)
    act(() => useUnsavedChangesStore.getState().setDirty("providers", true))

    fireEvent.click(
      screen.getAllByRole("button", { name: "settings.tabs.context" })[0]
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
    const search = screen.getAllByRole("combobox")[0]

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
    fireEvent.change(screen.getAllByRole("combobox")[0], {
      target: { value: "temperature" }
    })
    fireEvent.click(screen.getByRole("option", { name: /temperature/ }))

    const control = await screen.findByRole("button", {
      name: "temperature control"
    })
    await waitFor(() => expect(control).toHaveFocus())
    expect(
      screen.getByRole("tab", { name: "settings.disclosure.levels.basic" })
    ).toHaveAttribute("aria-selected", "true")

    fireEvent.click(
      screen.getByRole("button", { name: "settings.tabs.models" })
    )
    expect(screen.queryByText("temperature control")).toBeNull()
    expect(new URLSearchParams(window.location.search).has("focus")).toBe(false)
    expect(setPlasmoStoredValue).not.toHaveBeenCalledWith(
      STORAGE_KEYS.UI.SETTINGS_LEVEL,
      expect.anything()
    )
  })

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
    expect(
      screen.getByRole("tab", { name: "settings.disclosure.levels.basic" })
    ).toHaveAttribute("aria-selected", "true")
  })

  it("holds browser Back while a draft is unsaved", async () => {
    render(<SettingsPage />)
    fireEvent.click(
      screen.getByRole("button", { name: "settings.tabs.models" })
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
    expect(
      await screen.findByText("settings.home.chat_model")
    ).toBeInTheDocument()
    expect(window.location.search).toBe("")
  })

  it("shows power-only settings when the Power tab is selected", async () => {
    window.history.replaceState({}, "", "/?tab=general")
    render(<SettingsPage />)

    const powerSummary = "settings.more_section.title"
    expect(screen.queryByText(powerSummary)).toBeNull()

    fireEvent.click(
      screen.getByRole("tab", {
        name: "settings.disclosure.levels.power"
      })
    )

    expect(await screen.findByText(powerSummary)).toBeInTheDocument()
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

    const advancedTab = screen.getByRole("tab", {
      name: "settings.disclosure.levels.advanced"
    })
    fireEvent.click(advancedTab)
    resolveStoredLevel("basic")

    await waitFor(() => {
      expect(advancedTab).toHaveAttribute("aria-selected", "true")
    })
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
      screen.getByRole("tab", {
        name: "settings.disclosure.levels.basic"
      })
    ).toHaveAttribute("aria-selected", "true")
    expect(screen.getByText("speech")).toBeInTheDocument()

    resolveStoredLevel("advanced")

    await waitFor(() => {
      expect(
        screen.getByRole("tab", {
          name: "settings.disclosure.levels.advanced"
        })
      ).toHaveAttribute("aria-selected", "true")
    })
    expect(setPlasmoStoredValue).not.toHaveBeenCalledWith(
      STORAGE_KEYS.UI.SETTINGS_LEVEL,
      "power"
    )
  })
})
