import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { setChatContextSwitch } from "@/features/chat/hooks/use-chat-context-switch"
import { chatInputStore } from "@/features/chat/stores/chat-input-store"
import { selectionContextStore } from "@/features/chat/stores/selection-context-store"
import { useFindPageStore } from "@/features/find-by-meaning/stores/find-page-store"
import { chatSessionStore } from "@/features/sessions/stores/chat-session-store"
import type { ChatSession } from "@/types"
import { ChatEmptyState } from "../chat-empty-state"

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))
vi.mock("@/features/model/components/provider-settings", () => ({
  ProviderSettings: () => null
}))
const selectionConfig = vi.hoisted(() => ({
  value: { selectionActionsEnabled: false, showSelectionButton: false },
  tabsAllowed: true,
  set: vi.fn()
}))
vi.mock("@/hooks/use-setting", () => ({
  useSetting: (descriptor: { defaultValue: unknown }) => [
    typeof descriptor.defaultValue === "boolean"
      ? selectionConfig.tabsAllowed
      : selectionConfig.value,
    selectionConfig.set,
    { isLoading: false }
  ]
}))
const page = vi.hoisted(() => ({
  query: vi.fn(),
  get: vi.fn(),
  read: vi.fn(),
  executeScript: vi.fn(),
  isFirefox: vi.fn(),
  excludedPatterns: vi.fn(),
  readSetting: vi.fn(),
  neverRead: vi.fn(),
  openSettings: vi.fn(),
  saveContextSwitch: vi.fn()
}))

vi.mock("@/lib/browser-api", () => ({
  openExternalUrl: vi.fn(),
  isFirefox: page.isFirefox,
  browser: {
    tabs: { query: page.query, get: page.get, sendMessage: page.read },
    scripting: { executeScript: page.executeScript }
  }
}))
vi.mock("@/contents/url-filter", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/contents/url-filter")>()),
  resolveExcludedUrlPatterns: page.excludedPatterns
}))
vi.mock("@/lib/per-site-profiles", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/per-site-profiles")>()),
  isNeverReadUrl: page.neverRead
}))
vi.mock("@/lib/repositories/chat-history", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/repositories/chat-history")>()),
  setContextSwitch: page.saveContextSwitch
}))
vi.mock("@/lib/storage/setting-access", () => ({
  readSetting: page.readSetting
}))
vi.mock("@/lib/pdf-tab/pdf-tab-client", () => ({
  readPdfTab: vi.fn(async () => ({
    ok: false,
    issue: "pdf_unreachable",
    message: "Download failed"
  }))
}))
vi.mock("@/features/settings/open-settings-focus", () => ({
  openSettingsFocus: page.openSettings
}))

const providerModels = vi.hoisted(() => ({
  value: { status: "ready", refresh: vi.fn(), ollamaEnabled: true } as Record<
    string,
    unknown
  >
}))
const chatTab = vi.hoisted(() => ({ isChatTab: vi.fn(() => false) }))
vi.mock("@/lib/chat-tab", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/chat-tab")>()),
  isChatTab: chatTab.isChatTab
}))
vi.mock("@/features/model/hooks/use-provider-models", () => ({
  useProviderModels: () => providerModels.value
}))

const article = { id: 9, url: "https://example.com/article", title: "Article" }
const openContext = vi.fn()
const renderEmptyChat = (onAskAboutFile = vi.fn()) => {
  const emptyChat = () => (
    <ChatEmptyState
      onAskAboutFile={onAskAboutFile}
      onOpenContext={openContext}
    />
  )
  const result = render(emptyChat())
  return { rerender: () => result.rerender(emptyChat()) }
}
const summarize = () =>
  screen.getByRole("button", { name: "welcome.prompts.summarize.label" })
const retry = () =>
  screen.queryByRole("button", { name: "common.actions.retry" })

describe("ChatEmptyState", () => {
  beforeEach(() => {
    vi.resetAllMocks()
    selectionContextStore.getState().clear()
    selectionConfig.tabsAllowed = true
    chatSessionStore.setState({ currentSessionId: null, sessions: [] })
    chatInputStore.setState({
      input: "",
      stagedSummaryPage: undefined,
      pageReadRequest: undefined,
      summaryPageFeedback: undefined,
      pendingChatSend: undefined
    })
    page.query.mockResolvedValue([article])
    page.get.mockResolvedValue(article)
    page.isFirefox.mockReturnValue(false)
    page.executeScript.mockResolvedValue([{ frameId: 0 }])
    page.excludedPatterns.mockResolvedValue([])
    page.neverRead.mockResolvedValue(false)
    page.readSetting.mockResolvedValue(true)
    page.read.mockResolvedValue({ success: true, html: "Text of the article" })
    providerModels.value = {
      status: "ready",
      refresh: vi.fn(),
      ollamaEnabled: true
    }
  })

  it("names the product and shows no status once a provider answers", () => {
    renderEmptyChat()
    expect(screen.getByRole("heading", { name: "welcome.title" })).toBeTruthy()
    expect(screen.getByText("welcome.prompts.hint")).toBeTruthy()
    expect(screen.queryByRole("status")).toBeNull()
  })

  it("opens context and only offers to explain an attached selection", () => {
    renderEmptyChat()
    expect(screen.queryByText("welcome.prompts.explain.label")).toBeNull()
    fireEvent.click(
      screen.getByRole("button", { name: "settings.nav.pages.browser" })
    )
    expect(openContext).toHaveBeenCalledOnce()
    act(() =>
      selectionContextStore
        .getState()
        .add({ id: "quote", text: "Selected paragraph" })
    )
    fireEvent.click(
      screen.getByRole("button", { name: "welcome.prompts.explain.label" })
    )
    expect(chatInputStore.getState().input).toBe("welcome.prompts.explain.text")
    expect(chatInputStore.getState().pendingChatSend).toBeUndefined()
  })

  it("keeps a draft when choosing a starter prompt", () => {
    chatInputStore.getState().setInput("My draft")
    chatTab.isChatTab.mockReturnValue(true)
    renderEmptyChat()
    /** Beside no page there is nothing to search, so ideas take that place. */
    expect(screen.queryByRole("button", { name: "find_page.title" })).toBeNull()
    fireEvent.click(
      screen.getByRole("button", { name: "welcome.prompts.brainstorm.label" })
    )
    expect(chatInputStore.getState().input).toBe("My draft")
  })

  it("offers the selection toolbar as an opt-in switch", () => {
    renderEmptyChat()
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
    renderEmptyChat()
    expect(screen.queryByRole("status")).toBeNull()
  })

  it("keeps the blocker through a background poll", () => {
    providerModels.value = { ...providerModels.value, status: "error" }
    const { rerender } = renderEmptyChat()
    providerModels.value = { ...providerModels.value, status: "loading" }
    rerender()
    expect(screen.getByRole("status")).toBeTruthy()
  })

  it("shows the blocker with retry, setup and the guide when no provider answers", () => {
    providerModels.value = { ...providerModels.value, status: "error" }
    renderEmptyChat()
    expect(screen.getByRole("status")).toBeTruthy()
    expect(screen.getByText("onboarding.provider.recheck")).toBeTruthy()
    expect(screen.getByText("onboarding.provider.open_setup")).toBeTruthy()
    expect(screen.getByText(/welcome.setup_guide.full_guide_link/)).toBeTruthy()
  })

  it("offers finding on the page whether or not a model can answer", () => {
    const button = () =>
      screen.queryByRole("button", { name: "find_page.title" })
    const { rerender } = renderEmptyChat()
    fireEvent.click(button() as HTMLElement)
    expect(useFindPageStore.getState().isOpen).toBe(true)
    useFindPageStore.setState({ isOpen: false })
    expect(screen.queryByText("find_page.no_model_needed")).toBeNull()
    providerModels.value = { ...providerModels.value, status: "error" }
    rerender()
    providerModels.value = { ...providerModels.value, status: "loading" }
    rerender()
    fireEvent.click(button() as HTMLElement)
    expect(useFindPageStore.getState().isOpen).toBe(true)
    useFindPageStore.setState({ isOpen: false })
  })

  it("reads on click, stages the titled page and drafts a prompt without sending", async () => {
    renderEmptyChat()
    expect(page.query).not.toHaveBeenCalled()
    expect(page.read).not.toHaveBeenCalled()
    fireEvent.click(summarize())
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
    renderEmptyChat()
    fireEvent.click(summarize())
    await waitFor(() => expect(page.read).toHaveBeenCalledOnce())
    chatInputStore.getState().setInput("Compare these conclusions")
    finishRead({ success: true, html: "Article body" })
    await waitFor(() =>
      expect(chatInputStore.getState().stagedSummaryPage).toBeDefined()
    )
    expect(chatInputStore.getState().input).toBe("Compare these conclusions")
  })

  it.each([
    ["chrome://settings", false],
    ["https://chromewebstore.google.com", false],
    ["https://microsoftedge.microsoft.com/addons/detail/x", false],
    ["about:addons", true],
    ["https://addons.mozilla.org", true]
  ])(
    "explains the restriction on %s without trying to read it",
    async (url, firefox) => {
      page.isFirefox.mockReturnValue(firefox)
      page.query.mockResolvedValue([{ ...article, url }])
      renderEmptyChat()
      fireEvent.click(summarize())
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "tabs.read_issue.restricted"
      )
      expect(retry()).toBeNull()
      expect(page.read).not.toHaveBeenCalled()
      expect(page.executeScript).not.toHaveBeenCalled()
      expect(chatInputStore.getState().stagedSummaryPage).toBeUndefined()
    }
  )

  it.each(["exclusion pattern", "never-read profile"])(
    "honors a site's %s before reading",
    async (policy) => {
      if (policy === "exclusion pattern")
        page.excludedPatterns.mockResolvedValue(["example.com"])
      else page.neverRead.mockResolvedValue(true)
      renderEmptyChat()
      fireEvent.click(summarize())
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "welcome.prompts.summarize.excluded"
      )
      expect(retry()).toBeNull()
      expect(page.read).not.toHaveBeenCalled()
      expect(chatInputStore.getState().stagedSummaryPage).toBeUndefined()
    }
  )

  it.each([
    [
      false,
      true,
      "chat.context.rows.tabs_blocked",
      "settings.shortcuts.open_settings"
    ],
    [
      true,
      false,
      "welcome.prompts.summarize.chat_off",
      "chat.context.rows.tabs"
    ]
  ])(
    "honors the device (%s) and chat (%s) page switches",
    async (device, tabs, messageKey, recoveryLabel) => {
      page.readSetting.mockResolvedValue(device)
      chatSessionStore.setState({
        currentSessionId: "session",
        sessions: [{ id: "session", contextOverrides: { tabs } } as any]
      })
      renderEmptyChat()
      fireEvent.click(summarize())
      expect(await screen.findByRole("alert")).toHaveTextContent(messageKey)
      expect(retry()).toBeNull()
      fireEvent.click(screen.getByRole("button", { name: recoveryLabel }))
      if (device) expect(openContext).toHaveBeenCalledOnce()
      else expect(page.openSettings).toHaveBeenCalledWith("browser-tab-access")
      expect(page.query).not.toHaveBeenCalled()
      expect(page.read).not.toHaveBeenCalled()
      expect(chatInputStore.getState().stagedSummaryPage).toBeUndefined()
    }
  )

  it.each([false, true])(
    "waits for Page access to save before clearing feedback (success: %s)",
    async (success) => {
      const session = {
        id: "session",
        contextOverrides: { tabs: false }
      } as ChatSession
      chatSessionStore.setState({
        currentSessionId: session.id,
        sessions: [session]
      })
      let finishSave = () => {}
      page.saveContextSwitch.mockImplementationOnce(
        () =>
          new Promise((resolve, reject) => {
            finishSave = () => {
              if (success) resolve({ tabs: true })
              else reject(new Error("Could not save"))
            }
          })
      )
      renderEmptyChat()
      fireEvent.click(summarize())
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "welcome.prompts.summarize.chat_off"
      )

      let update: Promise<void>
      await act(async () => {
        update = setChatContextSwitch("tabs", true)
      })
      expect(screen.getByRole("alert")).toHaveTextContent(
        "welcome.prompts.summarize.chat_off"
      )
      await act(async () => {
        finishSave()
        await update
      })

      if (success) {
        await waitFor(() => expect(screen.queryByRole("alert")).toBeNull())
      } else {
        expect(screen.getByRole("alert")).toHaveTextContent(
          "welcome.prompts.summarize.chat_off"
        )
      }
      expect(page.query).not.toHaveBeenCalled()
    }
  )

  it("clears the device-access message when Page access is enabled in Settings", async () => {
    selectionConfig.tabsAllowed = false
    page.readSetting.mockResolvedValue(false)
    const { rerender } = renderEmptyChat()
    fireEvent.click(summarize())
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "chat.context.rows.tabs_blocked"
    )
    selectionConfig.tabsAllowed = true
    page.readSetting.mockResolvedValue(true)
    rerender()
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull())
    expect(page.query).not.toHaveBeenCalled()
  })

  it.each(["error", "empty"])(
    "keeps summary Retry when provider status becomes %s",
    async (status) => {
      const { rerender } = renderEmptyChat()
      page.read.mockResolvedValue({
        success: false,
        reason: "read_failed",
        issue: "tab_reload"
      })
      fireEvent.click(summarize())
      expect(await screen.findByRole("alert")).toBeInTheDocument()
      providerModels.value = { ...providerModels.value, status }
      rerender()

      expect(
        screen.queryByRole("button", {
          name: "welcome.prompts.summarize.label"
        })
      ).toBeNull()
      const feedback = screen.getByRole("alert")
      expect(feedback).toHaveTextContent("tabs.read_issue.tab_reload")
      const retrySummary = within(feedback.parentElement!).getByRole("button", {
        name: "common.actions.retry"
      })
      page.read.mockResolvedValue({
        success: true,
        html: "Article after retry"
      })
      fireEvent.click(retrySummary)
      await waitFor(() =>
        expect(chatInputStore.getState().stagedSummaryPage?.content).toBe(
          "Article after retry"
        )
      )
      expect(screen.queryByRole("alert")).toBeNull()
    }
  )

  it("discards the read if the tab navigated before staging", async () => {
    page.get.mockResolvedValueOnce(article).mockResolvedValue({
      id: 9,
      url: "https://example.com/different"
    })
    renderEmptyChat()
    fireEvent.click(summarize())
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "tabs.read_issue.tab_reload"
    )
    expect(retry()).toBeInTheDocument()
    expect(chatInputStore.getState().stagedSummaryPage).toBeUndefined()
    expect(chatInputStore.getState().input).toBe("")
  })

  it("explains a page that has no extractable text", async () => {
    page.read.mockResolvedValue({
      success: false,
      reason: "empty",
      html: "Model-only placeholder"
    })
    renderEmptyChat()
    fireEvent.click(summarize())
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "welcome.prompts.summarize.empty"
    )
    expect(retry()).toBeNull()
    expect(chatInputStore.getState().input).toBe("")
    expect(chatInputStore.getState().stagedSummaryPage).toBeUndefined()
  })

  it.each([
    ["pdf_password", "file_upload.errors.pdf_password", false],
    ["pdf_timeout", "file_upload.errors.pdf_timeout", true]
  ])(
    "uses the existing message and recovery for %s",
    async (issue, messageKey, retryable) => {
      page.read.mockResolvedValue({ success: false, reason: "error", issue })
      renderEmptyChat()
      fireEvent.click(summarize())
      expect(await screen.findByRole("alert")).toHaveTextContent(messageKey)
      expect(Boolean(retry())).toBe(retryable)
      expect(chatInputStore.getState().stagedSummaryPage).toBeUndefined()
    }
  )

  it.each([
    [
      "Chromium",
      false,
      "Could not establish connection. Receiving end does not exist."
    ],
    [
      "Firefox",
      true,
      "Could not establish connection. Receiving end does not exist."
    ]
  ])(
    "retries a transient %s read and keeps the draft",
    async (_browser, firefox, error) => {
      page.isFirefox.mockReturnValue(firefox)
      // Both the first message and the fallback after injection fail.
      page.read
        .mockRejectedValueOnce(new Error(error))
        .mockRejectedValueOnce(new Error(error))
      chatInputStore.getState().setInput("Compare these conclusions")
      renderEmptyChat()
      fireEvent.click(summarize())

      expect(await screen.findByRole("alert")).toHaveTextContent(
        "tabs.read_issue.tab_reload"
      )
      expect(summarize()).toHaveAccessibleDescription(
        "tabs.read_issue.tab_reload"
      )
      expect(chatInputStore.getState().input).toBe("Compare these conclusions")
      expect(chatInputStore.getState().stagedSummaryPage).toBeUndefined()

      fireEvent.click(
        screen.getByRole("button", { name: "common.actions.retry" })
      )
      expect(screen.queryByRole("alert")).toBeNull()
      expect(
        screen.getByRole("button", {
          name: "welcome.prompts.summarize.reading_page"
        })
      ).toBeDisabled()
      await waitFor(() =>
        expect(chatInputStore.getState().stagedSummaryPage).toMatchObject({
          url: article.url,
          content: "Text of the article"
        })
      )
      expect(page.query).toHaveBeenCalledTimes(2)
      expect(chatInputStore.getState().input).toBe("Compare these conclusions")
      expect(chatInputStore.getState().pendingChatSend).toBeUndefined()
    }
  )

  it("says when it is a video's captions that are being read", async () => {
    const video = {
      id: 9,
      url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      title: "Talk"
    }
    page.query.mockResolvedValue([video])
    page.get.mockResolvedValue(video)
    let finish: (page: unknown) => void = () => {}
    page.read.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve
      })
    )
    renderEmptyChat()
    fireEvent.click(summarize())
    expect(
      await screen.findByText("welcome.prompts.summarize.reading_video")
    ).toBeVisible()
    finish({ success: true, html: "0:00 Hello" })
    await waitFor(() => expect(summarize()).toBeEnabled())
  })

  it("rechecks site policy on Retry and preserves a previously staged snapshot", async () => {
    renderEmptyChat()
    fireEvent.click(summarize())
    await waitFor(() =>
      expect(chatInputStore.getState().stagedSummaryPage).toBeDefined()
    )
    const snapshot = chatInputStore.getState().stagedSummaryPage

    page.read.mockResolvedValueOnce({ success: false, reason: "error" })
    fireEvent.click(summarize())
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "tabs.read_issue.tab_reload"
    )
    page.excludedPatterns.mockResolvedValue(["example.com"])
    fireEvent.click(
      screen.getByRole("button", { name: "common.actions.retry" })
    )

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "welcome.prompts.summarize.excluded"
    )
    expect(retry()).toBeNull()
    expect(page.read).toHaveBeenCalledTimes(2)
    expect(chatInputStore.getState().stagedSummaryPage).toBe(snapshot)
    expect(chatInputStore.getState().pendingChatSend).toBeUndefined()
  })

  it.each([
    [
      false,
      "Cannot access contents of the page. Extension manifest must request permission to access the respective host."
    ],
    [true, "Missing host permission for the tab"]
  ])(
    "explains a browser permission refusal without Retry (Firefox: %s)",
    async (firefox, error) => {
      page.isFirefox.mockReturnValue(firefox)
      page.read.mockRejectedValueOnce(new Error("No receiver"))
      page.executeScript.mockRejectedValueOnce(new Error(error))
      renderEmptyChat()
      fireEvent.click(summarize())
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "tabs.read_issue.restricted"
      )
      expect(retry()).toBeNull()
      expect(chatInputStore.getState().stagedSummaryPage).toBeUndefined()
    }
  )

  it("clears old feedback on chat changes and ignores a read from the previous chat", async () => {
    page.read.mockResolvedValueOnce({ success: false, reason: "error" })
    renderEmptyChat()
    fireEvent.click(summarize())
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "tabs.read_issue.tab_reload"
    )
    act(() => chatSessionStore.setState({ currentSessionId: "other-chat" }))
    expect(screen.queryByRole("alert")).toBeNull()

    let finishRead = () => {}
    page.read.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishRead = () => resolve({ success: false, reason: "error" })
        })
    )
    fireEvent.click(summarize())
    await waitFor(() => expect(page.read).toHaveBeenCalledTimes(2))
    await act(async () => {
      chatSessionStore.setState({ currentSessionId: null })
      chatSessionStore.setState({ currentSessionId: "other-chat" })
      finishRead()
    })
    expect(screen.queryByRole("alert")).toBeNull()
    expect(summarize()).toBeEnabled()
    expect(chatInputStore.getState().stagedSummaryPage).toBeUndefined()
  })

  it("opens the file picker while preserving the user's question", () => {
    const openPicker = vi.fn()
    chatInputStore.getState().setInput("Compare these two invoices")
    renderEmptyChat(openPicker)
    fireEvent.click(screen.getByText("welcome.prompts.file.label"))
    expect(openPicker).toHaveBeenCalledOnce()
    expect(chatInputStore.getState().input).toBe("Compare these two invoices")
  })

  it("offers no prompt chips while a provider is blocking", () => {
    providerModels.value = { ...providerModels.value, status: "error" }
    renderEmptyChat()
    expect(screen.queryByText("welcome.prompts.summarize.label")).toBeNull()
  })
})
