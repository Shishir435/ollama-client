import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  loadSessionMessages: vi.fn(),
  sessions: [] as Array<{ id: string; messages: Array<{ id: number }> }>
}))

vi.mock("@/lib/repositories/chat-history", () => ({
  getSession: mocks.getSession
}))
vi.mock("@/features/sessions/stores/chat-session-store", () => ({
  chatSessionStore: {
    getState: () => ({
      sessions: mocks.sessions,
      loadSessionMessages: mocks.loadSessionMessages
    })
  }
}))

import { isShownBranchCurrent, lockChat } from "../chat-lock"

describe("lockChat", () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it("refuses a chat another surface keeps, and leaves other chats free", async () => {
    const unlock = await lockChat("a")
    const refused = lockChat("a")
    const other = await lockChat("b")
    await vi.advanceTimersByTimeAsync(500)

    expect(await refused).toBeNull()
    expect(other).toBeTypeOf("function")
    unlock?.()
    other?.()
  })

  it("waits for a surface that is just letting go", async () => {
    const unlock = await lockChat("a")
    const next = lockChat("a")
    await vi.advanceTimersByTimeAsync(100)
    unlock?.()

    const unlockNext = await next
    expect(unlockNext).toBeTypeOf("function")
    unlockNext?.()
  })

  it("still lets the user send when the browser cannot lock", async () => {
    vi.mocked(navigator.locks.request).mockRejectedValueOnce(
      new DOMException("no", "SecurityError")
    )
    expect(await lockChat("a")).toBeTypeOf("function")
  })
})

describe("isShownBranchCurrent", () => {
  beforeEach(() => {
    mocks.getSession.mockReset()
    mocks.loadSessionMessages.mockReset()
    mocks.sessions = [{ id: "a", messages: [{ id: 2 }] }]
  })

  it("takes a chat that ends where this surface shows it", async () => {
    mocks.getSession.mockResolvedValue({ currentLeafId: 2 })
    expect(await isShownBranchCurrent("a", 2)).toBe(true)
    expect(await isShownBranchCurrent("a", undefined)).toBe(true)
    expect(mocks.loadSessionMessages).not.toHaveBeenCalled()
  })

  it("reads the chat again and refuses when another surface added to it", async () => {
    mocks.getSession.mockResolvedValue({ currentLeafId: 4 })
    mocks.loadSessionMessages.mockImplementation(async () => {
      mocks.sessions = [{ id: "a", messages: [{ id: 2 }, { id: 4 }] }]
    })
    expect(await isShownBranchCurrent("a", 2)).toBe(false)
    expect(mocks.loadSessionMessages).toHaveBeenCalledWith("a", {
      refresh: true
    })
  })

  it("leaves a chat it cannot read to the save that follows", async () => {
    mocks.getSession.mockRejectedValue(new Error("database closed"))
    expect(await isShownBranchCurrent("a", 2)).toBe(true)
  })

  it("does not block a chat whose saved end was removed", async () => {
    mocks.getSession.mockResolvedValue({ currentLeafId: 99 })
    expect(await isShownBranchCurrent("a", 2)).toBe(true)
  })
})
