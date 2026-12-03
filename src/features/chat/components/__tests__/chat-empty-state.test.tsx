import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { chatInputStore } from "@/features/chat/stores/chat-input-store"
import { chatSessionStore } from "@/features/sessions/stores/chat-session-store"
import { ChatEmptyState } from "../chat-empty-state"

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))
vi.mock("@/features/model/components/provider-settings", () => ({
  ProviderSettings: () => null
}))
const selectionConfig = vi.hoisted(() => ({
  value: { selectionActionsEnabled: false, showSelectionButton: false },
  set: vi.fn()
}))
vi.mock("@/hooks/use-setting", () => ({
  useSetting: () => [
    selectionConfig.value,
    selectionConfig.set,
    { isLoading: false }
  ]
}))
const page = vi.hoisted(() => ({
  query: vi.fn(),
  get: vi.fn(),
  read: vi.fn(),
  classify: vi.fn(),
  readSetting: vi.fn(),
  toast: vi.fn()
}))

vi.mock("@/lib/browser-api", () => ({
  openExternalUrl: vi.fn(),
  browser: { tabs: { query: page.query, get: page.get } }
}))
vi.mock("@/lib/browser-tab-access", () => ({
  classifyTabAccess: page.classify
}))
vi.mock("@/lib/storage/setting-access", () => ({
  readSetting: page.readSetting
}))
vi.mock("@/lib/tools/internal/tab-utils", () => ({
  requestPageContentWithRecovery: page.read
}))
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: page.toast })
}))

const providerModels = vi.hoisted(() => ({
  value: { status: "ready", refresh: vi.fn(), ollamaEnabled: true } as Record<
    string,
    unknown
  >
}))
vi.mock("@/features/model/hooks/use-provider-models", () => ({
  useProviderModels: () => providerModels.value
}))

describe("ChatEmptyState", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    chatSessionStore.setState({ currentSessionId: null, sessions: [] })
    chatInputStore.setState({
      input: "",
      stagedSummaryPage: undefined,
      pageReadRequest: undefined,
      pendingChatSend: undefined
    })
    const tab = { id: 9, url: "https://example.com/article", title: "Article" }
    page.query.mockResolvedValue([tab])
    page.get.mockResolvedValue(tab)
    page.classify.mockResolvedValue("ok")
    page.readSetting.mockResolvedValue(true)
    page.read.mockResolvedValue({ success: true, html: "Text of the article" })
    providerModels.value = {
      status: "ready",
      refresh: vi.fn(),
      ollamaEnabled: true
    }
  })

  it("names the product and shows no status once a provider answers", () => {
    render(<ChatEmptyState onAskAboutFile={vi.fn()} />)
    expect(screen.getByRole("heading", { name: "welcome.title" })).toBeTruthy()
    expect(screen.getByText("welcome.subtitle")).toBeTruthy()
    expect(screen.queryByRole("status")).toBeNull()
  })

  it("offers the selection toolbar as an opt-in switch", () => {
    render(<ChatEmptyState onAskAboutFile={vi.fn()} />)
    const toggle = screen.getByRole("switch", {
      name: "welcome.selection_actions"
    })
    expect(toggle.getAttribute("aria-checked")).toBe("false")
    fireEvent.click(toggle)
    const update = selectionConfig.set.mock.calls[0][0]
    expect(update({ minChars: 3 })).toMatchObject({
      selectionActionsEnabled: true,
      showSelectionButton: true
    })
  })

  it("says nothing while connecting", () => {
    providerModels.value = { ...providerModels.value, status: "loading" }
    render(<ChatEmptyState onAskAboutFile={vi.fn()} />)
    expect(screen.queryByRole("status")).toBeNull()
  })

  it("keeps the blocker through a background poll", () => {
    providerModels.value = { ...providerModels.value, status: "error" }
    const { rerender } = render(<ChatEmptyState onAskAboutFile={vi.fn()} />)
    providerModels.value = { ...providerModels.value, status: "loading" }
    rerender(<ChatEmptyState onAskAboutFile={vi.fn()} />)
    expect(screen.getByRole("status")).toBeTruthy()
  })

  it("shows the blocker with retry, setup and the guide when no provider answers", () => {
    providerModels.value = { ...providerModels.value, status: "error" }
    render(<ChatEmptyState onAskAboutFile={vi.fn()} />)
    expect(screen.getByRole("status")).toBeTruthy()
    expect(screen.getByText("onboarding.provider.recheck")).toBeTruthy()
    expect(screen.getByText("onboarding.provider.open_setup")).toBeTruthy()
    expect(screen.getByText(/welcome.setup_guide.full_guide_link/)).toBeTruthy()
  })

  it("reads on click, stages the titled page and drafts a prompt without sending", async () => {
    render(<ChatEmptyState onAskAboutFile={vi.fn()} />)
    expect(page.query).not.toHaveBeenCalled()
    expect(page.read).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText("welcome.prompts.summarize.label"))
    await waitFor(() =>
      expect(chatInputStore.getState().input).toBe(
        "welcome.prompts.summarize.text"
      )
    )
    expect(page.query).toHaveBeenCalledWith({
      active: true,
      currentWindow: true
    })
    expect(chatInputStore.getState().stagedSummaryPage).toMatchObject({
      title: "Article",
      content: "Text of the article"
    })
    expect(chatInputStore.getState().pendingChatSend).toBeUndefined()
  })

  it("preserves text typed while the page is being read", async () => {
    let finishRead: (response: {
      success: true
      html: string
    }) => void = () => {}
    page.read.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishRead = resolve
        })
    )
    render(<ChatEmptyState onAskAboutFile={vi.fn()} />)
    fireEvent.click(screen.getByText("welcome.prompts.summarize.label"))
    await waitFor(() => expect(page.read).toHaveBeenCalledOnce())
    chatInputStore.getState().setInput("Compare these conclusions")
    finishRead({ success: true, html: "Article body" })
    await waitFor(() =>
      expect(chatInputStore.getState().stagedSummaryPage).toBeDefined()
    )
    expect(chatInputStore.getState().input).toBe("Compare these conclusions")
  })

  it.each([
    ["excluded", "welcome.prompts.summarize.excluded"],
    ["restricted", "tabs.read_issue.restricted"]
  ])(
    "explains %s pages without extracting them",
    async (access, messageKey) => {
      page.classify.mockResolvedValue(access)
      render(<ChatEmptyState onAskAboutFile={vi.fn()} />)
      fireEvent.click(screen.getByText("welcome.prompts.summarize.label"))
      await waitFor(() =>
        expect(page.toast).toHaveBeenCalledWith({ description: messageKey })
      )
      expect(page.read).not.toHaveBeenCalled()
      expect(chatInputStore.getState().input).toBe("")
      expect(chatInputStore.getState().stagedSummaryPage).toBeUndefined()
    }
  )

  it.each([
    [false, true, "chat.context.rows.tabs_blocked"],
    [true, false, "welcome.prompts.summarize.chat_off"]
  ])(
    "honors the device (%s) and chat (%s) page switches",
    async (device, tabs, messageKey) => {
      page.readSetting.mockResolvedValue(device)
      chatSessionStore.setState({
        currentSessionId: "session",
        sessions: [{ id: "session", contextOverrides: { tabs } } as any]
      })
      render(<ChatEmptyState onAskAboutFile={vi.fn()} />)
      fireEvent.click(screen.getByText("welcome.prompts.summarize.label"))
      await waitFor(() =>
        expect(page.toast).toHaveBeenCalledWith({ description: messageKey })
      )
      expect(page.query).not.toHaveBeenCalled()
      expect(page.read).not.toHaveBeenCalled()
      expect(chatInputStore.getState().stagedSummaryPage).toBeUndefined()
    }
  )

  it("discards the read if the tab navigated before staging", async () => {
    page.get.mockResolvedValue({ id: 9, url: "https://example.com/different" })
    render(<ChatEmptyState onAskAboutFile={vi.fn()} />)
    fireEvent.click(screen.getByText("welcome.prompts.summarize.label"))
    await waitFor(() =>
      expect(page.toast).toHaveBeenCalledWith({
        description: "tabs.read_issue.tab_reload"
      })
    )
    expect(chatInputStore.getState().stagedSummaryPage).toBeUndefined()
    expect(chatInputStore.getState().input).toBe("")
  })

  it("explains a page that has no extractable text", async () => {
    page.read.mockResolvedValue({
      success: false,
      reason: "empty",
      html: "Model-only placeholder"
    })
    render(<ChatEmptyState onAskAboutFile={vi.fn()} />)
    fireEvent.click(screen.getByText("welcome.prompts.summarize.label"))
    await waitFor(() =>
      expect(page.toast).toHaveBeenCalledWith({
        description: "welcome.prompts.summarize.empty"
      })
    )
    expect(chatInputStore.getState().input).toBe("")
    expect(chatInputStore.getState().stagedSummaryPage).toBeUndefined()
  })

  it("opens the file picker while preserving the user's question", () => {
    const openPicker = vi.fn()
    chatInputStore.getState().setInput("Compare these two invoices")
    render(<ChatEmptyState onAskAboutFile={openPicker} />)
    fireEvent.click(screen.getByText("welcome.prompts.file.label"))
    expect(openPicker).toHaveBeenCalledOnce()
    expect(chatInputStore.getState().input).toBe("Compare these two invoices")
  })

  it("offers no prompt chips while a provider is blocking", () => {
    providerModels.value = { ...providerModels.value, status: "error" }
    render(<ChatEmptyState onAskAboutFile={vi.fn()} />)
    expect(screen.queryByText("welcome.prompts.summarize.label")).toBeNull()
  })
})
