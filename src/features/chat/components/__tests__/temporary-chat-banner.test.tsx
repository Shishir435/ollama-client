import { act, fireEvent, render, screen } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { chatSessionStore } from "@/features/sessions/stores/chat-session-store"
import { confirmLeavingTemporaryChat } from "@/features/sessions/stores/temporary-chat"
import { createTemporaryChatId } from "@/lib/temporary-chat"
import {
  LeaveTemporaryChatDialog,
  TemporaryChatBanner
} from "../temporary-chat-banner"

const toast = vi.hoisted(() => vi.fn())
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }))
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))

const openChat = (messages: number) => {
  const id = createTemporaryChatId()
  chatSessionStore.setState({
    currentSessionId: id,
    sessions: [
      {
        id,
        title: "New Chat",
        createdAt: 1,
        updatedAt: 1,
        messages: Array.from({ length: messages }, (_unused, index) => ({
          id: index + 1,
          role: "user" as const,
          content: "words"
        }))
      }
    ]
  })
}
const banner = (props: Partial<Parameters<typeof TemporaryChatBanner>[0]>) =>
  render(
    <TemporaryChatBanner
      hasMessages
      busy={false}
      onKeep={async () => true}
      {...props}
    />
  )
const keepButton = () =>
  screen.getByRole("button", { name: "temporary_chat.keep" })

beforeEach(() => {
  toast.mockClear()
  openChat(1)
})

describe("TemporaryChatBanner", () => {
  it("explains the chat before the first message and offers Keep after it", () => {
    const { rerender } = banner({ hasMessages: false })
    expect(screen.getByText("temporary_chat.notice")).toBeInTheDocument()
    expect(screen.queryByRole("button")).not.toBeInTheDocument()
    rerender(<TemporaryChatBanner hasMessages busy onKeep={async () => true} />)
    expect(screen.getByText("temporary_chat.not_saved")).toBeInTheDocument()
    expect(keepButton()).toBeDisabled()
  })

  it("says whether the chat was saved, and nothing when it was not tried", async () => {
    const { rerender } = banner({})
    await act(async () => fireEvent.click(keepButton()))
    expect(toast).toHaveBeenLastCalledWith({
      description: "temporary_chat.kept"
    })

    rerender(
      <TemporaryChatBanner
        hasMessages
        busy={false}
        onKeep={async () => {
          throw new Error("disk full")
        }}
      />
    )
    await act(async () => fireEvent.click(keepButton()))
    expect(toast).toHaveBeenLastCalledWith({
      variant: "destructive",
      description: "temporary_chat.keep_failed"
    })
    expect(keepButton()).toBeEnabled()

    toast.mockClear()
    rerender(
      <TemporaryChatBanner
        hasMessages
        busy={false}
        onKeep={async () => false}
      />
    )
    await act(async () => fireEvent.click(keepButton()))
    expect(toast).not.toHaveBeenCalled()
  })

  it("warns before the page closes only when there is something to lose", () => {
    const { unmount } = banner({})
    const close = () => {
      const event = new Event("beforeunload", { cancelable: true })
      window.dispatchEvent(event)
      return event.defaultPrevented
    }
    expect(close()).toBe(true)
    openChat(0)
    expect(close()).toBe(false)
    openChat(1)
    unmount()
    expect(close()).toBe(false)
  })
})

describe("LeaveTemporaryChatDialog", () => {
  it.each([
    ["temporary_chat.leave_confirm", true],
    ["common.cancel", false]
  ])("answers the question from %s", async (name, leaves) => {
    render(<LeaveTemporaryChatDialog />)
    let answer!: Promise<boolean>
    act(() => {
      answer = confirmLeavingTemporaryChat(chatSessionStore.getState())
    })
    expect(
      await screen.findByText("temporary_chat.leave_title")
    ).toBeInTheDocument()
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name }))
      expect(await answer).toBe(leaves)
    })
    expect(
      screen.queryByText("temporary_chat.leave_title")
    ).not.toBeInTheDocument()
  })
})
