import { act, renderHook } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { loadStreamStore } from "@/features/chat/stores/load-stream-store"
import type { ChatMessage } from "@/types"

const mocks = vi.hoisted(() => ({
  getActiveTurnId: vi.fn(),
  loadSessionMessages: vi.fn(async () => undefined),
  sync: vi.fn(async () => undefined),
  listener: undefined as ((sessionId?: string) => void) | undefined
}))

vi.mock("@/lib/repositories/turn-runs", () => ({
  getActiveTurnId: mocks.getActiveTurnId
}))
vi.mock("@/features/sessions/stores/chat-session-store", () => ({
  chatSessionStore: {
    getState: () => ({ loadSessionMessages: mocks.loadSessionMessages })
  }
}))
vi.mock("@/features/sessions/stores/session-sync", () => ({
  onChatsChangedElsewhere: (listener: (sessionId?: string) => void) => {
    mocks.listener = listener
    return () => {
      mocks.listener = undefined
    }
  },
  syncFromStorage: mocks.sync
}))

import { useSharedChat } from "../use-shared-chat"

const question: ChatMessage = { id: 1, role: "user", content: "Why?" }
const running: ChatMessage = {
  id: 2,
  role: "assistant",
  content: "Bec",
  done: false,
  model: "llama3"
}

const followStream = vi.fn(() => true)
const unfollowStream = vi.fn()

const mount = (messages: ChatMessage[], sessionId = "a") =>
  renderHook(
    (props: { messages: ChatMessage[]; sessionId: string }) =>
      useSharedChat({ ...props, followStream, unfollowStream }),
    { initialProps: { messages, sessionId } }
  )

const setBusy = (busy: boolean) =>
  act(() => loadStreamStore.setState({ isLoading: busy, isStreaming: busy }))

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  followStream.mockReturnValue(true)
  loadStreamStore.setState({ isLoading: false, isStreaming: false })
})
afterEach(() => {
  vi.useRealTimers()
})

it("follows an answer another surface is writing", async () => {
  mocks.getActiveTurnId.mockResolvedValue("turn-1")
  mount([question, running])
  await vi.advanceTimersByTimeAsync(100)

  expect(mocks.getActiveTurnId).toHaveBeenCalledWith("a", 2)
  expect(followStream).toHaveBeenCalledExactlyOnceWith("turn-1", {
    model: "llama3",
    messages: [question],
    sessionId: "a",
    generatedMessage: running
  })
  await vi.runAllTimersAsync()
  expect(followStream).toHaveBeenCalledOnce()
})

it("looks again when the run is not recorded yet", async () => {
  mocks.getActiveTurnId
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce("turn-1")
  mount([question, running])

  await vi.advanceTimersByTimeAsync(100)
  expect(followStream).not.toHaveBeenCalled()
  expect(mocks.loadSessionMessages).toHaveBeenCalledWith("a", {
    refresh: true
  })

  await vi.advanceTimersByTimeAsync(200)
  expect(followStream).toHaveBeenCalledOnce()
})

it("gives up on an answer nothing is writing", async () => {
  mocks.getActiveTurnId.mockResolvedValue(null)
  mount([question, running])
  await vi.runAllTimersAsync()
  expect(mocks.getActiveTurnId).toHaveBeenCalledTimes(7)
  expect(followStream).not.toHaveBeenCalled()
})

it("leaves its own answer and finished ones alone", async () => {
  setBusy(true)
  const own = mount([question, running])
  await vi.runAllTimersAsync()
  own.unmount()
  setBusy(false)
  mount([question, { ...running, done: true }])
  await vi.runAllTimersAsync()

  expect(mocks.getActiveTurnId).not.toHaveBeenCalled()
})

it("lets go when another chat is opened", () => {
  const { rerender } = mount([question])
  expect(unfollowStream).not.toHaveBeenCalled()
  rerender({ messages: [], sessionId: "b" })
  expect(unfollowStream).toHaveBeenCalledOnce()
})

it("reads changes at once, and again after its own answer ends", () => {
  mount([question])
  mocks.listener?.("a")
  expect(mocks.sync).toHaveBeenCalledExactlyOnceWith(expect.anything(), "a")

  setBusy(true)
  mocks.listener?.("a")
  mocks.sync.mockClear()
  setBusy(false)
  expect(mocks.sync).toHaveBeenCalledOnce()
})

it("reads storage again when the page is looked at", () => {
  mount([question])
  document.dispatchEvent(new Event("visibilitychange"))
  expect(mocks.sync).toHaveBeenCalledOnce()
})

it("reads again after an answer that began during the read", async () => {
  let finish = () => {}
  mocks.sync.mockImplementationOnce(
    () => new Promise((resolve) => (finish = () => resolve(undefined)))
  )
  mount([question])
  act(() => mocks.listener?.("a"))
  setBusy(true)
  await act(async () => finish())
  expect(mocks.sync).toHaveBeenCalledOnce()
  setBusy(false)
  expect(mocks.sync).toHaveBeenCalledTimes(2)
})
