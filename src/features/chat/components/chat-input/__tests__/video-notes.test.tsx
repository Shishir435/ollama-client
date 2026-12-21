import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import VideoNotes from "../video-notes"

const mocks = vi.hoisted(() => ({
  readVideo: vi.fn(),
  generateNotes: vi.fn(),
  exportNotes: vi.fn(),
  downloadFile: vi.fn(),
  provider: {
    selectedModel: "llama3",
    selectedProviderId: "ollama",
    selectedProviderBaseUrl: "http://localhost:11434",
    selectedProviderKnown: true
  },
  sessionId: "session-1" as string | null
}))

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: { model?: string }) =>
      values?.model ? `${key}:${values.model}` : key
  })
}))

vi.mock("@/features/model/hooks/use-provider-models", () => ({
  useProviderModels: () => mocks.provider
}))

vi.mock("@/features/sessions/stores/chat-session-store", () => ({
  useChatSessions: () => ({ currentSessionId: mocks.sessionId })
}))

vi.mock("@/features/workspaces/store", () => ({
  useWorkspace: () => undefined
}))

vi.mock("@/features/chat/lib/direct-stream", () => ({
  LocalModelRequiredError: class LocalModelRequiredError extends Error {}
}))

vi.mock("@/features/chat/lib/video-reader", () => ({
  VideoError: class VideoError extends Error {},
  readVideo: mocks.readVideo,
  generateNotes: mocks.generateNotes,
  seekVideo: vi.fn()
}))

vi.mock("@/features/chat/lib/video-export", () => ({
  exportNotes: mocks.exportNotes,
  notesFilename: () => "notes.md"
}))

vi.mock("@/lib/exporters/utils", () => ({
  downloadFile: mocks.downloadFile
}))

vi.mock("@/components/lazy-markdown-renderer", () => ({
  LazyMarkdownRenderer: ({ content }: { content: string }) => (
    <div>{content}</div>
  )
}))

vi.mock("../video-prompt-editor", () => ({
  VideoPromptEditor: () => null
}))

type Update = (answer: string) => void
type GenerateArgs = [unknown, unknown, unknown, string, AbortSignal, Update]

/** Emits `text`, then fails once the caller aborts or immediately when told to. */
const generateThat = (text: string, how: "finish" | "error" | "hang") =>
  mocks.generateNotes.mockImplementation((...args: GenerateArgs) => {
    const [, , , , signal, onUpdate] = args
    if (text) onUpdate(text)
    if (how === "finish") return Promise.resolve(text)
    if (how === "error") return Promise.reject(new Error("boom"))
    return new Promise((_resolve, reject) =>
      signal.addEventListener("abort", () => reject(signal.reason))
    )
  })

let counter = 0
/** Each test watches its own video so the module-level note cache is isolated. */
const newSource = () => ({
  id: 1,
  url: `https://video.test/watch?v=${++counter}`,
  title: "A video"
})

const renderNotes = async (source = newSource()) => {
  const view = render(<VideoNotes source={source} />)
  await screen.findByRole("button", { name: "media.summary" })
  return { source, ...view }
}

const summarise = () =>
  fireEvent.click(screen.getByRole("button", { name: "media.summary" }))

describe("VideoNotes", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.sessionId = "session-1"
    mocks.provider.selectedModel = "llama3"
    mocks.provider.selectedProviderKnown = true
    mocks.readVideo.mockResolvedValue({
      cues: [
        { lineNumber: 1, seconds: 0, text: "hello there" },
        { lineNumber: 2, seconds: 5, text: "general kenobi" }
      ],
      chapters: []
    })
  })

  it("keeps the partial note when Stop is pressed", async () => {
    generateThat("half an answer", "hang")
    await renderNotes()
    summarise()

    const stop = await screen.findByRole("button", { name: "smart.stop" })
    await screen.findByText("half an answer")
    await act(async () => {
      fireEvent.click(stop)
    })

    await screen.findByRole("button", { name: "media.summary" })
    expect(screen.getByText("half an answer")).toBeInTheDocument()
    expect(
      screen.getByRole("button", { name: /media.notesTab · 1/ })
    ).toBeInTheDocument()
    expect(screen.getByText(/media.partialTitle/)).toBeInTheDocument()
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
  })

  it("keeps the partial note and reports the error when generation fails", async () => {
    generateThat("some of it", "error")
    await renderNotes()
    summarise()

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "smart.sendError"
    )
    expect(screen.getByText("some of it")).toBeInTheDocument()
    expect(
      screen.getByRole("button", { name: /media.notesTab · 1/ })
    ).toBeInTheDocument()
  })

  it("saves nothing when generation fails before any text", async () => {
    generateThat("", "error")
    await renderNotes()
    summarise()

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "smart.sendError"
    )
    expect(
      screen.getByRole("button", { name: /media.notesTab · 0/ })
    ).toBeInTheDocument()
    expect(screen.getByText("hello there")).toBeInTheDocument()
  })

  it("restores notes after unmount for the same video and session", async () => {
    generateThat("the summary", "finish")
    const first = await renderNotes()
    summarise()
    await screen.findByRole("button", { name: /media.notesTab · 1/ })
    first.unmount()

    const again = render(<VideoNotes source={first.source} />)
    expect(
      await screen.findByRole("button", { name: /media.notesTab · 1/ })
    ).toBeInTheDocument()
    again.unmount()

    mocks.sessionId = "session-2"
    render(<VideoNotes source={first.source} />)
    expect(
      await screen.findByRole("button", { name: /media.notesTab · 0/ })
    ).toBeInTheDocument()
  })

  it("asks to choose a model and disables summaries when none is selected", async () => {
    mocks.provider.selectedModel = ""
    await renderNotes()

    expect(screen.getByText("media.chooseModel")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "media.summary" })).toBeDisabled()
  })

  it("shows the model hint when one is selected", async () => {
    await renderNotes()
    expect(screen.getByText("media.hint:llama3")).toBeInTheDocument()
  })

  it("reports an export failure", async () => {
    generateThat("the summary", "finish")
    mocks.exportNotes.mockImplementation(() => {
      throw new Error("no export")
    })
    await renderNotes()
    summarise()

    fireEvent.click(await screen.findByRole("button", { name: "media.export" }))

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "media.exportError"
    )
    expect(mocks.downloadFile).not.toHaveBeenCalled()
  })

  it("downloads the notes when export works", async () => {
    generateThat("the summary", "finish")
    mocks.exportNotes.mockReturnValue("# notes")
    await renderNotes()
    summarise()

    fireEvent.click(await screen.findByRole("button", { name: "media.export" }))

    await waitFor(() =>
      expect(mocks.downloadFile).toHaveBeenCalledWith(
        expect.any(Blob),
        "notes.md"
      )
    )
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
  })

  it("moves focus to Stop when generating starts", async () => {
    generateThat("", "hang")
    await renderNotes()
    summarise()

    const stop = await screen.findByRole("button", { name: "smart.stop" })
    await waitFor(() => expect(stop).toHaveFocus())
  })

  it("leaves focus where the user put it while notes stream", async () => {
    let update: Update = () => {}
    mocks.generateNotes.mockImplementation((...args: GenerateArgs) => {
      update = args[5]
      return new Promise(() => {})
    })
    await renderNotes()
    summarise()
    const stop = await screen.findByRole("button", { name: "smart.stop" })
    await waitFor(() => expect(stop).toHaveFocus())
    const elsewhere = screen.getAllByRole("button").find((b) => b !== stop)!
    elsewhere.focus()
    act(() => update("First line"))
    await screen.findByText("First line")
    expect(elsewhere).toHaveFocus()
  })
})
