import { act, fireEvent, render, screen, within } from "@testing-library/react"
import { useState } from "react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { ChatInputBox } from "@/features/chat/components/chat-input-box"

const composer = vi.hoisted(() => ({
  focusRequest: 0,
  input: "what does the PDF say?",
  setInput: vi.fn(),
  setState: vi.fn(),
  stagedSummaryPage: undefined as { title: string; content: string } | undefined
}))

const attachments = vi.hoisted(() => ({
  processingStates: [] as Array<Record<string, unknown>>,
  images: [] as Array<Record<string, unknown>>,
  processFiles: vi.fn(),
  clearProcessingState: vi.fn(),
  releaseProcessingState: vi.fn(),
  clearAllProcessingStates: vi.fn(),
  removeImage: vi.fn(),
  clearImages: vi.fn(),
  toast: vi.fn()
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
    t: (key: string, values?: { name?: string; status?: string }) =>
      key === "file_upload.preview.aria_label"
        ? `${values?.name}, ${values?.status}`
        : key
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
  SendOrStopButton: ({
    onSend,
    disabledSend,
    sendLabel
  }: {
    onSend: () => void
    disabledSend?: boolean
    sendLabel?: string
  }) => (
    <button type="button" disabled={disabledSend} onClick={onSend}>
      {sendLabel ?? "send"}
    </button>
  )
}))

vi.mock("@/features/chat/hooks/use-session-metrics-preference", () => ({
  useSessionMetricsPreference: () => [false, vi.fn()]
}))

vi.mock("@/features/chat/stores/chat-input-store", () => ({
  chatInputStore: { setState: composer.setState },
  useComposerScope: () => "chat",
  useComposerAdoptsDraft: () => false,
  useChatInput: () => ({
    input: composer.input,
    stagedSummaryPage: composer.stagedSummaryPage,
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

vi.mock("@/features/chat/stores/load-stream-store", () => ({
  useLoadStream: () => ({ isLoading: false })
}))

vi.mock("@/features/file-upload/hooks/use-file-upload", () => ({
  useFileUpload: () => ({
    processFiles: attachments.processFiles,
    processingStates: attachments.processingStates,
    clearProcessingState: attachments.clearProcessingState,
    releaseProcessingState: attachments.releaseProcessingState,
    clearAllProcessingStates: attachments.clearAllProcessingStates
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
    images: attachments.images,
    addFiles: vi.fn(),
    remove: attachments.removeImage,
    clear: attachments.clearImages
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
  useToast: () => ({ toast: attachments.toast })
}))

const pdf = new File(["%PDF"], "report.pdf", { type: "application/pdf" })
const notes = new File(["notes"], "notes.txt", { type: "text/plain" })
const processed = (file: File) => ({
  text: "body",
  metadata: { fileName: file.name, fileId: file.name }
})
const image = {
  imageId: "img-1",
  fileName: "shot.png",
  mimeType: "image/png",
  base64: "AAAA"
}

describe("ChatInputBox attachments on send", () => {
  beforeEach(() => {
    composer.stagedSummaryPage = undefined
    vi.clearAllMocks()
    attachments.processingStates = []
    attachments.images = []
    vi.stubGlobal("chrome", {
      runtime: {
        connect: vi.fn(() => ({
          onMessage: { addListener: vi.fn(), removeListener: vi.fn() },
          disconnect: vi.fn()
        })),
        onMessage: { addListener: vi.fn(), removeListener: vi.fn() }
      }
    })
  })

  it("shows the staged page title and offers to remove the source", () => {
    composer.stagedSummaryPage = { title: "Annual report", content: "Text" }
    const onSend = vi.fn()
    render(<ChatInputBox onSend={onSend} stopGeneration={vi.fn()} />)
    expect(screen.getByText("Annual report")).toBeTruthy()
    fireEvent.click(
      screen.getByRole("button", { name: "welcome.prompts.summarize.remove" })
    )
    expect(composer.setState).toHaveBeenCalledWith({
      stagedSummaryPage: undefined,
      pageReadRequest: undefined
    })
    expect(onSend).not.toHaveBeenCalled()
  })

  it("shows a file still being read and holds Enter and Send until it is ready", async () => {
    attachments.processingStates = [{ file: pdf, status: "processing" }]
    const onSend = vi.fn()
    render(<ChatInputBox onSend={onSend} stopGeneration={vi.fn()} />)

    expect(
      screen.getByRole("listitem", {
        name: "report.pdf, file_upload.preview.status.processing"
      })
    ).toBeInTheDocument()
    const send = screen.getByRole("button", {
      name: "chat.input.processing_files_button"
    })
    expect(send).toBeDisabled()

    await act(async () => {
      fireEvent.keyDown(screen.getByPlaceholderText("chat.input.placeholder"), {
        key: "Enter"
      })
    })

    expect(onSend).not.toHaveBeenCalled()
    expect(attachments.clearAllProcessingStates).not.toHaveBeenCalled()
    expect(attachments.clearProcessingState).not.toHaveBeenCalled()
    expect(attachments.toast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "chat.input.processing_files_title" })
    )
  })

  it("keeps ready attachments until the turn has stored the message", async () => {
    attachments.processingStates = [
      { file: notes, status: "success", result: processed(notes) }
    ]
    attachments.images = [image]
    const onSend = vi.fn()
    render(<ChatInputBox onSend={onSend} stopGeneration={vi.fn()} />)

    await act(async () => {
      fireEvent.keyDown(screen.getByPlaceholderText("chat.input.placeholder"), {
        key: "Enter"
      })
    })

    expect(onSend).toHaveBeenCalledTimes(1)
    const [, , files, images, onPersisted] = onSend.mock.calls[0]
    expect(files).toEqual([processed(notes)])
    expect(images).toEqual([image])
    /** A send refused before persistence (no model) never calls back: nothing is cleared. */
    expect(attachments.clearAllProcessingStates).not.toHaveBeenCalled()
    expect(attachments.releaseProcessingState).not.toHaveBeenCalled()
    expect(attachments.clearImages).not.toHaveBeenCalled()
    expect(attachments.removeImage).not.toHaveBeenCalled()

    act(() => onPersisted())

    /** Sent files are released, never cancelled: the stored message still needs their index. */
    expect(attachments.clearProcessingState).not.toHaveBeenCalled()
    expect(attachments.releaseProcessingState).toHaveBeenCalledTimes(1)
    expect(attachments.releaseProcessingState).toHaveBeenCalledWith(notes)
    expect(attachments.removeImage).toHaveBeenCalledWith("img-1")
  })

  it("stages every file as a chip, and a failed one blocks Send until it is retried or removed", async () => {
    const broken = new File(["?"], "broken.pdf", { type: "application/pdf" })
    attachments.processingStates = [
      { file: notes, status: "success", result: processed(notes) },
      { file: broken, status: "error", error: "unreadable" }
    ]
    attachments.images = [image]
    const onSend = vi.fn()
    render(<ChatInputBox onSend={onSend} stopGeneration={vi.fn()} />)

    expect(
      screen.getByRole("listitem", {
        name: "notes.txt, file_upload.preview.status.success"
      })
    ).toBeInTheDocument()
    expect(
      screen.getByRole("button", { name: "chat.input.images.remove" })
    ).toBeInTheDocument()
    const failed = screen.getByRole("listitem", {
      name: "file_upload.preview.aria_label_error"
    })
    expect(failed).toHaveAttribute("title", "unreadable")
    expect(
      screen.getByRole("button", { name: "chat.input.failed_files_button" })
    ).toBeDisabled()

    await act(async () => {
      fireEvent.keyDown(screen.getByPlaceholderText("chat.input.placeholder"), {
        key: "Enter"
      })
    })
    expect(onSend).not.toHaveBeenCalled()
    expect(attachments.toast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "chat.input.failed_files_title" })
    )

    const [retry, remove] = within(failed).getAllByRole("button")
    fireEvent.click(retry)
    expect(attachments.processFiles).toHaveBeenCalledWith([broken])
    fireEvent.click(remove)
    expect(attachments.clearProcessingState).toHaveBeenCalledWith(broken)
  })
})
