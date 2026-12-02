import { renderHook } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { chatInputStore } from "@/features/chat/stores/chat-input-store"

const sessions = vi.hoisted(() => ({ createSession: vi.fn() }))
vi.mock("@/features/sessions/stores/chat-session-store", () => ({
  useChatSessions: () => ({ createSession: sessions.createSession })
}))

import { useStartNewChat } from "../use-start-new-chat"

describe("useStartNewChat", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    sessions.createSession.mockResolvedValue("new-chat")
    chatInputStore.setState({ focusRequest: 0 })
  })

  it("creates the chat, then asks the composer for the caret", async () => {
    const { result } = renderHook(() => useStartNewChat())
    await result.current()
    expect(sessions.createSession).toHaveBeenCalledOnce()
    expect(chatInputStore.getState().focusRequest).toBe(1)
  })

  it("leaves focus to the caller when asked, as the history drawer does", async () => {
    const { result } = renderHook(() =>
      useStartNewChat({ focusComposer: false })
    )
    await result.current()
    expect(sessions.createSession).toHaveBeenCalledOnce()
    expect(chatInputStore.getState().focusRequest).toBe(0)
  })
})
