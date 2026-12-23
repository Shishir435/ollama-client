import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { ChatImportDialog } from "@/features/privacy/components/chat-import-dialog"
import { useChatImport } from "@/features/privacy/hooks/use-chat-import"
import { MESSAGE_KEYS } from "@/lib/constants"
import openWebUi from "../../../../../e2e/chromium/fixtures/chat-exports/open-webui.json"

const mocks = vi.hoisted(() => ({
  memoryEnabled: true,
  addImportedChats: vi.fn(),
  requestMessageIndexing: vi.fn(async () => {}),
  sendMessage: vi.fn(async () => undefined)
}))
vi.mock("react-i18next", () => {
  const t = (key: string) => key
  return { useTranslation: () => ({ t }) }
})
vi.mock("@/hooks/use-setting", () => ({
  useSetting: () => [mocks.memoryEnabled, vi.fn()]
}))
vi.mock("@/lib/browser-api", () => ({
  browser: { runtime: { sendMessage: mocks.sendMessage } }
}))
vi.mock("@/lib/sqlite/db", () => ({ flushSave: async () => {} }))
vi.mock("@/lib/repositories/imported-chats", () => ({
  listSessionIds: async () => new Set(),
  addImportedChats: mocks.addImportedChats
}))
vi.mock("@/protocol/embedding-client", () => ({
  requestMessageIndexing: mocks.requestMessageIndexing
}))

const onBackup = vi.fn()
const Harness = () => {
  const { state, open, start, cancel } = useChatImport(onBackup)
  return (
    <>
      <input
        type="file"
        data-testid="file"
        onChange={(event) => void open(event.target.files![0])}
      />
      <output>{state.step}</output>
      <ChatImportDialog
        state={state}
        onStart={(memory) => void start(memory)}
        onCancel={cancel}
      />
    </>
  )
}
const pick = (content: string) => {
  render(<Harness />)
  fireEvent.change(screen.getByTestId("file"), {
    target: { files: [new File([content], "anything.bin")] }
  })
}
const button = (key: string) => screen.findByRole("button", { name: key })
const KEY = "settings.chat_import"

describe("chat import dialog", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.memoryEnabled = true
    mocks.addImportedChats.mockImplementation(
      async (chats: { id: string }[]) => new Set(chats.map(({ id }) => id))
    )
  })

  it("shows what was found and writes nothing until the user agrees", async () => {
    pick(JSON.stringify(openWebUi))
    const confirm = await button(`${KEY}.confirm`)
    const counts = screen.getByTestId("chat-import-counts").textContent
    expect(counts).toContain(`${KEY}.count.chats2`)
    expect(counts).toContain(`${KEY}.count.messages8`)
    expect(counts).toContain(`${KEY}.skipped.broken1`)
    expect(counts).toContain(`${KEY}.left_out.file1`)
    expect(mocks.addImportedChats).not.toHaveBeenCalled()

    fireEvent.click(confirm)
    await screen.findByText(`${KEY}.title.finished`)
    expect(mocks.addImportedChats).toHaveBeenCalledWith(expect.any(Array), {
      memory: false
    })
    expect(mocks.sendMessage).toHaveBeenCalledWith({
      type: MESSAGE_KEYS.APP.CHATS_IMPORTED
    })
    expect(mocks.requestMessageIndexing).not.toHaveBeenCalled()
  })

  it("closes on cancel without writing", async () => {
    pick(JSON.stringify(openWebUi))
    fireEvent.click(await button("common.cancel"))
    await screen.findByText("idle")
    expect(mocks.addImportedChats).not.toHaveBeenCalled()
  })

  it("starts indexing only when the user switches it on", async () => {
    pick(JSON.stringify(openWebUi))
    fireEvent.click(await screen.findByRole("switch"))
    fireEvent.click(await button(`${KEY}.confirm`))
    await screen.findByText(`${KEY}.title.finished`)
    expect(mocks.addImportedChats).toHaveBeenCalledWith(expect.any(Array), {
      memory: true
    })
    expect(mocks.requestMessageIndexing).toHaveBeenCalledOnce()
  })

  it("offers no memory switch when memory is off", async () => {
    mocks.memoryEnabled = false
    pick(JSON.stringify(openWebUi))
    await button(`${KEY}.confirm`)
    expect(screen.queryByRole("switch")).toBeNull()
  })

  it("stops a running import and says what stayed", async () => {
    let finish!: () => void
    mocks.addImportedChats.mockImplementation(
      (chats: { id: string }[]) =>
        new Promise((resolve) => {
          finish = () => resolve(new Set(chats.map(({ id }) => id)))
        })
    )
    const many = Array.from({ length: 120 }, (_, i) => ({
      ...openWebUi[1],
      id: `chat-${i}`
    }))
    pick(JSON.stringify(many))
    fireEvent.click(await button(`${KEY}.confirm`))
    await waitFor(() => expect(mocks.addImportedChats).toHaveBeenCalledOnce())
    fireEvent.click(await button(`${KEY}.stop`))
    await act(async () => finish())
    await screen.findByText(`${KEY}.title.cancelled`)
    expect(screen.getByTestId("chat-import-counts").textContent).toContain(
      `${KEY}.count.chats50`
    )
    expect(mocks.addImportedChats).toHaveBeenCalledOnce()
  })

  it("explains a file it cannot use", async () => {
    pick("<html></html>")
    await screen.findByText(`${KEY}.error.unrecognized`)
    fireEvent.click(await button("common.close"))
    await screen.findByText("idle")
  })

  it("says so when the file holds nothing to add", async () => {
    pick("[]")
    await screen.findByText(`${KEY}.title.nothing`)
    expect(screen.queryByText(`${KEY}.confirm`)).toBeNull()
  })
})
