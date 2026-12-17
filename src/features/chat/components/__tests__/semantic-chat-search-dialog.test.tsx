import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import type React from "react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { ChatSearchResult } from "@/features/chat/hooks/use-semantic-chat-search"
import { useWorkspaceStore } from "@/features/workspaces/store"
import { emptyCatalog } from "@/lib/workspaces/catalog"
import { SemanticChatSearchDialog } from "../semantic-chat-search-dialog"

const state = vi.hoisted(() => ({
  results: [] as unknown[],
  /** One function for every render: the dialog searches again whenever it changes. */
  search: vi.fn(async (): Promise<unknown[]> => state.results),
  ensureMessageLoaded: vi.fn(),
  setHighlightedMessage: vi.fn(),
  sessions: [{ id: "a", title: "Chat", updatedAt: 1 }],
  store: {
    currentSessionId: "a",
    hasMoreMessages: true,
    sessions: [] as Array<{ id: string; messages: Array<{ id: number }> }>,
    loadMoreMessages: vi.fn()
  }
}))

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))

vi.mock("@/components/ui/dialog", () => {
  const Pass = ({ children }: { children?: React.ReactNode }) => (
    <div>{children}</div>
  )
  return {
    Dialog: Pass,
    DialogContent: Pass,
    DialogDescription: Pass,
    DialogHeader: Pass,
    DialogTitle: Pass
  }
})

vi.mock("@/hooks/use-debounce", () => ({
  useDebounce: (value: string) => value
}))

vi.mock("@/stores/search-dialog-store", () => ({
  useSearchDialogStore: (select: (s: { initialQuery: string }) => unknown) =>
    select({ initialQuery: "budget" })
}))

vi.mock("@/features/chat/hooks/use-semantic-chat-search", () => ({
  useSemanticChatSearch: () => ({
    search: state.search,
    isSearching: false,
    error: null
  })
}))

vi.mock("../search/search-result-group", () => ({
  SearchResultGroup: ({
    results,
    onSelectResult
  }: {
    results: ChatSearchResult[]
    onSelectResult: (result: ChatSearchResult) => void
  }) => (
    <button type="button" onClick={() => onSelectResult(results[0])}>
      open hit
    </button>
  )
}))

vi.mock("@/features/sessions/stores/chat-session-store", () => ({
  chatSessionStore: { getState: () => state.store },
  useChatSessions: () => ({
    sessions: state.sessions,
    currentSessionId: "a",
    setCurrentSessionId: vi.fn(),
    ensureMessageLoaded: state.ensureMessageLoaded,
    setHighlightedMessage: state.setHighlightedMessage
  })
}))

const page = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => ({ id: from + i }))

describe("SemanticChatSearchDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    state.results = [
      {
        sessionId: "a",
        messageId: 3,
        role: "user",
        timestamp: 3,
        messageContent: "the old budget",
        result: {}
      }
    ]
    /** Opening a hit reloads the chat's newest page; each older page goes in front. */
    state.ensureMessageLoaded.mockImplementation(async () => {
      state.store.sessions = [{ id: "a", messages: page(11, 20) }]
      state.store.hasMoreMessages = true
    })
    state.store.loadMoreMessages.mockImplementation(async () => {
      const [session] = state.store.sessions
      const first = session.messages[0].id
      session.messages = [...page(first - 10, first - 1), ...session.messages]
      state.store.hasMoreMessages = first - 10 > 1
    })
  })

  it("opens an older hit with the id the message list scrolls by, on every click", async () => {
    const onClose = vi.fn()
    render(
      <SemanticChatSearchDialog open onClose={onClose} currentSessionId="a" />
    )

    fireEvent.click(await screen.findByRole("button", { name: "open hit" }))
    await waitFor(() =>
      expect(state.setHighlightedMessage).toHaveBeenCalledTimes(1)
    )
    expect(state.ensureMessageLoaded).toHaveBeenCalledWith("a", 3, 3)
    expect(state.store.loadMoreMessages).toHaveBeenCalledTimes(1)
    const first = state.setHighlightedMessage.mock.calls[0][0]
    expect(first).toEqual({
      id: 3,
      role: "user",
      content: "the old budget"
    })
    expect(onClose).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole("button", { name: "open hit" }))
    await waitFor(() =>
      expect(state.setHighlightedMessage).toHaveBeenCalledTimes(2)
    )
    expect(state.store.loadMoreMessages).toHaveBeenCalledTimes(2)
    const second = state.setHighlightedMessage.mock.calls[1][0]
    expect(second).toEqual(first)
    /** A new object each time: the message list scrolls once per highlight object. */
    expect(second).not.toBe(first)
  })

  it("matches titles only from the active workspace", async () => {
    state.results = []
    state.sessions = [
      { id: "a", title: "Budget at home", updatedAt: 1 },
      { id: "b", title: "Budget at work", updatedAt: 2 }
    ]
    useWorkspaceStore.setState({
      active: "",
      catalog: { ...emptyCatalog(), membership: { b: "dev" } }
    })
    render(<SemanticChatSearchDialog open onClose={vi.fn()} />)
    expect(await screen.findByText("Budget at home")).toBeTruthy()
    expect(screen.queryByText("Budget at work")).toBeNull()
  })
})
