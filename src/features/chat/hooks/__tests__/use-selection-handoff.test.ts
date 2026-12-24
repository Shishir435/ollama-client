import { act, renderHook, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  pending: undefined as unknown,
  inTab: false,
  setCurrentSessionId: vi.fn<(id: string) => Promise<void>>(),
  deleteSession: vi.fn(),
  session: { currentSessionId: "temporary" }
}))

vi.mock("@/lib/browser-api", () => {
  const event = { addListener: vi.fn(), removeListener: vi.fn() }
  return {
    browser: {
      runtime: {
        onMessage: event,
        connect: () => ({ onMessage: event, disconnect: vi.fn() })
      }
    }
  }
})
vi.mock("@/lib/plasmo-global-storage", () => ({
  getPlasmoStorageForKey: () => ({
    get: async () => mocks.pending,
    remove: async () => {
      mocks.pending = undefined
    },
    watch: vi.fn(),
    unwatch: vi.fn()
  })
}))
vi.mock("@/lib/chat-tab", () => ({
  isChatTab: () => mocks.inTab,
  focusOwnTab: async () => undefined,
  takesHandoff: async () => true
}))
vi.mock("@/features/workspaces/store", () => ({
  assignChat: vi.fn(),
  useWorkspaceStore: { getState: () => ({ active: null, catalog: {} }) }
}))
vi.mock("@/features/sessions/stores/chat-session-store", () => ({
  chatSessionStore: {
    getState: () => ({
      currentSessionId: mocks.session.currentSessionId,
      sessions: [{ id: SESSION }],
      refreshSessions: async () => undefined,
      setCurrentSessionId: mocks.setCurrentSessionId,
      deleteSession: mocks.deleteSession
    })
  }
}))

import { markHandoffTaken } from "@/features/chat/lib/taken-handoffs"
import { chatInputStore } from "@/features/chat/stores/chat-input-store"
import { useSelectionHandoff } from "../use-selection-handoff"

const SESSION = "6f9619ff-8b86-4d01-b42d-00cf4fc964ff"
const LOCK = `ollama-client:selection-handoff:${SESSION}`

const open = () => {
  const handlers = { onNewChat: vi.fn(), onError: vi.fn() }
  const { unmount } = renderHook(() =>
    useSelectionHandoff({ textareaRef: { current: null }, ...handlers })
  )
  return { ...handlers, close: unmount }
}
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 5)))

/** Another page of the extension that has the delivery until `letGo`. */
const holdElsewhere = () => {
  let letGo = () => {}
  void navigator.locks.request(
    LOCK,
    () =>
      new Promise<void>((resolve) => {
        letGo = resolve
      })
  )
  return () => letGo()
}

beforeEach(() => {
  localStorage.clear()
  mocks.pending = { text: "Quoted", sessionId: SESSION }
  mocks.inTab = false
  mocks.session.currentSessionId = "temporary"
  mocks.deleteSession.mockReset()
  mocks.setCurrentSessionId.mockReset().mockImplementation(async (id) => {
    mocks.session.currentSessionId = id
  })
  chatInputStore.setState({ input: "", selectionHandoffIds: [] })
})

describe("a selection sent to a new chat", () => {
  it("is held for this page while it asks about leaving a temporary chat", async () => {
    let cancel = () => {}
    mocks.setCurrentSessionId.mockImplementation(
      () =>
        new Promise((resolve) => {
          cancel = resolve
        })
    )
    open()
    await waitFor(() => expect(mocks.setCurrentSessionId).toHaveBeenCalled())
    const isFree = () =>
      navigator.locks.request(LOCK, { ifAvailable: true }, async (lock) =>
        Boolean(lock)
      )
    expect(await isFree()).toBe(false)

    cancel()
    await waitFor(() => expect(mocks.pending).toBeUndefined())
    expect(chatInputStore.getState().input).toBe("> Quoted\n")
    expect(mocks.deleteSession).toHaveBeenCalledWith(SESSION)
    expect(await isFree()).toBe(true)
  })

  it.each([true, false])(
    "is left alone once another page used it (in a tab: %s)",
    async (inTab) => {
      mocks.inTab = inTab
      const letGo = holdElsewhere()
      const { onError } = open()
      await settle()
      markHandoffTaken(SESSION)
      letGo()
      await settle()

      expect(mocks.setCurrentSessionId).not.toHaveBeenCalled()
      expect(chatInputStore.getState().input).toBe("")
      expect(onError).not.toHaveBeenCalled()
    }
  )

  it("is taken when the page that held it closed without using it", async () => {
    mocks.inTab = true
    const letGo = holdElsewhere()
    const { onNewChat } = open()
    await settle()
    expect(mocks.setCurrentSessionId).not.toHaveBeenCalled()
    letGo()

    await waitFor(() => expect(onNewChat).toHaveBeenCalled())
    expect(mocks.session.currentSessionId).toBe(SESSION)
    expect(chatInputStore.getState().input).toBe("> Quoted\n")
  })
})

describe("quoted text from the page menu", () => {
  const quote = { kind: "quote", id: SESSION, text: "Quoted" }

  it.each([true, false])(
    "goes to one chat when another page has it (in a tab: %s)",
    async (inTab) => {
      mocks.pending = quote
      mocks.inTab = inTab
      const letGo = holdElsewhere()
      open()
      await settle()
      markHandoffTaken(SESSION)
      letGo()
      await settle()

      expect(chatInputStore.getState().input).toBe("")
    }
  )

  it("is not used by a page that read it just before it was cleared", async () => {
    mocks.pending = quote
    open()
    markHandoffTaken(SESSION)
    await settle()

    expect(chatInputStore.getState().input).toBe("")
  })

  it("is kept when a newer selection replaces it before any chat took it", async () => {
    mocks.pending = quote
    open()
    const newer = { ...quote, id: crypto.randomUUID(), text: "Newer" }
    mocks.pending = newer
    await settle()

    expect(chatInputStore.getState().input).toBe("> Quoted\n")
    expect(mocks.pending).toEqual(newer)
  })

  it("is used once when the list of used ones cannot be written, even after its chat closed", async () => {
    mocks.pending = quote
    vi.stubGlobal("localStorage", {
      getItem: () => null,
      setItem: () => {
        throw new DOMException("Full", "QuotaExceededError")
      }
    })
    const letGo = holdElsewhere()
    const first = open()
    await settle()
    letGo()
    await settle()
    expect(chatInputStore.getState().input).toBe("> Quoted\n")
    expect(mocks.pending).toBeUndefined()
    first.close()

    /** Another page, with claims of its own, was told of it before that. */
    chatInputStore.setState({ input: "", selectionHandoffIds: [] })
    mocks.pending = quote
    const letGoAgain = holdElsewhere()
    open()
    await settle()
    mocks.pending = undefined
    letGoAgain()
    await settle()
    vi.unstubAllGlobals()

    expect(chatInputStore.getState().input).toBe("")
  })
})
