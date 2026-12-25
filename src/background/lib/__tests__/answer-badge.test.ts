import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  isChatInView: vi.fn(),
  getBadgeText: vi.fn(),
  setBadgeText: vi.fn()
}))

vi.mock("@/lib/chat-tab", () => ({ isChatInView: mocks.isChatInView }))
vi.mock("@/lib/browser-api", () => ({
  action: {
    getBadgeText: mocks.getBadgeText,
    setBadgeText: mocks.setBadgeText
  }
}))

import { showAnswerBadge } from "../answer-badge"

beforeEach(() => {
  vi.resetAllMocks()
  mocks.isChatInView.mockResolvedValue(false)
  mocks.getBadgeText.mockResolvedValue("")
})

describe("showAnswerBadge", () => {
  it("counts each answer that finishes with no chat on screen", async () => {
    await showAnswerBadge()
    expect(mocks.setBadgeText).toHaveBeenLastCalledWith({ text: "1" })

    mocks.getBadgeText.mockResolvedValue("1")
    await showAnswerBadge()
    expect(mocks.setBadgeText).toHaveBeenLastCalledWith({ text: "2" })
  })

  it("counts two answers that finish together as two", async () => {
    let text = ""
    mocks.getBadgeText.mockImplementation(async () => text)
    mocks.setBadgeText.mockImplementation(async (badge: { text: string }) => {
      text = badge.text
    })

    await Promise.all([showAnswerBadge(), showAnswerBadge()])

    expect(text).toBe("2")
  })

  it("stays quiet when the user is looking at a chat", async () => {
    mocks.isChatInView.mockResolvedValue(true)

    await showAnswerBadge()

    expect(mocks.setBadgeText).not.toHaveBeenCalled()
  })

  it("never fails the turn that finished", async () => {
    mocks.isChatInView.mockRejectedValue(new Error("no tabs"))

    await expect(showAnswerBadge()).resolves.toBeUndefined()

    mocks.isChatInView.mockResolvedValue(false)
    await showAnswerBadge()
    expect(mocks.setBadgeText).toHaveBeenCalledWith({ text: "1" })
  })
})
