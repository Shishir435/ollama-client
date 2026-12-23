import { RPC_REQUEST_MESSAGE_TYPE } from "@ollama-client/contracts/rpc"
import { describe, expect, it, vi } from "vitest"
import { chatSessionStore } from "@/features/sessions/stores/chat-session-store"
import { MESSAGE_KEYS } from "@/lib/constants/keys"
import {
  createSidepanelRuntimeMessageListener,
  showImportedChats
} from "../runtime-message-listener"

const history = vi.hoisted(() => ({
  getAllSessionsOrderedByRecency: vi.fn()
}))
vi.mock("@/lib/repositories/chat-history", async (original) => ({
  ...(await original<typeof import("@/lib/repositories/chat-history")>()),
  ...history
}))

describe("sidepanel runtime message listener", () => {
  it("does not claim provider RPC response channels", () => {
    const listener = createSidepanelRuntimeMessageListener()

    expect(listener({ type: RPC_REQUEST_MESSAGE_TYPE })).toBeUndefined()
  })

  it("responds only to the SQLite flush message", async () => {
    const flush = vi.fn().mockResolvedValue(undefined)
    const listener = createSidepanelRuntimeMessageListener({ flush })

    await expect(
      listener({ type: MESSAGE_KEYS.APP.FLUSH_SQLITE })
    ).resolves.toEqual({ success: true })
    expect(flush).toHaveBeenCalledOnce()
  })

  it("reports flush failures without throwing transport errors", async () => {
    const listener = createSidepanelRuntimeMessageListener({
      flush: vi.fn().mockRejectedValue(new Error("disk unavailable"))
    })

    await expect(
      listener({ type: MESSAGE_KEYS.APP.FLUSH_SQLITE })
    ).resolves.toEqual({
      success: false,
      error: { status: 0, message: "disk unavailable" }
    })
  })

  it("adds imported chats to the list without claiming the message", async () => {
    const showImported = vi.fn().mockRejectedValue(new Error("closed"))
    const listener = createSidepanelRuntimeMessageListener({
      showImportedChats: showImported
    })
    expect(listener({ type: MESSAGE_KEYS.APP.CHATS_IMPORTED })).toBeUndefined()
    expect(showImported).toHaveBeenCalledOnce()
  })
})

describe("showImportedChats", () => {
  const session = (id: string, updatedAt: number, title = id) => ({
    id,
    title,
    createdAt: 1,
    updatedAt,
    messages: []
  })

  it("adds only unknown chats, by date, and keeps the open one as it is", async () => {
    const open = session("open", 5, "Unsaved title")
    history.getAllSessionsOrderedByRecency.mockResolvedValue([
      session("newer", 9),
      session("open", 5, "Stored title"),
      session("older", 2)
    ])
    chatSessionStore.setState({
      hydrated: true,
      sessions: [open],
      currentSessionId: "open"
    })
    await showImportedChats()
    const { sessions, currentSessionId } = chatSessionStore.getState()
    expect(sessions.map(({ id }) => id)).toEqual(["newer", "open", "older"])
    expect(sessions[1]).toBe(open)
    expect(currentSessionId).toBe("open")
  })

  it("leaves a panel that is still loading to read the list itself", async () => {
    history.getAllSessionsOrderedByRecency.mockResolvedValue([session("a", 1)])
    chatSessionStore.setState({ hydrated: false, sessions: [] })
    await showImportedChats()
    expect(chatSessionStore.getState().sessions).toEqual([])
  })
})
