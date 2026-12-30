import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { createRef } from "react"
import type React from "react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { ContextSettingsMenu } from "@/features/chat/components/chat-input/context-settings-menu"
import { chatInputStore } from "@/features/chat/stores/chat-input-store"

const mocks = vi.hoisted(() => ({
  setUseRag: vi.fn(),
  setTabAccess: vi.fn(),
  setGroundedOnlyMode: vi.fn(),
  setSelectedTabIds: vi.fn(),
  refreshSelectedTabContents: vi.fn(),
  refreshTabs: vi.fn(),
  updateWebSearchConfig: vi.fn(),
  setWebSearchActive: vi.fn(),
  webSearchActive: true,
  tabAccessAllowed: true,
  webSearchEnabled: true,
  webSearchKey: "key",
  toolFallback: false,
  toolCalling: true,
  openSettingsFocus: vi.fn(),
  selectedTabIds: ["7"] as string[],
  perSiteProfiles: { profiles: [] as unknown[] }
}))

/*
 * The context sheet holds the chat instruction, which reads the session store.
 * Without this, mounting the sheet reaches SQLite through the persistence
 * client and the test logs an unhandled rejection it never asked for.
 */
vi.mock("@/features/sessions/stores/chat-session-store", () => ({
  chatSessionStore: { getState: () => ({ currentSessionId: null }) },
  useChatSessions: () => ({
    currentSessionId: undefined,
    sessions: [],
    setSessionSystemPrompt: vi.fn()
  })
}))

vi.mock("@/features/settings/open-settings-focus", () => ({
  openSettingsFocus: mocks.openSettingsFocus
}))

vi.mock("@/features/model/hooks/use-provider-models", () => ({
  useProviderModels: () => ({ selectedProviderBaseUrl: "" })
}))

vi.mock("@/hooks/use-setting", () => ({
  useSetting: vi.fn((descriptor: { key: string; defaultValue: unknown }) => {
    if (descriptor.key === "chat-grounded-only-mode") {
      return [false, mocks.setGroundedOnlyMode]
    }
    if (descriptor.key === "browser-per-site-profiles") {
      return [mocks.perSiteProfiles, vi.fn()]
    }
    return [descriptor.defaultValue, vi.fn()]
  })
}))

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (
      key: string,
      values?: { count?: number; ready?: number; selected?: number }
    ) =>
      ({
        "tabs.context": "More",
        "chat.context.button_label": `More: ${values?.count ?? 0}`,
        "chat.context.button_tooltip":
          "More options: tabs, files, web search and more",
        "chat.context.rows.tabs": "Page & tab context",
        "tabs.select.search_placeholder": "Search tabs...",
        "tabs.select.refresh_now": "Refresh context now",
        "tabs.select.view_content": "View extracted content",
        "tabs.inspector.untitled": "Untitled",
        "tabs.inspector.no_content": "(No extracted content yet)",
        "tabs.inspector.chars": `${values?.count ?? 0} chars`,
        "chat.context.rows.knowledge": "Search uploaded files",
        "chat.context.rows.web": "Web search",
        "tabs.select.ready": `${values?.ready ?? 0}/${values?.selected ?? 0} selected tabs ready`,
        "tabs.select.select_all": "Select all",
        "tabs.select.clear_selection": "Clear selection",
        "chat.context.none": "No extra context",
        "chat.context.page": "Page",
        "chat.context.tabs": `${values?.count ?? 0} tabs`,
        "chat.context.files": `${values?.count ?? 0} files`,
        "chat.context.knowledge": "Knowledge",
        "chat.context.web": "Web",
        "settings.grounding_mode.label":
          "Answer only from selected page context",
        "settings.permissions.title": "Permissions & privacy"
      })[key] ?? key
  })
}))

vi.mock("@/components/ui/scroll-area", () => ({
  ScrollArea: ({ children, className }: React.ComponentProps<"div">) => (
    <div className={className}>{children}</div>
  )
}))

vi.mock("@/features/tabs/hooks/use-open-tab", () => ({
  useOpenTabs: () => ({
    tabs: [
      {
        id: 7,
        title: "Current page",
        url: "https://example.com"
      },
      {
        id: 9,
        title: "Private page",
        url: "https://example.com/private"
      },
      {
        id: 8,
        title: "Chrome internals",
        url: "chrome://extensions"
      }
    ],
    refreshTabs: mocks.refreshTabs
  })
}))

vi.mock("@/features/tabs/hooks/use-tab-contents", () => ({
  useTabContents: () => ({
    tabContents: {
      7: {
        title: "Current page",
        html: "Extracted text from current page"
      },
      9: {
        title: "Private page",
        html: "Private extracted text"
      }
    },
    refreshSelectedTabContents: mocks.refreshSelectedTabContents
  })
}))

vi.mock("@/features/tabs/hooks/use-tab-status-map", () => ({
  useTabStatusMap: () => () => ({
    loading: false,
    error: null,
    data: {}
  })
}))

vi.mock("@/features/model/hooks/use-selected-model-capabilities", () => ({
  useSelectedModelCapabilities: () => ({
    capabilities: { toolCalling: mocks.toolCalling, vision: false },
    isResolving: false
  })
}))

vi.mock("@/features/model/hooks/use-tool-fallback-enabled", () => ({
  useToolFallbackEnabled: () => mocks.toolFallback
}))
vi.mock("@/features/web-search/components/web-search-setup-dialog", () => ({
  default: () => <p>setup dialog</p>
}))
vi.mock("@/features/web-search/stores/web-search-config-store", () => ({
  useWebSearchConfig: () => ({
    config: {
      provider: "tavily",
      apiKey: mocks.webSearchKey,
      enabled: mocks.webSearchEnabled
    },
    updateConfig: mocks.updateWebSearchConfig
  })
}))

vi.mock("@/features/chat/hooks/use-chat-context-switch", () => ({
  useChatContextSwitch: (key: string) =>
    key === "web"
      ? [mocks.webSearchActive, mocks.setWebSearchActive, true]
      : key === "knowledge"
        ? [true, mocks.setUseRag, true]
        : [mocks.tabAccessAllowed, mocks.setTabAccess, mocks.tabAccessAllowed]
}))

vi.mock("@/features/tabs/stores/selected-tabs-store", () => ({
  useSelectedTabs: () => ({
    selectedTabIds: mocks.selectedTabIds,
    setSelectedTabIds: mocks.setSelectedTabIds
  }),
  useSelectedTabsStore: {
    getState: () => ({
      selectedTabIds: mocks.selectedTabIds,
      setSelectedTabIds: mocks.setSelectedTabIds
    })
  }
}))

describe("ContextSettingsMenu", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.selectedTabIds = ["7"]
    mocks.perSiteProfiles = { profiles: [] }
    mocks.webSearchEnabled = true
    mocks.webSearchKey = "key"
    mocks.toolFallback = false
    mocks.toolCalling = true
  })

  it("shows a badge only when the next message carries something", () => {
    mocks.selectedTabIds = []
    const { unmount } = render(<ContextSettingsMenu />)
    expect(
      screen.getByRole("button", { name: /^More options:/ })
    ).toHaveTextContent("")
    unmount()

    mocks.selectedTabIds = ["7"]
    render(<ContextSettingsMenu />)
    expect(screen.getByRole("button", { name: "More: 1" })).toHaveTextContent(
      "1"
    )
  })

  it("counts a staged page once when its tab is selected too", () => {
    const page = { id: "7", title: "Current page", content: "text" }
    chatInputStore.setState({ stagedSummaryPage: page as never })
    const { unmount } = render(<ContextSettingsMenu />)
    expect(screen.getByRole("button", { name: "More: 1" })).toBeInTheDocument()
    unmount()

    chatInputStore.setState({
      stagedSummaryPage: { ...page, id: "9" } as never
    })
    render(<ContextSettingsMenu />)
    expect(screen.getByRole("button", { name: "More: 2" })).toBeInTheDocument()
    act(() => chatInputStore.setState({ stagedSummaryPage: undefined }))
  })

  it("keeps controls searchable and opens page preview in bounded dialog", () => {
    render(<ContextSettingsMenu />)

    fireEvent.click(
      screen.getByRole("button", { name: /^More(: \d| options:)/ })
    )

    // One stable label per row; the switch carries the on/off state.
    expect(screen.getByText("Page & tab context")).toBeInTheDocument()
    expect(screen.getByText("Search uploaded files")).toBeInTheDocument()
    expect(screen.getByText("Web search")).toBeInTheDocument()
    // The context summary is the sheet's subtitle now, not a labelled card in
    // the main view — so it also survives into the sub-views.
    expect(screen.getByText("1 tabs")).toBeInTheDocument()
    expect(
      screen.getByRole("button", { name: "Page & tab context" })
    ).toHaveAttribute("aria-pressed", "true")
    expect(
      screen.getByRole("button", {
        name: "Answer only from selected page context"
      })
    ).toHaveAttribute("aria-pressed", "false")
    // Permissions opens another sheet, so it is a navigation row rather than a
    // toggle sharing the switch stack above it.
    expect(
      screen.getByRole("button", { name: /Permissions & privacy/ })
    ).toBeInTheDocument()
    expect(
      screen.getByText("Answer only from selected page context")
    ).toBeInTheDocument()
    expect(screen.getAllByText("Current page").length).toBeGreaterThan(0)
    expect(screen.queryByText("Chrome internals")).not.toBeInTheDocument()

    fireEvent.change(screen.getByLabelText("Search tabs..."), {
      target: { value: "current" }
    })

    fireEvent.click(
      screen.getByRole("button", { name: "View extracted content" })
    )

    expect(screen.getByRole("dialog")).toBeInTheDocument()
    expect(
      screen.getAllByText("Extracted text from current page").length
    ).toBeGreaterThan(0)
    expect(screen.getByText("32 chars")).toBeInTheDocument()
  })

  it("switches web search for this chat from the context tray", () => {
    render(<ContextSettingsMenu />)
    fireEvent.click(
      screen.getByRole("button", { name: /^More(: \d| options:)/ })
    )
    fireEvent.click(screen.getByRole("button", { name: "Web search" }))

    // Only the chat's own switch flips; the settings-level enable
    // (config.enabled) is never written from the chat tray.
    expect(mocks.setWebSearchActive).toHaveBeenCalledWith(false)
    expect(mocks.updateWebSearchConfig).not.toHaveBeenCalled()
  })

  it("opens the tab permission instead of switching Page when settings turned it off", () => {
    mocks.tabAccessAllowed = false
    render(<ContextSettingsMenu />)
    fireEvent.click(
      screen.getByRole("button", { name: /^More(: \d| options:)/ })
    )
    const row = screen.getByRole("button", { name: /Page & tab context/ })
    expect(row).not.toHaveAttribute("aria-pressed")
    fireEvent.click(row)
    expect(mocks.openSettingsFocus).toHaveBeenCalledWith("browser-tab-access")
    expect(mocks.setTabAccess).not.toHaveBeenCalled()
    mocks.tabAccessAllowed = true
  })

  it("opens the existing Page controls through the composer trigger ref", () => {
    const triggerRef = createRef<HTMLButtonElement>()
    render(<ContextSettingsMenu triggerRef={triggerRef} />)
    act(() => triggerRef.current?.click())
    const row = screen.getByRole("button", { name: /Page & tab context/ })
    expect(row).toBeInTheDocument()
    expect(mocks.setTabAccess).not.toHaveBeenCalled()
  })

  it("offers to set web search up, and opens its setting, when it is turned off", () => {
    mocks.webSearchEnabled = false
    render(<ContextSettingsMenu />)
    fireEvent.click(
      screen.getByRole("button", { name: /^More(: \d| options:)/ })
    )

    const row = screen.getByRole("button", {
      name: "chat.context.rows.web_setup"
    })
    expect(row).not.toHaveAttribute("aria-pressed")
    fireEvent.click(row)

    expect(mocks.openSettingsFocus).toHaveBeenCalledWith("web-search-enabled")
    expect(mocks.setWebSearchActive).not.toHaveBeenCalled()
  })

  it.each([[false], [true]])(
    "asks for the key in the chat while there is none (enabled: %s)",
    async (enabled) => {
      mocks.webSearchEnabled = enabled
      mocks.webSearchKey = ""
      render(<ContextSettingsMenu />)
      fireEvent.click(
        screen.getByRole("button", { name: /^More(: \d| options:)/ })
      )
      fireEvent.click(
        screen.getByRole("button", { name: "chat.context.rows.web_setup" })
      )
      expect(await screen.findByText("setup dialog")).toBeInTheDocument()
      expect(mocks.openSettingsFocus).not.toHaveBeenCalled()
    }
  )

  it("lets a model that uses tools through the fallback search the web", () => {
    mocks.toolCalling = false
    mocks.toolFallback = true
    render(<ContextSettingsMenu />)
    fireEvent.click(
      screen.getByRole("button", { name: /^More(: \d| options:)/ })
    )
    expect(screen.getByRole("button", { name: /Web search/ })).toBeEnabled()
  })

  it("keeps the web search row, disabled and explained, for a model without tool calling", () => {
    mocks.toolCalling = false
    render(<ContextSettingsMenu />)
    fireEvent.click(
      screen.getByRole("button", { name: /^More(: \d| options:)/ })
    )

    const row = screen.getByRole("button", { name: /Web search/ })
    expect(row).toBeDisabled()
    expect(
      screen.getByText("chat.context.rows.web_unsupported")
    ).toBeInTheDocument()
  })

  it("fades permission rows at the bounded sub-view edges", () => {
    render(<ContextSettingsMenu />)
    fireEvent.click(
      screen.getByRole("button", { name: /^More(: \d| options:)/ })
    )
    fireEvent.click(
      screen.getByRole("button", { name: /Permissions & privacy/ })
    )

    expect(
      document.querySelector('[data-slot="context-permissions-scroll"]')
    ).toHaveClass("scroll-fade-y", "overscroll-contain")
  })

  it("re-reads the open tabs each time the sheet opens", () => {
    render(<ContextSettingsMenu />)
    expect(mocks.refreshTabs).not.toHaveBeenCalled()

    fireEvent.click(
      screen.getByRole("button", { name: /^More(: \d| options:)/ })
    )

    expect(mocks.refreshTabs).toHaveBeenCalledTimes(1)
  })

  it("re-reads the selected tabs against the list Refresh just read", async () => {
    const fresh = [{ id: 1, title: "Now", url: "https://example.com/now" }]
    render(<ContextSettingsMenu />)
    fireEvent.click(
      screen.getByRole("button", { name: /^More(: \d| options:)/ })
    )
    expect(mocks.refreshSelectedTabContents).not.toHaveBeenCalled()

    mocks.refreshTabs.mockResolvedValueOnce(fresh)
    fireEvent.click(screen.getByRole("button", { name: "Refresh context now" }))

    expect(mocks.refreshTabs).toHaveBeenCalledTimes(2)
    await waitFor(() =>
      expect(mocks.refreshSelectedTabContents).toHaveBeenCalledWith(fresh)
    )
  })

  it("selects every listed tab from the list header", () => {
    render(<ContextSettingsMenu />)
    fireEvent.click(
      screen.getByRole("button", { name: /^More(: \d| options:)/ })
    )

    expect(screen.getByText("1/1 selected tabs ready")).toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: "Select all" }))

    expect(mocks.setSelectedTabIds).toHaveBeenCalledWith(["7", "9"])
  })

  it("offers to clear instead once every listed tab is selected", () => {
    mocks.selectedTabIds = ["7", "9"]
    render(<ContextSettingsMenu />)
    fireEvent.click(
      screen.getByRole("button", { name: /^More(: \d| options:)/ })
    )

    expect(screen.getByText("2/2 selected tabs ready")).toBeInTheDocument()
    expect(
      screen.queryByRole("button", { name: "Select all" })
    ).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole("button", { name: "Clear selection" }))
    expect(mocks.setSelectedTabIds).toHaveBeenCalledWith([])
  })

  it("keeps select-all scoped to the tabs the search leaves visible", () => {
    mocks.selectedTabIds = []
    render(<ContextSettingsMenu />)
    fireEvent.click(
      screen.getByRole("button", { name: /^More(: \d| options:)/ })
    )

    fireEvent.change(screen.getByLabelText("Search tabs..."), {
      target: { value: "current" }
    })
    // Only one tab matches, so the control is not offered for a single row.
    expect(
      screen.queryByRole("button", { name: "Select all" })
    ).not.toBeInTheDocument()
    expect(screen.queryByText(/selected tabs ready/)).toBeNull()
  })

  it("includes selected tabs hidden by the filter in readiness", () => {
    mocks.selectedTabIds = ["7", "9"]
    render(<ContextSettingsMenu />)
    fireEvent.click(
      screen.getByRole("button", { name: /^More(: \d| options:)/ })
    )

    fireEvent.change(screen.getByLabelText("Search tabs..."), {
      target: { value: "current" }
    })

    expect(screen.queryByText("Private page")).not.toBeInTheDocument()
    expect(screen.getByText("2/2 selected tabs ready")).toBeInTheDocument()
  })

  it("hides and clears tabs matched by a never-read profile", () => {
    mocks.perSiteProfiles = {
      profiles: [
        {
          id: "example",
          name: "Example",
          pattern: "example.com",
          enabled: true,
          tabContext: "never",
          groundedOnly: "inherit"
        }
      ]
    }

    render(<ContextSettingsMenu />)
    fireEvent.click(
      screen.getByRole("button", { name: /^More(: \d| options:)/ })
    )

    expect(screen.queryByText("Current page")).not.toBeInTheDocument()
    expect(mocks.setSelectedTabIds).toHaveBeenCalledWith([])
  })

  it("auto-selects tabs matched by an always-on profile", async () => {
    mocks.selectedTabIds = []
    mocks.perSiteProfiles = {
      profiles: [
        {
          id: "example",
          name: "Example",
          pattern: "example.com",
          enabled: true,
          tabContext: "always",
          groundedOnly: "inherit"
        }
      ]
    }

    render(<ContextSettingsMenu />)

    await waitFor(() =>
      expect(mocks.setSelectedTabIds).toHaveBeenCalledWith(["7", "9"])
    )
  })

  it("uses most-specific profile for overlapping tab rules", async () => {
    mocks.selectedTabIds = []
    mocks.perSiteProfiles = {
      profiles: [
        {
          id: "example",
          name: "Example",
          pattern: "example.com",
          enabled: true,
          tabContext: "always",
          groundedOnly: "inherit"
        },
        {
          id: "private",
          name: "Private",
          pattern: "example.com/private",
          enabled: true,
          tabContext: "never",
          groundedOnly: "inherit"
        }
      ]
    }

    render(<ContextSettingsMenu />)
    fireEvent.click(
      screen.getByRole("button", { name: /^More(: \d| options:)/ })
    )

    expect(screen.getByText("Current page")).toBeInTheDocument()
    expect(screen.queryByText("Private page")).not.toBeInTheDocument()
    await waitFor(() =>
      expect(mocks.setSelectedTabIds).toHaveBeenCalledWith(["7"])
    )
  })
})
