import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { beforeEach, expect, it, vi } from "vitest"
import { useFindPageStore } from "@/features/find-by-meaning/stores/find-page-store"
import { chatSessionStore } from "@/features/sessions/stores/chat-session-store"
import { createTemporaryChatId } from "@/lib/temporary-chat"
import type { ChatMessage } from "@/types"

const mocks = vi.hoisted(() => ({
  selector: vi.fn(),
  metrics: vi.fn(),
  startNewChat: vi.fn(),
  startTemporaryChat: vi.fn(),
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
vi.mock("@/features/sessions/hooks/use-start-temporary-chat", () => ({
  useStartTemporaryChat: () => mocks.startTemporaryChat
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

/** A loaded, empty history, so mounting the header does not read chat storage. */
beforeEach(() => {
  vi.resetAllMocks()
  chatSessionStore.setState({
    sessions: [],
    currentSessionId: null,
    hasSession: false,
    hydrated: true
  })
})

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

it("offers a temporary chat right beside New chat", () => {
  render(<ChatHeader />)
  const buttons = screen.getAllByRole("button")
  const start = screen.getByRole("button", { name: "temporary_chat.start" })
  expect(buttons.indexOf(start)).toBe(
    buttons.indexOf(
      screen.getByRole("button", { name: "sessions.selector.create_new" })
    ) + 1
  )
  fireEvent.click(start)
  expect(mocks.startTemporaryChat).toHaveBeenCalledOnce()
})

it("opens the current chat in a tab, but not from that tab or a temporary chat", () => {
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
  cleanup()

  chatSessionStore.setState({ currentSessionId: createTemporaryChatId() })
  render(<ChatHeader />)
  expect(
    screen.queryByRole("button", { name: "chat.open_in_tab" })
  ).not.toBeInTheDocument()
})

it("offers finding on the page beside the panel, and not in a chat tab", () => {
  const { unmount } = render(<ChatHeader />)
  fireEvent.click(screen.getByRole("button", { name: "find_page.title" }))
  expect(useFindPageStore.getState().isOpen).toBe(true)
  useFindPageStore.setState({ isOpen: false })
  unmount()
  mocks.isChatTab.mockReturnValue(true)
  render(<ChatHeader />)
  expect(screen.queryByRole("button", { name: "find_page.title" })).toBeNull()
  mocks.isChatTab.mockReturnValue(false)
})
