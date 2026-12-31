import { fireEvent, render, screen } from "@testing-library/react"
import { useState } from "react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { ChatInputBox } from "@/features/chat/components/chat-input-box"
import { loadStreamStore } from "@/features/chat/stores/load-stream-store"

const composer = vi.hoisted(() => ({
  focusRequest: 0,
  input: "",
  setInput: vi.fn()
}))

vi.mock("@/features/chat/hooks/use-selection-handoff", () => ({
  useSelectionHandoff: vi.fn()
}))

/*
 * The context sheet holds the chat instruction, which reads the session store.
 * Without this, mounting the sheet reaches SQLite through the persistence
 * client and the test logs an unhandled rejection it never asked for.
 */
vi.mock("@/features/sessions/stores/chat-session-store", () => ({
  chatSessionStore: { getState: () => ({ currentSessionId: "open" }) },
  useChatSessionStore: () => "open",
  useChatSessions: () => ({
    currentSessionId: undefined,
    sessions: [],
    setSessionSystemPrompt: vi.fn()
  })
}))

vi.mock("@plasmohq/storage/hook", () => ({
  useStorage: () => [false, vi.fn()]
}))

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) =>
      ({
        "chat.input.placeholder": "Type a message or ctrl + /"
      })[key] ?? key
  })
}))

vi.mock("@/features/chat/components/chat-input/chat-input-toolbar", () => ({
  ChatInputToolbar: ({ contextControls = true }) => (
    <div>toolbar{contextControls ? " context-menu" : ""}</div>
  )
}))

vi.mock("@/components/layout/composer-shell", () => ({
  ComposerShell: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  )
}))

vi.mock("@/features/chat/components/send-or-stop-button", () => ({
  SendOrStopButton: () => <button type="button">send</button>
}))

vi.mock("@/features/chat/hooks/use-session-metrics-preference", () => ({
  useSessionMetricsPreference: () => [false, vi.fn()]
}))

vi.mock("@/features/chat/stores/chat-input-store", () => ({
  useComposerScope: () => "chat",
  useComposerAdoptsDraft: () => false,
  useChatInput: () => ({
    input: composer.input,
    setInput: composer.setInput,
    appendInput: vi.fn()
  }),
  useComposerUi: () => {
    const [promptLibraryOpen, setPromptLibraryOpen] = useState(false)
    const [attachmentSheetOpen, setAttachmentSheetOpen] = useState(false)
    const [focused, setFocused] = useState(false)
    return {
      promptLibraryOpen,
      attachmentSheetOpen,
      focused,
      focusRequest: composer.focusRequest,
      setPromptLibraryOpen,
      setAttachmentSheetOpen,
      setFocused
    }
  }
}))

vi.mock("@/features/file-upload/hooks/use-file-upload", () => ({
  useFileUpload: () => ({
    processFiles: vi.fn(),
    processingStates: [],
    clearProcessingState: vi.fn(),
    releaseProcessingState: vi.fn(),
    clearAllProcessingStates: vi.fn()
  })
}))

vi.mock("@/features/model/hooks/use-selected-model-capabilities", () => ({
  useSelectedModelCapabilities: () => ({
    capabilities: null,
    isResolving: false
  })
}))

vi.mock("@/features/chat/hooks/use-image-attachments", () => ({
  useImageAttachments: () => ({
    images: [],
    addFiles: vi.fn(),
    remove: vi.fn(),
    clear: vi.fn()
  })
}))

vi.mock("@/features/prompt/components/prompt-selector-sheet", () => ({
  PromptSelectorSheet: () => <dialog open>Prompt sheet open</dialog>
}))

vi.mock("@/features/prompt/hooks/use-prompt-templates", () => ({
  usePromptTemplates: () => ({ templates: [], incrementUsageCount: vi.fn() })
}))

vi.mock("@/features/tabs/hooks/use-tab-contents", () => ({
  useTabContents: () => ({ loadingIds: {} })
}))

vi.mock("@/features/tabs/stores/selected-tabs-store", () => ({
  useSelectedTabs: () => ({ selectedTabIds: [] })
}))

vi.mock("@/hooks/use-auto-resize-textarea", () => ({
  useAutoResizeTextarea: vi.fn()
}))

vi.mock("@/hooks/use-keyboard-shortcuts", () => ({
  useKeyboardShortcuts: vi.fn()
}))

vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: vi.fn() })
}))

describe("ChatInputBox", () => {
  beforeEach(() => {
    vi.stubGlobal("chrome", {
      runtime: {
        connect: vi.fn(() => ({
          onMessage: {
            addListener: vi.fn(),
            removeListener: vi.fn()
          },
          disconnect: vi.fn()
        })),
        onMessage: {
          addListener: vi.fn(),
          removeListener: vi.fn()
        }
      }
    })
  })

  it("opens prompt sheet on ctrl slash", async () => {
    render(<ChatInputBox onSend={vi.fn()} stopGeneration={vi.fn()} />)

    fireEvent.keyDown(
      screen.getByPlaceholderText("Type a message or ctrl + /"),
      {
        key: "/",
        ctrlKey: true
      }
    )

    expect(await screen.findByText("Prompt sheet open")).toBeInTheDocument()
  })

  it("opens prompt sheet on cmd slash, for macOS", async () => {
    render(<ChatInputBox onSend={vi.fn()} stopGeneration={vi.fn()} />)

    fireEvent.keyDown(
      screen.getByPlaceholderText("Type a message or ctrl + /"),
      { key: "/", metaKey: true }
    )

    expect(await screen.findByText("Prompt sheet open")).toBeInTheDocument()
  })

  it("does not open the prompt sheet for a plain slash", () => {
    render(<ChatInputBox onSend={vi.fn()} stopGeneration={vi.fn()} />)

    fireEvent.keyDown(
      screen.getByPlaceholderText("Type a message or ctrl + /"),
      { key: "/" }
    )

    expect(screen.queryByText("Prompt sheet open")).not.toBeInTheDocument()
  })

  /**
   * Something outside the input — a run's card offering to ask about it —
   * has no ref to focus through, so it asks the store and the box answers.
   */
  it("takes the caret when something asks for it", () => {
    composer.focusRequest = 0
    const { rerender } = render(
      <ChatInputBox onSend={vi.fn()} stopGeneration={vi.fn()} />
    )
    const field = screen.getByPlaceholderText("Type a message or ctrl + /")
    field.blur()
    expect(document.activeElement).not.toBe(field)

    composer.focusRequest = 1
    rerender(<ChatInputBox onSend={vi.fn()} stopGeneration={vi.fn()} />)

    expect(document.activeElement).toBe(field)
  })

  it("does not send, and stops nothing, while another chat is answering", () => {
    loadStreamStore.setState({ isStreaming: true, answeringSessionId: "other" })
    const onSend = vi.fn()
    const stopGeneration = vi.fn()
    render(<ChatInputBox onSend={onSend} stopGeneration={stopGeneration} />)

    fireEvent.keyDown(
      screen.getByPlaceholderText("Type a message or ctrl + /"),
      { key: "Enter" }
    )

    expect(onSend).not.toHaveBeenCalled()
    expect(stopGeneration).not.toHaveBeenCalled()
    loadStreamStore.setState({ isStreaming: false, answeringSessionId: null })
  })

  it("does not send on the Enter that commits an IME candidate", () => {
    const onSend = vi.fn()
    render(<ChatInputBox onSend={onSend} stopGeneration={vi.fn()} />)
    const field = screen.getByPlaceholderText("Type a message or ctrl + /")

    fireEvent.keyDown(field, { key: "Enter", keyCode: 229 })
    fireEvent.keyDown(field, { key: "Enter", isComposing: true })

    expect(onSend).not.toHaveBeenCalled()
  })
})
