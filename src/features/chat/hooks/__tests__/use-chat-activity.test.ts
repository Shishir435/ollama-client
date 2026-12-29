import { act, renderHook } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { loadStreamStore } from "@/features/chat/stores/load-stream-store"
import { chatSessionStore } from "@/features/sessions/stores/chat-session-store"
import {
  isAnsweringElsewhere,
  useChatActivity,
  useRefuseWhileAnsweringElsewhere
} from "../use-chat-activity"

const { toast } = vi.hoisted(() => ({ toast: vi.fn() }))
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }))
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))

const show = (currentSessionId: string) =>
  chatSessionStore.setState({ currentSessionId })

describe("the answer of one chat while another is open", () => {
  beforeEach(() => {
    toast.mockClear()
    show("a")
    loadStreamStore.setState({
      isLoading: false,
      isStreaming: true,
      answeringSessionId: "a"
    })
  })

  it("is busy only in the chat that asked", () => {
    const { result } = renderHook(() => useChatActivity())
    expect(result.current).toEqual({ isLoading: false, isStreaming: true })

    act(() => show("b"))
    expect(result.current).toEqual({ isLoading: false, isStreaming: false })

    act(() => show("a"))
    expect(result.current.isStreaming).toBe(true)
  })

  it("says why another chat has to wait, and nothing in its own chat", () => {
    const { result } = renderHook(() => useRefuseWhileAnsweringElsewhere())
    expect(result.current()).toBe(false)
    expect(toast).not.toHaveBeenCalled()

    show("b")
    expect(result.current()).toBe(true)
    expect(toast).toHaveBeenCalledExactlyOnceWith({
      title: "chat.errors.answering_elsewhere_title",
      description: "chat.errors.answering_elsewhere_description"
    })
  })

  it("does not hold up a chat once the answer is done", () => {
    show("b")
    loadStreamStore.setState({ isStreaming: false })
    expect(isAnsweringElsewhere()).toBe(false)
  })
})
