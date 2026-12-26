import { act, renderHook } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({ sync: vi.fn(async () => undefined) }))

vi.mock("@/lib/repositories/chat-history")
vi.mock("@/features/sessions/stores/session-sync", () => ({
  announceWrites: <Actions>(actions: Actions) => actions,
  syncFromStorage: mocks.sync
}))

import { chatSessionStore } from "@/features/sessions/stores/chat-session-store"
import { createTemporaryChatId } from "@/lib/temporary-chat"
import { useChatTabAddress } from "../use-chat-tab-address"

const chat = (id: string) => ({
  id,
  title: id,
  createdAt: 1,
  updatedAt: 1,
  messages: []
})
const showAt = (path: string) => window.history.replaceState(null, "", path)
const ask = async (id: string) => {
  showAt(`/sidepanel.html?view=tab#chat=${id}`)
  await act(async () => {
    window.dispatchEvent(new Event("hashchange"))
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  showAt("/sidepanel.html?view=tab#chat=a")
  chatSessionStore.setState({
    sessions: [chat("a"), chat("b")],
    currentSessionId: "a",
    hydrated: true
  })
})
afterEach(() => showAt("/"))

it("shows the chat another surface asked for", async () => {
  renderHook(() => useChatTabAddress())
  await ask("b")
  expect(chatSessionStore.getState().currentSessionId).toBe("b")
  expect(mocks.sync).not.toHaveBeenCalled()
})

it("reads storage first for a chat made in the panel since", async () => {
  mocks.sync.mockImplementationOnce(async () => {
    chatSessionStore.setState({ sessions: [chat("a"), chat("c")] })
    return undefined
  })
  renderHook(() => useChatTabAddress())
  await ask("c")
  expect(chatSessionStore.getState().currentSessionId).toBe("c")
})

it("puts the address back for a chat that does not exist", async () => {
  renderHook(() => useChatTabAddress())
  await ask("missing")
  expect(chatSessionStore.getState().currentSessionId).toBe("a")
  expect(window.location.hash).toBe("#chat=a")
})

it("follows the chat picked in the tab, so a reload keeps it", () => {
  renderHook(() => useChatTabAddress())
  act(() => chatSessionStore.setState({ currentSessionId: "b" }))
  expect(window.location.hash).toBe("#chat=b")
})

it("never puts a temporary chat in the address, which the browser saves", () => {
  const id = createTemporaryChatId()
  chatSessionStore.setState({ sessions: [chat(id), chat("a")] })
  renderHook(() => useChatTabAddress())
  act(() => chatSessionStore.setState({ currentSessionId: id }))
  expect(window.location.hash).toBe("")
})

it("leaves the side panel's address alone", () => {
  showAt("/sidepanel.html")
  renderHook(() => useChatTabAddress())
  act(() => chatSessionStore.setState({ currentSessionId: "b" }))
  expect(window.location.hash).toBe("")
})
