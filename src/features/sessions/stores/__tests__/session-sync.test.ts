import { beforeEach, describe, expect, it, vi } from "vitest"
import { loadStreamStore } from "@/features/chat/stores/load-stream-store"
import { createTemporaryChatId } from "@/lib/temporary-chat"
import type { ChatSession, ChatSessionState } from "@/types"

const channel = vi.hoisted(() => {
  const listeners = new Set<(event: { data: unknown }) => void>()
  const posted: unknown[] = []
  class FakeChannel {
    postMessage(data: unknown) {
      posted.push(data)
    }
    addEventListener(_: string, listener: (event: { data: unknown }) => void) {
      listeners.add(listener)
    }
    removeEventListener(
      _: string,
      listener: (event: { data: unknown }) => void
    ) {
      listeners.delete(listener)
    }
  }
  globalThis.BroadcastChannel = FakeChannel as never
  return { listeners, posted }
})

const stored = vi.hoisted(() => vi.fn())
vi.mock("@/lib/repositories/chat-history", () => ({
  getAllSessionsOrderedByRecency: stored
}))

import {
  announceWrites,
  onChatsChangedElsewhere,
  syncFromStorage
} from "../session-sync"

const chat = (id: string, extra: Partial<ChatSession> = {}): ChatSession => ({
  id,
  title: id,
  createdAt: 1,
  updatedAt: 1,
  ...extra
})

const createStore = (initial: Partial<ChatSessionState>) => {
  let state = {
    hydrated: true,
    sessions: [],
    currentSessionId: null,
    loadSessionMessages: vi.fn(async () => undefined),
    refreshSessions: vi.fn(async () => undefined),
    ...initial
  } as unknown as ChatSessionState
  return {
    getState: () => state,
    setState: (partial: Partial<ChatSessionState>) => {
      state = { ...state, ...partial }
    }
  }
}

beforeEach(() => {
  channel.posted.length = 0
  stored.mockReset()
  loadStreamStore.setState({ isLoading: false, isStreaming: false })
})

describe("announcing writes", () => {
  it("names the chat after its write lands, not before", async () => {
    let land = () => {}
    const addMessage: ChatSessionState["addMessage"] = vi.fn(
      () =>
        new Promise<number>((resolve) => {
          land = () => resolve(7)
        })
    )
    const actions = announceWrites({ addMessage })

    const added = actions.addMessage("a", {} as never)
    expect(channel.posted).toEqual([])
    land()

    await expect(added).resolves.toBe(7)
    expect(channel.posted).toEqual([{ sessionId: "a" }])
  })

  it("tells nobody about a temporary chat", async () => {
    const actions = announceWrites({
      addMessage: vi.fn<ChatSessionState["addMessage"]>(async () => 7)
    })
    await actions.addMessage(createTemporaryChatId(), {} as never)
    expect(channel.posted).toEqual([])
  })

  it("stays quiet for text that is only redrawn, and for a failed write", async () => {
    const actions = announceWrites<
      Pick<ChatSessionState, "updateMessage" | "deleteSession">
    >({
      updateMessage: vi.fn(async () => undefined),
      deleteSession: vi.fn(async () => {
        throw new Error("locked")
      })
    })

    await actions.updateMessage(1, {}, true)
    await expect(actions.deleteSession("a")).rejects.toThrow("locked")
    expect(channel.posted).toEqual([])

    await actions.updateMessage(1, {})
    expect(channel.posted).toHaveLength(1)
  })

  it("tells listeners which chat changed until they leave", () => {
    const listener = vi.fn()
    const stop = onChatsChangedElsewhere(listener)
    for (const notify of channel.listeners) notify({ data: { sessionId: "a" } })
    expect(listener).toHaveBeenCalledWith("a")
    stop()
    expect(channel.listeners.size).toBe(0)
  })
})

describe("syncFromStorage", () => {
  it("adds, renames and drops chats, and re-reads the open one", async () => {
    const messages = [{ id: 1, role: "user" as const, content: "hi" }]
    const store = createStore({
      sessions: [chat("a", { messages }), chat("gone")],
      currentSessionId: "a"
    })
    stored.mockResolvedValue([chat("new"), chat("a", { title: "Renamed" })])

    await syncFromStorage(store, "a")

    expect(store.getState().sessions).toEqual([
      chat("new"),
      expect.objectContaining({ id: "a", title: "Renamed", messages })
    ])
    expect(store.getState().loadSessionMessages).toHaveBeenCalledWith("a", {
      refresh: true
    })
  })

  it("does not re-read the open chat for a change to another", async () => {
    const store = createStore({ sessions: [chat("a")], currentSessionId: "a" })
    stored.mockResolvedValue([chat("a"), chat("b")])

    await syncFromStorage(store, "b")

    expect(store.getState().sessions.map(({ id }) => id)).toEqual(["a", "b"])
    expect(store.getState().loadSessionMessages).not.toHaveBeenCalled()
  })

  it("never replaces an answer that is still streaming here", async () => {
    loadStreamStore.setState({ isLoading: true, isStreaming: true })
    const store = createStore({ sessions: [chat("a")], currentSessionId: "a" })
    stored.mockResolvedValue([chat("a")])

    await syncFromStorage(store, "a")

    expect(store.getState().loadSessionMessages).not.toHaveBeenCalled()
  })

  it("keeps a chat made, and one removed, while storage was being read", async () => {
    const store = createStore({ sessions: [chat("a"), chat("b")] })
    stored.mockImplementation(async () => {
      store.setState({ sessions: [chat("mine"), chat("a")] })
      return [chat("a"), chat("b")]
    })

    await syncFromStorage(store)

    expect(store.getState().sessions.map(({ id }) => id)).toEqual(["mine", "a"])
  })

  it("moves on when the open chat was deleted elsewhere", async () => {
    const store = createStore({ sessions: [chat("a")], currentSessionId: "a" })
    stored.mockResolvedValue([chat("b")])

    await syncFromStorage(store, "a")

    expect(store.getState().refreshSessions).toHaveBeenCalledOnce()
    expect(store.getState().loadSessionMessages).not.toHaveBeenCalled()
  })

  it("keeps an open temporary chat, which storage never lists", async () => {
    const id = createTemporaryChatId()
    const messages = [{ id: 1, role: "user" as const, content: "hi" }]
    const store = createStore({
      sessions: [chat(id, { messages }), chat("a")],
      currentSessionId: id
    })
    stored.mockResolvedValue([chat("a"), chat("b")])

    await syncFromStorage(store, "b")

    expect(store.getState().sessions).toEqual([
      chat(id, { messages }),
      chat("a"),
      chat("b")
    ])
    expect(store.getState().refreshSessions).not.toHaveBeenCalled()
  })

  it("waits for the first load, and survives a failed read", async () => {
    await syncFromStorage(createStore({ hydrated: false }))
    expect(stored).not.toHaveBeenCalled()

    const store = createStore({ sessions: [] })
    stored.mockRejectedValueOnce(new Error("busy"))
    await syncFromStorage(store)
    stored.mockResolvedValue([chat("a")])
    await syncFromStorage(store)
    expect(store.getState().sessions).toHaveLength(1)
  })
})
