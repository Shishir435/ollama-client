import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { createTemporaryChatId } from "@/lib/temporary-chat"
import type { ChatSessionListProps } from "../chat-session-list"
import { ChatSessionSelector } from "../chat-session-selector"

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { result?: string }) => options?.result ?? key
  })
}))

const sessionState = vi.hoisted(() => ({
  sessions: [{ id: "a", title: "First", updatedAt: 1 }] as unknown[],
  currentSessionId: null as string | null,
  deleteSession: vi.fn(),
  createSession: vi.fn(),
  setCurrentSessionId: vi.fn(),
  openSearchDialog: vi.fn(),
  ensureMessageLoaded: vi.fn(async () => undefined),
  setHighlightedMessage: vi.fn(),
  keyword: { hits: [] as unknown[], searching: false },
  store: {} as Record<string, unknown>
}))

vi.mock("@/features/sessions/hooks/use-keyword-chat-search", () => ({
  useKeywordChatSearch: () => sessionState.keyword
}))

vi.mock("@/stores/search-dialog-store", () => ({
  useSearchDialogStore: (
    select: (s: { openSearchDialog: unknown }) => unknown
  ) => select({ openSearchDialog: sessionState.openSearchDialog })
}))

vi.mock("@/features/sessions/stores/chat-session-store", () => ({
  chatSessionStore: { getState: () => sessionState.store },
  useChatSessions: () => ({
    ensureMessageLoaded: sessionState.ensureMessageLoaded,
    setHighlightedMessage: sessionState.setHighlightedMessage,
    sessions: sessionState.sessions,
    currentSessionId: sessionState.currentSessionId,
    setCurrentSessionId: sessionState.setCurrentSessionId,
    createSession: sessionState.createSession,
    deleteSession: sessionState.deleteSession
  })
}))

vi.mock("@/hooks/use-toast", () => ({
  toast: vi.fn(() => ({ id: 1 }))
}))

vi.mock("@/hooks/use-keyboard-shortcuts", () => ({
  useKeyboardShortcuts: vi.fn()
}))

vi.mock("../chat-session-list", () => ({
  ChatSessionList: ({
    rows,
    activeResultId,
    onDelete,
    onSelect
  }: ChatSessionListProps) =>
    rows.map((row) =>
      row.type === "group" ? null : (
        <div key={row.session.id}>
          <button
            type="button"
            data-active={row.session.id === activeResultId}
            onClick={() => onSelect(row.session.id)}>
            open-{row.session.id}
          </button>
          <button type="button" onClick={() => onDelete(row.session.id)}>
            delete-{row.session.id}
          </button>
        </div>
      )
    )
}))
vi.mock("../chat-session-footer", () => ({ ChatSessionFooter: () => null }))

const openInStore = (id: string) => {
  sessionState.store.currentSessionId = id
}

const open = () =>
  fireEvent.click(
    screen.getByRole("button", { name: "sessions.selector.title" })
  )

beforeEach(() => {
  vi.resetAllMocks()
  sessionState.sessions = [{ id: "a", title: "First", updatedAt: 1 }]
  sessionState.currentSessionId = null
  sessionState.keyword = { hits: [], searching: false }
  sessionState.store = {}
})

describe("ChatSessionSelector focus", () => {
  it("opens on the search field rather than a tooltip-bearing icon", async () => {
    sessionState.sessions = [{ id: "a", title: "First", updatedAt: 1 }]
    render(<ChatSessionSelector />)
    open()
    const search = await screen.findByRole("searchbox", {
      name: "sessions.selector.search_placeholder"
    })
    await waitFor(() => expect(document.activeElement).toBe(search))
  })

  it("opens on the create button when there is nothing to search", async () => {
    sessionState.sessions = []
    render(<ChatSessionSelector />)
    open()
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe(
        "sessions.selector.create_new"
      )
    )
  })
})

describe("ChatSessionSelector closing to the composer", () => {
  const renderWithComposer = () =>
    render(
      <>
        <ChatSessionSelector />
        <textarea id="chat-input-textarea" aria-label="composer" />
      </>
    )

  it("closes and focuses the composer after New chat", async () => {
    sessionState.sessions = [{ id: "a", title: "First", updatedAt: 1 }]
    sessionState.createSession.mockReset()
    let created: (id: string) => void = () => undefined
    sessionState.createSession.mockReturnValue(
      new Promise<string>((resolve) => {
        created = resolve
      })
    )
    renderWithComposer()
    open()
    fireEvent.click(
      await screen.findByRole("button", {
        name: "sessions.selector.create_new"
      })
    )

    expect(sessionState.createSession).toHaveBeenCalledTimes(1)
    /** Until the chat is stored, the composer would still send to the old one. */
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(screen.queryByRole("dialog")).not.toBeNull()
    expect(document.activeElement).not.toBe(screen.getByLabelText("composer"))

    created("new")
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByLabelText("composer"))
    )
  })

  it("closes and focuses the composer after picking a chat", async () => {
    sessionState.sessions = [{ id: "a", title: "First", updatedAt: 1 }]
    sessionState.setCurrentSessionId.mockClear()
    renderWithComposer()
    open()
    fireEvent.click(await screen.findByText("open-a"))

    expect(sessionState.setCurrentSessionId).toHaveBeenCalledWith("a")
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByLabelText("composer"))
    )
  })
})

describe("ChatSessionSelector actions", () => {
  it("asks before deleting a chat and names it", async () => {
    sessionState.sessions = [{ id: "a", title: "First", updatedAt: 1 }]
    sessionState.deleteSession.mockClear()
    render(<ChatSessionSelector />)
    open()
    fireEvent.click(await screen.findByText("delete-a"))

    expect(sessionState.deleteSession).not.toHaveBeenCalled()
    expect(
      await screen.findByText("sessions.delete.confirm_title")
    ).toBeInTheDocument()
    fireEvent.click(
      screen.getByRole("button", { name: "sessions.delete.tooltip" })
    )
    // The real delete waits out the Undo window; the chat is hidden at once.
    expect(sessionState.deleteSession).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.queryByText("delete-a")).toBeNull())
  })

  it("keeps search by meaning available as a separate action", async () => {
    sessionState.sessions = [{ id: "a", title: "First", updatedAt: 1 }]
    sessionState.openSearchDialog.mockClear()
    render(<ChatSessionSelector />)
    open()
    const search = await screen.findByRole("searchbox", {
      name: "sessions.selector.search_placeholder"
    })
    expect(
      screen.queryByText("sessions.selector.search_by_meaning")
    ).not.toBeInTheDocument()
    fireEvent.change(search, { target: { value: "hello" } })
    fireEvent.keyDown(search, { key: "Enter" })
    expect(sessionState.openSearchDialog).not.toHaveBeenCalled()
    fireEvent.click(
      screen.getByRole("button", {
        name: "sessions.selector.search_by_meaning"
      })
    )
    expect(sessionState.openSearchDialog).toHaveBeenCalledWith("hello")
  })

  it("opens a keyword hit with Enter, paging back before highlighting it", async () => {
    sessionState.sessions = [{ id: "a", title: "First", updatedAt: 1 }]
    sessionState.keyword = {
      hits: [
        {
          sessionId: "a",
          messageId: 7,
          role: "user",
          timestamp: 1,
          snippet: [{ text: "old words", match: true }]
        }
      ],
      searching: false
    }
    const loadMoreMessages = vi.fn(async () => {
      sessionState.store.sessions = [
        { id: "a", messages: [{ id: 7 }, { id: 9 }] }
      ]
    })
    sessionState.store = {
      currentSessionId: "a",
      sessions: [{ id: "a", messages: [{ id: 9 }] }],
      hasMoreMessages: true,
      loadMoreMessages
    }
    render(<ChatSessionSelector />)
    open()
    const search = await screen.findByRole("searchbox")
    await waitFor(() => expect(search).toHaveFocus())
    fireEvent.change(search, { target: { value: "old words" } })
    fireEvent.keyDown(search, { key: "ArrowDown" })
    expect(screen.getByRole("status")).toHaveTextContent("First. old words")
    expect(
      screen.getByRole("button", { name: "sessions.search.open_result" })
    ).toHaveClass("ring-primary")
    expect(search).toHaveFocus()
    fireEvent.keyDown(search, { key: "Enter" })

    await waitFor(() =>
      expect(sessionState.ensureMessageLoaded).toHaveBeenCalledWith("a", 1, 7)
    )

    await waitFor(() =>
      expect(sessionState.setHighlightedMessage).toHaveBeenCalledWith(
        expect.objectContaining({ id: 7 })
      )
    )
    expect(loadMoreMessages).toHaveBeenCalledTimes(1)
    sessionState.keyword = { hits: [], searching: false }
  })

  it("moves through title, tag and message matches in drawer order", async () => {
    sessionState.sessions = [
      { id: "a", title: "Billing plans", updatedAt: 1 },
      {
        id: "b",
        title: "Pinned chat",
        tags: ["billing"],
        pinned: true,
        updatedAt: 1
      },
      { id: "c", title: "Other chat", updatedAt: 1 }
    ]
    sessionState.keyword = {
      hits: [
        {
          sessionId: "c",
          messageId: 7,
          role: "assistant",
          timestamp: 1,
          snippet: [{ text: "billing notes", match: true }]
        }
      ],
      searching: false
    }
    sessionState.setCurrentSessionId.mockClear()
    render(<ChatSessionSelector />)
    open()
    const search = await screen.findByRole("searchbox")
    fireEvent.change(search, { target: { value: "billing" } })
    fireEvent.keyDown(search, { key: "ArrowDown", isComposing: true })
    expect(screen.getByRole("status")).toBeEmptyDOMElement()
    fireEvent.keyDown(search, { key: "ArrowDown" })
    expect(screen.getByText("open-b")).toHaveAttribute("data-active", "true")
    fireEvent.keyDown(search, { key: "ArrowDown" })
    expect(screen.getByText("open-a")).toHaveAttribute("data-active", "true")
    fireEvent.keyDown(search, { key: "ArrowDown" })
    expect(screen.getByRole("status")).toHaveTextContent(
      "Other chat. billing notes"
    )
    fireEvent.keyDown(search, { key: "ArrowUp" })
    expect(screen.getByText("open-a")).toHaveAttribute("data-active", "true")
    fireEvent.keyDown(search, { key: "Enter" })
    expect(sessionState.setCurrentSessionId).toHaveBeenCalledWith("a")
    sessionState.keyword = { hits: [], searching: false }
  })

  it("clears the selected result when the query changes", async () => {
    sessionState.sessions = [{ id: "a", title: "First", updatedAt: 1 }]
    sessionState.setCurrentSessionId.mockClear()
    render(<ChatSessionSelector />)
    open()
    const search = await screen.findByRole("searchbox")
    fireEvent.change(search, { target: { value: "fir" } })
    fireEvent.keyDown(search, { key: "ArrowDown" })
    expect(screen.getByText("open-a")).toHaveAttribute("data-active", "true")
    fireEvent.change(search, { target: { value: "first" } })
    expect(screen.getByText("open-a")).toHaveAttribute("data-active", "false")
    fireEvent.keyDown(search, { key: "Enter" })
    expect(sessionState.setCurrentSessionId).not.toHaveBeenCalled()
  })

  it("stops paging and highlights nothing once another chat is open", async () => {
    sessionState.setHighlightedMessage.mockClear()
    sessionState.keyword = {
      hits: [
        {
          sessionId: "a",
          messageId: 7,
          role: "user",
          timestamp: 1,
          snippet: [{ text: "old words", match: true }]
        }
      ],
      searching: false
    }
    const loadMoreMessages = vi.fn()
    sessionState.store = {
      currentSessionId: "b",
      sessions: [{ id: "a", messages: [{ id: 9 }] }],
      hasMoreMessages: true,
      loadMoreMessages
    }
    sessionState.setCurrentSessionId.mockImplementationOnce(openInStore)
    /** The user moves on while the hit's message is being found. */
    sessionState.ensureMessageLoaded.mockImplementationOnce(async () => {
      openInStore("b")
      return undefined
    })
    render(<ChatSessionSelector />)
    open()
    fireEvent.click(
      await screen.findByRole("button", { name: "sessions.search.open_result" })
    )

    await waitFor(() =>
      expect(sessionState.ensureMessageLoaded).toHaveBeenCalled()
    )
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(loadMoreMessages).not.toHaveBeenCalled()
    expect(sessionState.setHighlightedMessage).not.toHaveBeenCalled()
    sessionState.keyword = { hits: [], searching: false }
  })

  it("lets a later hit win over one still paging back", async () => {
    sessionState.setHighlightedMessage.mockClear()
    const hit = (messageId: number) => ({
      sessionId: "a",
      messageId,
      role: "user",
      timestamp: 1,
      snippet: [{ text: `words ${messageId}`, match: true }]
    })
    sessionState.keyword = { hits: [hit(1), hit(9)], searching: false }
    let finishPage = () => {}
    const loadMoreMessages = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishPage = () => {
            sessionState.store.sessions = [
              { id: "a", messages: [{ id: 1 }, { id: 9 }] }
            ]
            resolve()
          }
        })
    )
    sessionState.store = {
      currentSessionId: "a",
      sessions: [{ id: "a", messages: [{ id: 9 }] }],
      hasMoreMessages: true,
      loadMoreMessages
    }
    render(<ChatSessionSelector />)
    open()
    const name = "sessions.search.open_result"
    fireEvent.click((await screen.findAllByRole("button", { name }))[0])
    await waitFor(() => expect(loadMoreMessages).toHaveBeenCalledTimes(1))

    open()
    fireEvent.click((await screen.findAllByRole("button", { name }))[1])
    await waitFor(() =>
      expect(sessionState.setHighlightedMessage).toHaveBeenCalledWith(
        expect.objectContaining({ id: 9 })
      )
    )
    finishPage()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(sessionState.setHighlightedMessage).toHaveBeenCalledTimes(1)
    sessionState.keyword = { hits: [], searching: false }
  })

  it("follows a hit however far back it is, and stops when a page adds nothing", async () => {
    sessionState.setHighlightedMessage.mockClear()
    sessionState.keyword = {
      hits: [
        {
          sessionId: "a",
          messageId: 1,
          role: "user",
          timestamp: 1,
          snippet: [{ text: "first words", match: true }]
        }
      ],
      searching: false
    }
    let oldest = 100
    const loadMoreMessages = vi.fn(async () => {
      oldest -= 1
      const [session] = sessionState.store.sessions as Array<{
        messages: Array<{ id: number }>
      }>
      session.messages = [{ id: oldest }, ...session.messages]
    })
    sessionState.store = {
      currentSessionId: "a",
      sessions: [{ id: "a", messages: [{ id: 100 }] }],
      hasMoreMessages: true,
      loadMoreMessages
    }
    render(<ChatSessionSelector />)
    open()
    fireEvent.click(
      await screen.findByRole("button", { name: "sessions.search.open_result" })
    )

    await waitFor(() =>
      expect(sessionState.setHighlightedMessage).toHaveBeenCalledWith(
        expect.objectContaining({ id: 1 })
      )
    )
    expect(loadMoreMessages).toHaveBeenCalledTimes(99)
    sessionState.keyword = { hits: [], searching: false }
  })
})

describe("ChatSessionSelector and temporary chats", () => {
  it("labels an open temporary chat and lists it nowhere", async () => {
    const id = createTemporaryChatId()
    sessionState.sessions = [
      { id, title: "Secret title", updatedAt: 2 },
      { id: "a", title: "First", updatedAt: 1 }
    ]
    sessionState.currentSessionId = id
    try {
      render(<ChatSessionSelector />)
      expect(screen.getByText("temporary_chat.label")).toBeInTheDocument()
      open()
      expect(await screen.findByText("open-a")).toBeInTheDocument()
      expect(screen.queryByText(`open-${id}`)).not.toBeInTheDocument()
      expect(screen.queryByText("Secret title")).not.toBeInTheDocument()
    } finally {
      sessionState.currentSessionId = null
    }
  })

  it("does not follow a hit when the user stays in a temporary chat", async () => {
    sessionState.ensureMessageLoaded.mockClear()
    sessionState.sessions = [{ id: "a", title: "First", updatedAt: 1 }]
    sessionState.store = { currentSessionId: createTemporaryChatId() }
    sessionState.keyword = {
      hits: [
        {
          sessionId: "a",
          messageId: 7,
          role: "user",
          timestamp: 1,
          snippet: [{ text: "old words", match: true }]
        }
      ],
      searching: false
    }
    render(<ChatSessionSelector />)
    open()
    fireEvent.click(
      await screen.findByRole("button", { name: "sessions.search.open_result" })
    )
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(sessionState.ensureMessageLoaded).not.toHaveBeenCalled()
    sessionState.keyword = { hits: [], searching: false }
  })
})

describe("ChatSessionSelector as a column", () => {
  const renderDocked = () => {
    sessionState.sessions = [{ id: "a", title: "First", updatedAt: 1 }]
    const dock = document.body.appendChild(document.createElement("div"))
    const view = render(<ChatSessionSelector dock={dock} />)
    return { dock, view }
  }

  it("shows the list without a click and stays after a chat is picked", async () => {
    const { dock } = renderDocked()
    expect(dock.querySelector("aside")).toBeInTheDocument()

    fireEvent.click(screen.getByRole("button", { name: "open-a" }))

    expect(sessionState.setCurrentSessionId).toHaveBeenCalledWith("a")
    expect(dock.querySelector("aside")).toBeInTheDocument()
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    dock.remove()
  })

  it("folds away from the button that opens the drawer elsewhere", () => {
    const { dock } = renderDocked()
    const button = screen.getByRole("button", {
      name: "sessions.selector.title"
    })
    expect(button).toHaveAttribute("aria-expanded", "true")

    fireEvent.click(button)
    expect(dock.querySelector("aside")).not.toBeInTheDocument()
    fireEvent.click(button)
    expect(dock.querySelector("aside")).toBeInTheDocument()
    dock.remove()
  })
})
