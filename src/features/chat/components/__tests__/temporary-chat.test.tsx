import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import TemporaryChat from "../temporary-chat"

const mocks = vi.hoisted(() => ({
  readTemporaryPage: vi.fn(),
  streamTemporary: vi.fn()
}))

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))

vi.mock("@/features/model/hooks/use-provider-models", () => ({
  useProviderModels: () => ({
    selectedModel: "llama3",
    selectedProviderId: "ollama",
    selectedProviderBaseUrl: "http://localhost:11434",
    selectedProviderKnown: true
  })
}))

vi.mock("@/features/workspaces/store", () => ({
  useWorkspace: () => undefined
}))

vi.mock("../../lib/temporary-chat", () => ({
  acceptsLocalPages: () => true,
  LocalPageError: class LocalPageError extends Error {},
  readTemporaryPage: mocks.readTemporaryPage,
  streamTemporary: mocks.streamTemporary
}))

const composer = () => screen.getByRole("textbox", { name: "smart.private" })

const type = (text: string) =>
  fireEvent.change(composer(), { target: { value: text } })

/** Streams one reply and finishes. */
const answerWith = (reply: string) =>
  mocks.streamTemporary.mockImplementation(
    async (
      _target: unknown,
      _messages: unknown,
      _pages: unknown,
      _signal: AbortSignal,
      onText: (delta: string) => void
    ) => onText(reply)
  )

const sendMessage = async (text: string) => {
  type(text)
  fireEvent.click(screen.getByRole("button", { name: "smart.send" }))
  await waitFor(() => expect(mocks.streamTemporary).toHaveBeenCalled())
}

describe("TemporaryChat", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.readTemporaryPage.mockResolvedValue({
      url: "https://example.test/a",
      title: "Example page",
      text: "FULL PAGE BODY"
    })
  })

  it("keeps working when scrollIntoView returns a Promise", async () => {
    const scroll = vi
      .spyOn(Element.prototype, "scrollIntoView")
      .mockImplementation(
        () =>
          Promise.resolve() as unknown as ReturnType<Element["scrollIntoView"]>
      )
    try {
      answerWith("hello back")
      render(<TemporaryChat onClose={vi.fn()} />)
      await sendMessage("hi")
      expect(await screen.findByText("hello back")).toBeInTheDocument()
      expect(scroll).toHaveBeenCalled()
    } finally {
      scroll.mockRestore()
    }
  })

  it("closes straight away on Escape and the close button when empty", () => {
    const onClose = vi.fn()
    render(<TemporaryChat onClose={onClose} />)

    fireEvent.keyDown(composer(), { key: "Escape" })
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument()
  })

  it("closes straight away with the close button when empty", () => {
    const onClose = vi.fn()
    render(<TemporaryChat onClose={onClose} />)

    fireEvent.click(screen.getByRole("button", { name: "common.close" }))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument()
  })

  it("asks before closing with Escape once there are messages", async () => {
    const onClose = vi.fn()
    answerWith("hello back")
    render(<TemporaryChat onClose={onClose} />)
    await sendMessage("hi")
    await screen.findByText("hello back")

    fireEvent.keyDown(composer(), { key: "Escape" })

    expect(await screen.findByRole("alertdialog")).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
  })

  it("asks before closing with the close button, and closes on confirm", async () => {
    const onClose = vi.fn()
    answerWith("hello back")
    render(<TemporaryChat onClose={onClose} />)
    await sendMessage("hi")
    await screen.findByText("hello back")

    fireEvent.click(screen.getByRole("button", { name: "common.close" }))
    const dialog = await screen.findByRole("alertdialog")
    expect(onClose).not.toHaveBeenCalled()

    const confirm = Array.from(dialog.querySelectorAll("button")).find(
      (button) => button.textContent === "common.close"
    ) as HTMLButtonElement
    fireEvent.click(confirm)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it("keeps the chat open when closing is cancelled", async () => {
    const onClose = vi.fn()
    answerWith("hello back")
    render(<TemporaryChat onClose={onClose} />)
    await sendMessage("hi")
    await screen.findByText("hello back")

    fireEvent.keyDown(composer(), { key: "Escape" })
    fireEvent.click(
      await screen.findByRole("button", { name: "common.cancel" })
    )

    await waitFor(() =>
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument()
    )
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByText("hello back")).toBeInTheDocument()
  })

  it("shows an attached page as a title chip but sends its text", async () => {
    answerWith("ok")
    render(<TemporaryChat onClose={vi.fn()} />)
    fireEvent.click(screen.getByRole("button", { name: "smart.attachLocal" }))
    await screen.findByRole("button", { name: "smart.detach" })

    await sendMessage("summarise")
    await screen.findByText("ok")

    const sent = mocks.streamTemporary.mock.calls[0][1] as { content: string }[]
    expect(sent[0].content).toBe("summarise\n\nExample page\nFULL PAGE BODY")
    expect(screen.getAllByText("Example page")).toHaveLength(1)
    expect(screen.queryByText(/FULL PAGE BODY/)).not.toBeInTheDocument()
    expect(screen.getByText("summarise")).toBeInTheDocument()
  })

  it("keeps the partial answer when Stop is pressed", async () => {
    mocks.streamTemporary.mockImplementation(
      (
        _target: unknown,
        _messages: unknown,
        _pages: unknown,
        signal: AbortSignal,
        onText: (delta: string) => void
      ) =>
        new Promise((_resolve, reject) => {
          onText("partial ans")
          signal.addEventListener("abort", () => reject(signal.reason))
        })
    )
    render(<TemporaryChat onClose={vi.fn()} />)
    type("question")
    fireEvent.click(screen.getByRole("button", { name: "smart.send" }))
    await screen.findByText("partial ans")

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "smart.stop" }))
    })

    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "smart.send" })
      ).toBeInTheDocument()
    )
    expect(screen.getByText("partial ans")).toBeInTheDocument()
    expect(screen.getByText("question")).toBeInTheDocument()
    expect(composer()).toHaveValue("")
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
  })

  it("drops the question when Stop is pressed before any answer arrives", async () => {
    mocks.streamTemporary.mockImplementation(
      (
        _target: unknown,
        _messages: unknown,
        _pages: unknown,
        signal: AbortSignal
      ) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason))
        })
    )
    render(<TemporaryChat onClose={vi.fn()} />)
    type("question")
    fireEvent.click(screen.getByRole("button", { name: "smart.send" }))
    await screen.findByRole("button", { name: "smart.stop" })

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "smart.stop" }))
    })

    await waitFor(() =>
      expect(document.querySelector("[data-message-body]")).toBeNull()
    )
    expect(composer()).toHaveValue("question")
  })
})
