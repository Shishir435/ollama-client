import { renderHook } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const setBadgeText = vi.hoisted(() => vi.fn())

vi.mock("@/lib/browser-api", () => ({ action: { setBadgeText } }))

import { useClearAnswerBadge } from "../use-clear-answer-badge"

let visibility: DocumentVisibilityState = "visible"

const show = (next: DocumentVisibilityState) => {
  visibility = next
  document.dispatchEvent(new Event("visibilitychange"))
}

beforeEach(() => {
  setBadgeText.mockReset().mockResolvedValue(undefined)
  vi.spyOn(document, "visibilityState", "get").mockImplementation(
    () => visibility
  )
})

afterEach(() => {
  visibility = "visible"
  vi.restoreAllMocks()
})

describe("useClearAnswerBadge", () => {
  it("clears the count when the panel opens", () => {
    renderHook(() => useClearAnswerBadge())

    expect(setBadgeText).toHaveBeenCalledExactlyOnceWith({ text: "" })
  })

  it("waits for a chat tab in the background to be shown", () => {
    visibility = "hidden"
    renderHook(() => useClearAnswerBadge())
    expect(setBadgeText).not.toHaveBeenCalled()

    show("visible")
    expect(setBadgeText).toHaveBeenCalledOnce()
  })

  it("stops listening once the chat is gone", () => {
    const { unmount } = renderHook(() => useClearAnswerBadge())
    unmount()
    show("visible")

    expect(setBadgeText).toHaveBeenCalledOnce()
  })
})
