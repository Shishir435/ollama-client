import { act, renderHook } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { useChatKeyboardShortcuts } from "../use-chat-keyboard-shortcuts"

// Capture shortcut handlers so we can call them directly in tests
type ShortcutHandlers = Record<string, (e: Partial<KeyboardEvent>) => void>
let capturedHandlers: ShortcutHandlers = {}

// vi.hoisted ensures these are initialized before vi.mock factory runs
const mocks = vi.hoisted(() => ({
  toggleSpeech: vi.fn(),
  stopSpeechOnChatChange: vi.fn(),
  toast: vi.fn(),
  exportSessionAsJson: vi.fn(),
  exportSessionAsPdf: vi.fn(),
  openOptionsInTab: vi.fn(),
  openSearchDialog: vi.fn(),
  setTheme: vi.fn()
}))

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))

vi.mock("@/hooks/use-keyboard-shortcuts", () => ({
  useKeyboardShortcuts: vi.fn((handlers: ShortcutHandlers) => {
    capturedHandlers = handlers
  })
}))

vi.mock("@/features/chat/hooks/use-speech-synthesis", () => ({
  useSpeechSynthesis: () => ({ toggle: mocks.toggleSpeech }),
  useStopSpeechOnChatChange: mocks.stopSpeechOnChatChange
}))

vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: mocks.toast })
}))

vi.mock("@/features/sessions/stores/chat-session-store", () => ({
  useChatSessions: () => ({
    sessions: [
      { id: "s1", title: "Session 1", messages: [] },
      { id: "s2", title: "Session 2", messages: [] }
    ]
  })
}))

vi.mock("@/features/sessions/hooks/use-export-chat", () => ({
  useChatExport: () => ({
    exportSessionAsJson: mocks.exportSessionAsJson,
    exportSessionAsPdf: mocks.exportSessionAsPdf
  })
}))

vi.mock("@/lib/browser-api", () => ({
  browser: {},
  openOptionsInTab: mocks.openOptionsInTab,
  isChromiumBased: vi.fn(() => true)
}))

vi.mock("@/stores/search-dialog-store", () => ({
  useSearchDialogStore: {
    getState: () => ({ openSearchDialog: mocks.openSearchDialog })
  }
}))

vi.mock("@/stores/theme", () => ({
  useThemeStore: {
    getState: () => ({ theme: "dark", setTheme: mocks.setTheme })
  }
}))

const fakeEvent = (): Partial<KeyboardEvent> => ({ preventDefault: vi.fn() })

const sessions = [
  { id: "s1", title: "Session 1", messages: [] },
  { id: "s2", title: "Session 2", messages: [] }
]

const messages = [
  { role: "user" as const, content: "Hello" },
  { role: "assistant" as const, content: "Hi there", done: true }
]

const mockCreateSession = vi.fn().mockResolvedValue("new-session-id")
const mockDeleteSession = vi.fn()

const renderShortcuts = (
  overrides: Partial<Parameters<typeof useChatKeyboardShortcuts>[0]> = {}
) =>
  renderHook(() =>
    useChatKeyboardShortcuts({
      messages,
      currentSessionId: "s1",
      createSession: mockCreateSession,
      deleteSession: mockDeleteSession,
      ...overrides
    })
  )

describe("useChatKeyboardShortcuts", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    capturedHandlers = {}
  })

  it("registers all expected shortcut handlers", () => {
    renderShortcuts()
    expect(capturedHandlers).toHaveProperty("newChat")
    expect(capturedHandlers).toHaveProperty("settings")
    expect(capturedHandlers).toHaveProperty("toggleTheme")
    expect(capturedHandlers).toHaveProperty("toggleSpeech")
    expect(capturedHandlers).toHaveProperty("searchMessages")
    expect(capturedHandlers).toHaveProperty("clearChat")
    expect(capturedHandlers).toHaveProperty("copyLastResponse")
    expect(capturedHandlers).toHaveProperty("exportJson")
    expect(capturedHandlers).toHaveProperty("exportPdf")
  })

  it("ties reading aloud to the open chat", () => {
    renderShortcuts()
    expect(mocks.stopSpeechOnChatChange).toHaveBeenCalledWith("s1")
  })

  it("newChat: calls createSession and shows toast", async () => {
    renderShortcuts()
    await capturedHandlers.newChat(fakeEvent())
    expect(mockCreateSession).toHaveBeenCalledOnce()
    expect(mocks.toast).toHaveBeenCalledWith(
      expect.objectContaining({
        description: "chat.shortcuts.new_chat_started"
      })
    )
  })

  it("settings: calls openOptionsInTab", () => {
    renderShortcuts()
    capturedHandlers.settings(fakeEvent())
    expect(mocks.openOptionsInTab).toHaveBeenCalledOnce()
  })

  it("toggleTheme: switches from dark to light and shows toast", () => {
    renderShortcuts()
    capturedHandlers.toggleTheme(fakeEvent())
    expect(mocks.setTheme).toHaveBeenCalledWith("light")
    expect(mocks.toast).toHaveBeenCalledWith(
      expect.objectContaining({ description: "chat.shortcuts.theme_light" })
    )
  })

  it("toggleSpeech: passes last assistant message to toggle()", () => {
    renderShortcuts()
    capturedHandlers.toggleSpeech(fakeEvent())
    expect(mocks.toggleSpeech).toHaveBeenCalledWith("Hi there")
  })

  it("toggleSpeech: no-op when no assistant message exists", () => {
    renderShortcuts({
      messages: [{ role: "user", content: "question only" }]
    })
    capturedHandlers.toggleSpeech(fakeEvent())
    expect(mocks.toggleSpeech).not.toHaveBeenCalled()
  })

  it("searchMessages: opens search dialog", () => {
    renderShortcuts()
    capturedHandlers.searchMessages(fakeEvent())
    expect(mocks.openSearchDialog).toHaveBeenCalledOnce()
  })

  it("copyLastResponse: writes last assistant message to clipboard", async () => {
    const mockWriteText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: mockWriteText },
      configurable: true
    })

    renderShortcuts()
    await capturedHandlers.copyLastResponse(fakeEvent())

    expect(mockWriteText).toHaveBeenCalledWith("Hi there")
    expect(mocks.toast).toHaveBeenCalledWith(
      expect.objectContaining({
        description: "chat.shortcuts.copied"
      })
    )
  })

  it("copyLastResponse: no-op when no assistant message", async () => {
    const mockWriteText = vi.fn()
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: mockWriteText },
      configurable: true
    })

    renderShortcuts({ messages: [{ role: "user", content: "question only" }] })
    await capturedHandlers.copyLastResponse(fakeEvent())

    expect(mockWriteText).not.toHaveBeenCalled()
  })

  it("exportJson: exports session and shows toast", () => {
    renderShortcuts()
    capturedHandlers.exportJson(fakeEvent())
    expect(mocks.exportSessionAsJson).toHaveBeenCalledWith(sessions[0])
    expect(mocks.toast).toHaveBeenCalledWith(
      expect.objectContaining({ description: "chat.shortcuts.exported_json" })
    )
  })

  it("exportPdf: exports session as PDF", () => {
    renderShortcuts()
    capturedHandlers.exportPdf(fakeEvent())
    expect(mocks.exportSessionAsPdf).toHaveBeenCalledWith(sessions[0])
  })

  it("export: no-op when currentSessionId matches no session", () => {
    renderShortcuts({ currentSessionId: "nonexistent" })
    capturedHandlers.exportJson(fakeEvent())
    expect(mocks.exportSessionAsJson).not.toHaveBeenCalled()
  })

  it("clearChat: only requests confirmation, deleting nothing yet", () => {
    const { result } = renderShortcuts()
    act(() => capturedHandlers.clearChat(fakeEvent()))

    expect(result.current.clearChatPending).toBe(true)
    expect(mockDeleteSession).not.toHaveBeenCalled()
    expect(mockCreateSession).not.toHaveBeenCalled()
  })

  it("clearChat: awaits delete before creating a session and toasting", async () => {
    const order: string[] = []
    let release: () => void = () => undefined
    mockDeleteSession.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = () => {
            order.push("deleted")
            resolve()
          }
        })
    )
    mockCreateSession.mockImplementationOnce(async () => {
      order.push("created")
      return "n"
    })

    const { result } = renderShortcuts()
    let done: Promise<void> = Promise.resolve()
    act(() => {
      done = result.current.confirmClearChat()
    })
    expect(mockDeleteSession).toHaveBeenCalledWith("s1")
    expect(mockCreateSession).not.toHaveBeenCalled()

    await act(async () => {
      release()
      await done
    })
    expect(order).toEqual(["deleted", "created"])
    expect(mocks.toast).toHaveBeenCalledWith(
      expect.objectContaining({ description: "chat.shortcuts.cleared" })
    )
  })

  it("clearChat: no-op without a current session", () => {
    const { result } = renderShortcuts({ currentSessionId: null })
    act(() => capturedHandlers.clearChat(fakeEvent()))
    expect(result.current.clearChatPending).toBe(false)
  })
})
