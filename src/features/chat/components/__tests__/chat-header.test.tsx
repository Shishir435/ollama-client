import { act, fireEvent, render, screen } from "@testing-library/react"
import { expect, it, vi } from "vitest"
import { chatSessionStore } from "@/features/sessions/stores/chat-session-store"
import type { ChatMessage } from "@/types"

const mocks = vi.hoisted(() => ({
  selector: vi.fn(),
  metrics: vi.fn(),
  startNewChat: vi.fn(),
  openChatTab: vi.fn(async () => undefined),
  isChatTab: vi.fn(() => false)
}))
vi.mock("@/lib/chat-tab", async (original) => ({
  ...(await original<typeof import("@/lib/chat-tab")>()),
  openChatTab: mocks.openChatTab,
  isChatTab: mocks.isChatTab
}))
vi.mock("@/features/sessions/hooks/use-start-new-chat", () => ({
  useStartNewChat: () => mocks.startNewChat
}))
vi.mock("@/features/chat/hooks/use-session-metrics-preference", () => ({
  useSessionMetricsPreference: () => [true]
}))
vi.mock("@/features/sessions/components/chat-session-selector", () => ({
  ChatSessionSelector: () => {
    mocks.selector()
    return null
  }
}))
vi.mock("../session-metrics-bar", () => ({
  SessionMetricsBar: ({ messages }: { messages: ChatMessage[] }) => {
    mocks.metrics(messages)
    return <output>{messages[0]?.content}</output>
  }
}))

import { ChatHeader } from "../chat-header"

it("updates live metrics without rendering the session selector for each token", async () => {
  chatSessionStore.setState({
    sessions: [
      {
        id: "chat",
        title: "Chat",
        createdAt: 1,
        updatedAt: 1,
        messages: [
          { id: 1, role: "assistant", content: "before", timestamp: 1 }
        ]
      }
    ],
    currentSessionId: "chat",
    hasSession: true
  })
  const Shell = () => {
    const sessions = chatSessionStore((state) => state.sessions)
    return (
      <>
        <span>{sessions[0].messages?.length}</span>
        <ChatHeader />
      </>
    )
  }
  const { unmount } = render(<Shell />)
  expect(mocks.selector).toHaveBeenCalledOnce()
  await act(async () =>
    chatSessionStore.getState().updateMessage(1, { content: "streamed" }, true)
  )
  expect(screen.getByText("streamed")).toBeInTheDocument()
  expect(mocks.selector).toHaveBeenCalledOnce()
  expect(mocks.metrics).toHaveBeenCalledTimes(2)
  unmount()
})

it("starts a new chat from a button in the header, without opening the history drawer", () => {
  render(<ChatHeader />)
  fireEvent.click(
    screen.getByRole("button", { name: "sessions.selector.create_new" })
  )
  expect(mocks.startNewChat).toHaveBeenCalledOnce()
})

it("opens the current chat in a tab, and offers that only outside the tab", () => {
  chatSessionStore.setState({ currentSessionId: "chat" })
  const { unmount } = render(<ChatHeader />)
  fireEvent.click(screen.getByRole("button", { name: "chat.open_in_tab" }))
  expect(mocks.openChatTab).toHaveBeenCalledWith("chat")
  unmount()

  mocks.isChatTab.mockReturnValue(true)
  render(<ChatHeader />)
  expect(
    screen.queryByRole("button", { name: "chat.open_in_tab" })
  ).not.toBeInTheDocument()
  mocks.isChatTab.mockReturnValue(false)
})
