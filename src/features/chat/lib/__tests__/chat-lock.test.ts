import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  isChatAnswering: vi.fn(),
  getSession: vi.fn(),
  loadSessionMessages: vi.fn(),
  sessions: [] as Array<{
    id: string
    messages: Array<{ id: number; done?: boolean }>
  }>
}))

vi.mock("@/lib/repositories/chat-history", () => ({
  getSession: mocks.getSession
}))
vi.mock("@/lib/repositories/turn-runs", () => ({
  isChatAnswering: mocks.isChatAnswering
}))
vi.mock("@/features/sessions/stores/chat-session-store", () => ({
  chatSessionStore: {
    getState: () => ({
      sessions: mocks.sessions,
      loadSessionMessages: mocks.loadSessionMessages
    })
  }
}))

import type { ChatMessage } from "@/types"
import { isAnswerSettled, isShownBranchCurrent, lockChat } from "../chat-lock"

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

describe("isAnswerSettled", () => {
  const answer = (done: boolean): ChatMessage => ({
    id: 2,
    role: "assistant",
    content: "text",
    done
  })
  beforeEach(() => {
    vi.useFakeTimers()
    mocks.isChatAnswering.mockReset().mockResolvedValue(false)
    mocks.loadSessionMessages.mockReset()
    mocks.sessions = [{ id: "a", messages: [{ id: 2, done: false }] }]
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it("refuses at once while another surface's answer is half written", async () => {
    mocks.isChatAnswering.mockResolvedValue(true)
    expect(await isAnswerSettled("a", answer(false))).toBe(false)
    expect(mocks.isChatAnswering).toHaveBeenCalledOnce()
  })

  it("waits for an answer that just ended here to be saved", async () => {
    mocks.isChatAnswering.mockResolvedValueOnce(true)
    const settled = isAnswerSettled("a", answer(true))
    await vi.advanceTimersByTimeAsync(100)
    expect(await settled).toBe(true)
    expect(mocks.loadSessionMessages).not.toHaveBeenCalled()
  })

  it("refuses when the chat goes on answering", async () => {
    mocks.isChatAnswering.mockResolvedValue(true)
    const settled = isAnswerSettled("a", { id: 1, role: "user", content: "q" })
    await vi.advanceTimersByTimeAsync(2_100)
    expect(await settled).toBe(false)
  })

  it("shows the whole answer first when it ended unseen", async () => {
    mocks.loadSessionMessages.mockImplementation(async () => {
      mocks.sessions = [{ id: "a", messages: [{ id: 2, done: true }] }]
    })
    expect(await isAnswerSettled("a", answer(false))).toBe(false)
    expect(await isAnswerSettled("a", answer(true))).toBe(true)
  })

  it("does not block a chat whose answer nobody will finish", async () => {
    expect(await isAnswerSettled("a", answer(false))).toBe(true)
  })

  it("lets the user send when the check fails", async () => {
    mocks.isChatAnswering.mockRejectedValue(new Error("database closed"))
    expect(await isAnswerSettled("a", answer(true))).toBe(true)
  })
})
