import { act, renderHook } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { sweepVectorCleanupReceipts } from "@/lib/embeddings/vector-cleanup-receipts"
import { createAppError } from "@/lib/error-utils"
import { logger } from "@/lib/logger"
import * as repo from "@/lib/repositories/chat-history"
import { chatSessionStore, useChatSessions } from "../chat-session-store"

vi.mock("@/lib/repositories/chat-history")
vi.mock("@/lib/embeddings/vector-store", () => ({
  deleteVectors: vi.fn().mockResolvedValue(0)
}))
vi.mock("@/lib/embeddings/vector-cleanup-receipts", () => ({
  sweepVectorCleanupReceipts: vi.fn().mockResolvedValue(0)
}))
vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() }
}))
vi.mock("@/protocol/session-client", () => ({
  requestSessionDelete: vi.fn().mockResolvedValue(undefined)
}))

const mockRepo = vi.mocked(repo)

// Import deleteVectors after mocking so we get the mock instance
import { deleteVectors } from "@/lib/embeddings/vector-store"
import { requestSessionDelete } from "@/protocol/session-client"

const SESSION_ID = "session-abc"

/** Minimal helpers to avoid repeating loadSessionMessages dependencies */
function setupLoadSessionMessagesMocks(
  messages: any[] = [],
  session: unknown = { id: SESSION_ID, title: "Test", currentLeafId: undefined }
) {
  mockRepo.getSession.mockResolvedValue(session as any)
  mockRepo.getMessageTreeBySession.mockResolvedValue(
    messages.map((m) => ({
      id: m.id,
      parentId: m.parentId,
      timestamp: m.timestamp,
      hidden: m.metrics?.permissionNotice?.resolvedAt !== undefined
    })) as any
  )
  mockRepo.getMessagesByIds.mockImplementation(async (ids: any) =>
    messages.filter((m) =>
      ids.some((id: unknown) => String(id) === String(m.id))
    )
  )
  mockRepo.getFileMetadataByMessageIds.mockResolvedValue([])
}

function resetStore() {
  chatSessionStore.setState({
    sessions: [],
    currentSessionId: null,
    hasSession: false,
    hydrated: false,
    highlightedMessage: null,
    hasMoreMessages: false
  })
}

beforeEach(() => {
  resetStore()
  vi.clearAllMocks()
})

describe("initial chat history", () => {
  it("shares one load across all consumers and retries after failure", async () => {
    const { loadSessions } = chatSessionStore.getState()
    mockRepo.getAllSessionsOrderedByRecency
      .mockRejectedValueOnce(new Error("locked"))
      .mockResolvedValueOnce([])
    await expect(Promise.all([loadSessions(), loadSessions()])).rejects.toThrow(
      "locked"
    )
    expect(mockRepo.getAllSessionsOrderedByRecency).toHaveBeenCalledTimes(1)
    await Promise.all([loadSessions(), loadSessions(), loadSessions()])
    expect(mockRepo.getAllSessionsOrderedByRecency).toHaveBeenCalledTimes(2)
    expect(chatSessionStore.getState().hydrated).toBe(true)
  })
  it("keeps a new chat selected when an older snapshot arrives", async () => {
    const draft = {
      id: "draft",
      title: "Draft",
      createdAt: 2,
      updatedAt: 2,
      messages: []
    }
    const previous = { ...draft, id: "old" }
    mockRepo.getAllSessionsOrderedByRecency.mockImplementationOnce(async () => {
      chatSessionStore.setState({
        sessions: [draft],
        currentSessionId: draft.id,
        hasSession: true
      })
      return [previous, draft]
    })
    await chatSessionStore.getState().loadSessions()
    expect(chatSessionStore.getState()).toMatchObject({
      sessions: [draft, previous],
      currentSessionId: draft.id,
      hydrated: true
    })
    expect(mockRepo.getSession).not.toHaveBeenCalled()
  })
})

describe("loadSessionMessages", () => {
  const chain = (length: number) =>
    Array.from({ length }, (_unused, index) => ({
      id: index + 1,
      role: index % 2 === 0 ? ("user" as const) : ("assistant" as const),
      content: `message ${index + 1}`,
      sessionId: SESSION_ID,
      parentId: index === 0 ? undefined : index,
      timestamp: index + 1
    }))

  it("reads the tree narrowly and full rows only for the paginated path", async () => {
    const messages = chain(120)
    setupLoadSessionMessagesMocks(messages, {
      id: SESSION_ID,
      title: "T",
      currentLeafId: 120
    })
    chatSessionStore.setState({
      sessions: [
        { id: SESSION_ID, title: "T", createdAt: 1, updatedAt: 1, messages: [] }
      ],
      currentSessionId: SESSION_ID
    })

    await chatSessionStore.getState().loadSessionMessages(SESSION_ID)

    expect(mockRepo.getMessageTreeBySession).toHaveBeenCalledWith(SESSION_ID)
    expect(
      mockRepo.getMessagesBySessionOrderedByTimestamp
    ).not.toHaveBeenCalled()

    const pathIds = mockRepo.getMessagesByIds.mock.calls[0][0]
    expect(pathIds).toHaveLength(50)
    expect(pathIds[0]).toBe(71)
    expect(pathIds[49]).toBe(120)
    expect(mockRepo.getFileMetadataByMessageIds).toHaveBeenCalledWith(pathIds)

    const state = chatSessionStore.getState()
    expect(state.hasMoreMessages).toBe(true)
    const loaded = state.sessions[0].messages ?? []
    expect(loaded).toHaveLength(50)
    expect(loaded[0].content).toBe("message 71")
    expect(loaded[49].content).toBe("message 120")
  })

  it("keeps older messages the user scrolled up to when it reads again", async () => {
    const messages = chain(120)
    setupLoadSessionMessagesMocks(messages, {
      id: SESSION_ID,
      title: "T",
      currentLeafId: 120
    })
    chatSessionStore.setState({
      sessions: [
        {
          id: SESSION_ID,
          title: "T",
          createdAt: 1,
          updatedAt: 1,
          messages: messages.slice(20)
        }
      ],
      currentSessionId: SESSION_ID
    })

    await chatSessionStore
      .getState()
      .loadSessionMessages(SESSION_ID, { refresh: true })

    const state = chatSessionStore.getState()
    expect(state.sessions[0].messages?.[0].id).toBe(21)
    expect(state.sessions[0].messages).toHaveLength(100)
    expect(state.hasMoreMessages).toBe(true)
  })

  /**
   * The projection decoder drops rows it cannot read, and anything that
   * removed messages without repairing `sessions.currentLeafId` leaves the same
   * disagreement. Walking from an id the tree does not contain returns an empty
   * path, which renders as an empty conversation while the rows are intact.
   */
  it("loads from the newest node when the stored leaf is missing from the tree", async () => {
    const messages = chain(5)
    setupLoadSessionMessagesMocks(messages, {
      id: SESSION_ID,
      title: "T",
      // Never present in the tree — e.g. its row failed to decode.
      currentLeafId: 9999
    })
    chatSessionStore.setState({
      sessions: [
        { id: SESSION_ID, title: "T", createdAt: 1, updatedAt: 1, messages: [] }
      ],
      currentSessionId: SESSION_ID
    })

    await chatSessionStore.getState().loadSessionMessages(SESSION_ID)

    const state = chatSessionStore.getState()
    const loaded = state.sessions[0].messages ?? []
    expect(loaded.map((m) => m.id)).toEqual([1, 2, 3, 4, 5])
    expect(state.sessions[0].currentLeafId).toBe(5)
    expect(state.hasMoreMessages).toBe(false)
  })

  /**
   * The store's `currentLeafId` becomes the next message's `parentId` and is
   * persisted, so publishing a leaf guessed from an incomplete tree would
   * durably re-parent whatever the user sends next.
   */
  it("leaves the session untouched when the tree fails to decode", async () => {
    const messages = chain(5)
    setupLoadSessionMessagesMocks(messages, {
      id: SESSION_ID,
      title: "T",
      currentLeafId: 5
    })
    chatSessionStore.setState({
      sessions: [
        {
          id: SESSION_ID,
          title: "T",
          createdAt: 1,
          updatedAt: 1,
          messages: [{ id: 5, role: "user", content: "existing" } as never],
          currentLeafId: 5
        }
      ],
      currentSessionId: SESSION_ID
    })
    mockRepo.getMessageTreeBySession.mockRejectedValueOnce(
      new Error(
        "Message tree for a session did not decode: 1 of 5 rows unreadable"
      )
    )

    await chatSessionStore.getState().loadSessionMessages(SESSION_ID)

    const session = chatSessionStore.getState().sessions[0]
    // Crucially the leaf is not replaced by a guess, so the next send still
    // parents to the real branch.
    expect(session.currentLeafId).toBe(5)
    expect(session.messages).toHaveLength(1)
    expect(mockRepo.getMessagesByIds).not.toHaveBeenCalled()
  })

  it("does not persist a branch move when navigateToNode cannot read the tree", async () => {
    mockRepo.getMessageTreeBySession.mockRejectedValueOnce(
      new Error(
        "Message tree for a session did not decode: 1 of 5 rows unreadable"
      )
    )

    await chatSessionStore.getState().navigateToNode(SESSION_ID, 3)

    expect(mockRepo.updateSession).not.toHaveBeenCalled()
  })

  it("keeps sibling ids for forked branches off the narrow tree", async () => {
    const messages = [
      {
        id: 1,
        role: "user" as const,
        content: "root",
        sessionId: SESSION_ID,
        timestamp: 1
      },
      {
        id: 2,
        role: "assistant" as const,
        content: "branch a",
        sessionId: SESSION_ID,
        parentId: 1,
        timestamp: 2
      },
      {
        id: 3,
        role: "assistant" as const,
        content: "branch b",
        sessionId: SESSION_ID,
        parentId: 1,
        timestamp: 3
      }
    ]
    setupLoadSessionMessagesMocks(messages, {
      id: SESSION_ID,
      title: "T",
      currentLeafId: 3
    })
    chatSessionStore.setState({
      sessions: [
        { id: SESSION_ID, title: "T", createdAt: 1, updatedAt: 1, messages: [] }
      ],
      currentSessionId: SESSION_ID
    })

    await chatSessionStore.getState().loadSessionMessages(SESSION_ID)

    const state = chatSessionStore.getState()
    expect(state.hasMoreMessages).toBe(false)
    expect(state.sessions[0].currentLeafId).toBe(3)
    const loaded = state.sessions[0].messages ?? []
    expect(loaded.map((m) => m.id)).toEqual([1, 3])
    expect(loaded[1].siblingIds).toEqual([2, 3])
    expect(loaded[0].siblingIds).toBeUndefined()
  })

  /** Stepping back to a resolved notice showed an empty conversation. */
  it("does not count a resolved notice as a branch", async () => {
    const messages = [
      {
        id: 1,
        role: "user" as const,
        content: "open duckduckgo",
        sessionId: SESSION_ID,
        timestamp: 1
      },
      {
        id: 2,
        role: "assistant" as const,
        content: "Bookmarks access is off",
        sessionId: SESSION_ID,
        parentId: 1,
        timestamp: 2,
        metrics: {
          permissionNotice: {
            capabilityId: "bookmarks",
            focusId: "bookmarks",
            labelKey: "settings.permissions.bookmarks",
            missingPermissions: [],
            resolvedAt: 3
          }
        }
      },
      {
        id: 3,
        role: "assistant" as const,
        content: "Searching DuckDuckGo",
        sessionId: SESSION_ID,
        parentId: 1,
        timestamp: 4
      }
    ]
    setupLoadSessionMessagesMocks(messages, {
      id: SESSION_ID,
      title: "T",
      currentLeafId: 3
    })
    chatSessionStore.setState({
      sessions: [
        { id: SESSION_ID, title: "T", createdAt: 1, updatedAt: 1, messages: [] }
      ],
      currentSessionId: SESSION_ID
    })

    await chatSessionStore.getState().loadSessionMessages(SESSION_ID)

    const loaded = chatSessionStore.getState().sessions[0].messages ?? []
    expect(loaded.map((m) => m.id)).toEqual([1, 3])
    expect(loaded[1].siblingIds).toBeUndefined()
  })

  it("falls back to the newest tree node when the session has no leaf", async () => {
    const messages = chain(3)
    setupLoadSessionMessagesMocks(messages)
    chatSessionStore.setState({
      sessions: [
        { id: SESSION_ID, title: "T", createdAt: 1, updatedAt: 1, messages: [] }
      ],
      currentSessionId: SESSION_ID
    })

    await chatSessionStore.getState().loadSessionMessages(SESSION_ID)

    expect(chatSessionStore.getState().sessions[0].currentLeafId).toBe(3)
  })
})

describe("refreshing the open chat", () => {
  const stored = {
    id: 1,
    role: "user" as const,
    content: "Old",
    sessionId: SESSION_ID,
    timestamp: 1
  }
  const open = () => {
    chatSessionStore.setState({
      sessions: [
        {
          id: SESSION_ID,
          title: "T",
          createdAt: 1,
          updatedAt: 1,
          messages: [stored],
          currentLeafId: 1
        }
      ],
      currentSessionId: SESSION_ID
    })
    setupLoadSessionMessagesMocks([stored], {
      id: SESSION_ID,
      title: "T",
      currentLeafId: 1
    })
  }
  const shown = () => {
    const [session] = chatSessionStore.getState().sessions
    return [session.messages?.map(({ id }) => id), session.currentLeafId]
  }

  it("keeps a message sent while it was reading", async () => {
    open()
    const readRows = mockRepo.getMessagesByIds.getMockImplementation()
    mockRepo.appendMessage.mockResolvedValue(2)
    mockRepo.getMessagesByIds.mockImplementationOnce(async (ids) => {
      await chatSessionStore
        .getState()
        .addMessage(SESSION_ID, { role: "user", content: "New" })
      return readRows?.(ids) ?? []
    })
    await chatSessionStore
      .getState()
      .loadSessionMessages(SESSION_ID, { refresh: true })
    expect(shown()).toEqual([[1, 2], 2])
  })

  it("does not show a message twice when it read the new row first", async () => {
    open()
    mockRepo.appendMessage.mockImplementation(async () => {
      const sent = { ...stored, id: 2, parentId: 1, timestamp: 2 }
      setupLoadSessionMessagesMocks([stored, sent], {
        id: SESSION_ID,
        title: "T",
        currentLeafId: 2
      })
      await chatSessionStore
        .getState()
        .loadSessionMessages(SESSION_ID, { refresh: true })
      return 2
    })
    await chatSessionStore
      .getState()
      .addMessage(SESSION_ID, { role: "user", content: "New" })
    expect(shown()).toEqual([[1, 2], 2])
  })
})

describe("loadMoreMessages", () => {
  it("does not publish pagination state after the active session changes", async () => {
    let resolveParent: (value: unknown) => void = () => undefined
    mockRepo.getMessageAncestorPage.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveParent = resolve
        }) as any
    )

    chatSessionStore.setState({
      sessions: [
        {
          id: SESSION_ID,
          title: "Old",
          createdAt: 1,
          updatedAt: 1,
          messages: [
            {
              id: 2,
              parentId: 1,
              role: "assistant" as const,
              content: "latest"
            }
          ]
        },
        {
          id: "session-new",
          title: "New",
          createdAt: 2,
          updatedAt: 2,
          messages: []
        }
      ],
      currentSessionId: SESSION_ID,
      hasMoreMessages: true
    })

    const pending = chatSessionStore.getState().loadMoreMessages()
    chatSessionStore.setState({
      currentSessionId: "session-new",
      hasMoreMessages: false
    })
    resolveParent([
      {
        id: 1,
        sessionId: SESSION_ID,
        role: "user",
        content: "older"
      }
    ])
    await pending

    expect(chatSessionStore.getState().hasMoreMessages).toBe(false)
    expect(chatSessionStore.getState().sessions[0].messages).toHaveLength(1)
    expect(mockRepo.getFileMetadataByMessageIds).not.toHaveBeenCalled()
  })
})

// ---------------------------------------------------------------------------
// addMessage
// ---------------------------------------------------------------------------

describe("addMessage", () => {
  it.each([10, undefined])(
    "keeps tied-timestamp siblings in reload order without reloading images for parent %s",
    async (parentId) => {
      mockRepo.appendMessage.mockResolvedValue(22)
      mockRepo.getMessageTreeBySession.mockResolvedValue([
        { id: 22, parentId, timestamp: 1, hidden: false },
        { id: 23, parentId, timestamp: 1, hidden: true },
        { id: 21, parentId, timestamp: 1, hidden: false }
      ])
      const images = [
        {
          imageId: "kept-image",
          base64: "AA==",
          mimeType: "image/png",
          fileName: "kept.png",
          size: 1
        }
      ]
      chatSessionStore.setState({
        currentSessionId: SESSION_ID,
        sessions: [
          {
            id: SESSION_ID,
            title: "Branches",
            createdAt: 1,
            updatedAt: 1,
            currentLeafId: parentId,
            messages:
              parentId === undefined
                ? []
                : [{ id: parentId, role: "user", content: "question", images }]
          }
        ]
      })
      await chatSessionStore.getState().addMessage(SESSION_ID, {
        role: "assistant",
        content: "another answer"
      })
      const messages = chatSessionStore.getState().sessions[0].messages!
      expect(messages.at(-1)).toMatchObject({ id: 22, siblingIds: [21, 22] })
      if (parentId !== undefined) expect(messages[0].images).toBe(images)
      expect(mockRepo.getFileMetadataByMessageIds).not.toHaveBeenCalled()
      expect(mockRepo.getMessageTreeBySession).toHaveBeenCalledWith(SESSION_ID)
    }
  )

  it("keeps a committed append successful if the branch metadata refresh fails", async () => {
    mockRepo.appendMessage.mockResolvedValue(22)
    mockRepo.getMessageTreeBySession.mockRejectedValue(
      new Error("metadata read failed")
    )
    chatSessionStore.setState({
      currentSessionId: SESSION_ID,
      sessions: [
        { id: SESSION_ID, title: "T", createdAt: 1, updatedAt: 1, messages: [] }
      ]
    })
    await expect(
      chatSessionStore
        .getState()
        .addMessage(SESSION_ID, { role: "user", content: "saved" })
    ).resolves.toBe(22)
    expect(
      chatSessionStore.getState().sessions[0].messages?.at(-1)
    ).toMatchObject({ id: 22, content: "saved" })
  })

  it("atomically appends a message with the correct shape", async () => {
    mockRepo.appendMessage.mockResolvedValue(99)
    setupLoadSessionMessagesMocks()

    chatSessionStore.setState({
      sessions: [
        {
          id: SESSION_ID,
          title: "T",
          createdAt: 1,
          updatedAt: 1,
          messages: [],
          currentLeafId: undefined
        }
      ],
      currentSessionId: SESSION_ID
    })

    const message = {
      role: "user" as const,
      content: "hello",
      timestamp: 1000
    }
    await chatSessionStore.getState().addMessage(SESSION_ID, message as any)

    expect(mockRepo.appendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: SESSION_ID,
        role: "user",
        content: "hello",
        timestamp: 1000
      }),
      [],
      expect.objectContaining({ id: SESSION_ID })
    )
  })

  it("updates local leaf state after the atomic append", async () => {
    mockRepo.appendMessage.mockResolvedValue(42)
    setupLoadSessionMessagesMocks(
      [{ id: 42, role: "user", content: "hi", timestamp: 2 }],
      { id: SESSION_ID, title: "Test", currentLeafId: 42 }
    )

    chatSessionStore.setState({
      sessions: [
        {
          id: SESSION_ID,
          title: "T",
          createdAt: 1,
          updatedAt: 1,
          messages: [],
          currentLeafId: undefined
        }
      ],
      currentSessionId: SESSION_ID
    })

    await chatSessionStore
      .getState()
      .addMessage(SESSION_ID, { role: "user", content: "hi" } as any)

    expect(mockRepo.appendMessage).toHaveBeenCalledOnce()
    expect(chatSessionStore.getState().sessions[0]?.currentLeafId).toBe(42)
  })

  it("includes attachments in the atomic append", async () => {
    mockRepo.appendMessage.mockResolvedValue(10)
    setupLoadSessionMessagesMocks()

    chatSessionStore.setState({
      sessions: [
        {
          id: SESSION_ID,
          title: "T",
          createdAt: 1,
          updatedAt: 1,
          messages: [],
          currentLeafId: undefined
        }
      ],
      currentSessionId: SESSION_ID
    })

    const attachment = {
      fileId: "f1",
      fileType: "image/png",
      fileName: "photo.png",
      fileSize: 100,
      data: new Uint8Array([1])
    }
    await chatSessionStore.getState().addMessage(SESSION_ID, {
      role: "user",
      content: "pic",
      attachments: [attachment]
    } as any)

    expect(mockRepo.appendMessage).toHaveBeenCalledWith(
      expect.anything(),
      expect.arrayContaining([
        expect.objectContaining({
          fileId: "f1",
          sessionId: SESSION_ID
        })
      ]),
      expect.objectContaining({ id: SESSION_ID })
    )
  })

  it("keeps the known append locally without reloading the chat and its images", async () => {
    mockRepo.appendMessage.mockResolvedValue(5)
    setupLoadSessionMessagesMocks()

    chatSessionStore.setState({
      sessions: [
        {
          id: SESSION_ID,
          title: "T",
          createdAt: 1,
          updatedAt: 1,
          messages: [],
          currentLeafId: undefined
        }
      ],
      currentSessionId: SESSION_ID
    })

    await chatSessionStore
      .getState()
      .addMessage(SESSION_ID, { role: "user", content: "x" } as any)

    expect(mockRepo.getSession).not.toHaveBeenCalled()
    expect(mockRepo.getFileMetadataByMessageIds).not.toHaveBeenCalled()
  })

  it("uses last message id as parentId when currentLeafId is not set", async () => {
    mockRepo.appendMessage.mockResolvedValue(7)
    setupLoadSessionMessagesMocks()

    chatSessionStore.setState({
      sessions: [
        {
          id: SESSION_ID,
          title: "T",
          createdAt: 1,
          updatedAt: 1,
          currentLeafId: undefined,
          messages: [{ id: 55, role: "user" as const, content: "prev" }]
        }
      ],
      currentSessionId: SESSION_ID
    })

    await chatSessionStore
      .getState()
      .addMessage(SESSION_ID, { role: "assistant", content: "resp" } as any)

    expect(mockRepo.appendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ parentId: 55 }),
      [],
      expect.objectContaining({ id: SESSION_ID })
    )
  })

  it("keeps the optimistic message when post-save refresh fails", async () => {
    mockRepo.appendMessage.mockResolvedValue(8)
    mockRepo.getSession.mockRejectedValue(new Error("read failed"))

    chatSessionStore.setState({
      sessions: [
        {
          id: SESSION_ID,
          title: "T",
          createdAt: 1,
          updatedAt: 1,
          messages: []
        }
      ],
      currentSessionId: SESSION_ID
    })

    await expect(
      chatSessionStore
        .getState()
        .addMessage(SESSION_ID, { role: "user", content: "saved" } as any)
    ).resolves.toBe(8)

    expect(chatSessionStore.getState().sessions[0]?.messages).toEqual([
      expect.objectContaining({ id: 8, content: "saved" })
    ])
  })
})

// ---------------------------------------------------------------------------
// updateMessage
// ---------------------------------------------------------------------------

describe("updateMessage", () => {
  beforeEach(() => {
    chatSessionStore.setState({
      sessions: [
        {
          id: SESSION_ID,
          title: "T",
          createdAt: 1,
          updatedAt: 1,
          messages: [{ id: 11, role: "user" as const, content: "original" }],
          currentLeafId: 11
        }
      ],
      currentSessionId: SESSION_ID
    })
  })

  it("calls repo.updateMessage when skipDb=false (default)", async () => {
    mockRepo.updateMessage.mockResolvedValue(undefined as any)

    await chatSessionStore
      .getState()
      .updateMessage(11, { content: "updated" }, false)

    expect(mockRepo.updateMessage).toHaveBeenCalledWith(11, {
      content: "updated"
    })
  })

  it("does NOT call repo.updateMessage when skipDb=true", async () => {
    await chatSessionStore
      .getState()
      .updateMessage(11, { content: "skip" }, true)

    expect(mockRepo.updateMessage).not.toHaveBeenCalled()
  })

  it("persists generated images through the atomic image writer", async () => {
    const images = [
      {
        imageId: "generated-1",
        fileName: "generated-image.png",
        mimeType: "image/png",
        size: 3,
        base64: "AQID",
        origin: "model-generated" as const
      }
    ]
    mockRepo.updateMessageWithImages.mockResolvedValue(undefined as any)

    await chatSessionStore
      .getState()
      .updateMessage(11, { content: "", images, done: true }, false)

    expect(mockRepo.updateMessageWithImages).toHaveBeenCalledWith(
      11,
      { content: "", images, done: true },
      images
    )
    expect(mockRepo.updateMessage).not.toHaveBeenCalled()
    expect(chatSessionStore.getState().sessions[0]?.messages?.[0].images).toBe(
      images
    )
  })

  it("updates the message content in store state", async () => {
    mockRepo.updateMessage.mockResolvedValue(undefined as any)

    await chatSessionStore
      .getState()
      .updateMessage(11, { content: "new content" }, false)

    const session = chatSessionStore
      .getState()
      .sessions.find((s) => s.id === SESSION_ID)
    const msg = session?.messages?.find((m) => m.id === 11)
    expect(msg?.content).toBe("new content")
  })

  it("leaves revision invalidation to the repository when content changes", async () => {
    mockRepo.updateMessage.mockResolvedValue(undefined as any)
    vi.mocked(deleteVectors).mockResolvedValue(0)

    await chatSessionStore
      .getState()
      .updateMessage(11, { content: "changed" }, false)

    // deleteVectors is called asynchronously — flush microtasks
    await Promise.resolve()
    expect(mockRepo.updateMessage).toHaveBeenCalledWith(11, {
      content: "changed"
    })
    expect(deleteVectors).not.toHaveBeenCalled()
  })
})

describe("deleteMessage", () => {
  it("waits for the immediate vector-cleanup attempt", async () => {
    let finishSweep: () => void = () => undefined
    vi.mocked(sweepVectorCleanupReceipts).mockImplementationOnce(
      () =>
        new Promise<number>((resolve) => {
          finishSweep = () => resolve(1)
        })
    )
    mockRepo.deleteMessageSubtree.mockResolvedValue({
      sessionId: SESSION_ID,
      messageIds: [11],
      repairedLeaf: false
    })
    setupLoadSessionMessagesMocks()

    let resolved = false
    const deletion = chatSessionStore
      .getState()
      .deleteMessage(11)
      .then(() => {
        resolved = true
      })

    await vi.waitFor(() => {
      expect(sweepVectorCleanupReceipts).toHaveBeenCalledOnce()
    })
    expect(resolved).toBe(false)

    finishSweep()
    await deletion
    expect(resolved).toBe(true)
  })

  it("keeps committed deletion state when immediate vector cleanup fails", async () => {
    const cleanupError = new Error("Dexie unavailable")
    vi.mocked(sweepVectorCleanupReceipts).mockRejectedValueOnce(cleanupError)
    mockRepo.deleteMessageSubtree.mockResolvedValue({
      sessionId: SESSION_ID,
      messageIds: [11],
      repairedLeaf: false
    })
    setupLoadSessionMessagesMocks([], {
      id: SESSION_ID,
      title: "T",
      currentLeafId: undefined
    })
    chatSessionStore.setState({
      sessions: [
        {
          id: SESSION_ID,
          title: "T",
          createdAt: 1,
          updatedAt: 1,
          messages: [{ id: 11, role: "user", content: "delete me" }]
        }
      ],
      currentSessionId: SESSION_ID
    })

    await expect(
      chatSessionStore.getState().deleteMessage(11)
    ).resolves.toBeUndefined()
    expect(chatSessionStore.getState().sessions[0].messages).toEqual([])
    expect(logger.error).toHaveBeenCalledWith(
      "Failed to sweep message embeddings",
      "chatSessionStore",
      { error: cleanupError }
    )
  })

  it("contains a failed post-delete refresh", async () => {
    mockRepo.deleteMessageSubtree.mockResolvedValue({
      sessionId: SESSION_ID,
      messageIds: [11],
      repairedLeaf: true
    })
    mockRepo.getSession.mockRejectedValueOnce(new Error("read-back failed"))

    chatSessionStore.setState({
      sessions: [
        {
          id: SESSION_ID,
          title: "T",
          createdAt: 1,
          updatedAt: 1,
          messages: [{ id: 11, role: "user", content: "delete me" }],
          currentLeafId: 11
        }
      ],
      currentSessionId: SESSION_ID
    })

    await expect(
      chatSessionStore.getState().deleteMessage(11)
    ).resolves.toBeUndefined()
    expect(chatSessionStore.getState().sessions[0].messages).toEqual([])
    expect(logger.error).toHaveBeenCalledWith(
      "Failed to refresh messages after delete",
      "chatSessionStore",
      expect.objectContaining({
        error: expect.any(Error),
        sessionId: SESSION_ID,
        messageId: 11
      })
    )
  })
})

// ---------------------------------------------------------------------------
// forkMessage
// ---------------------------------------------------------------------------

describe("forkMessage", () => {
  it("calls repo.getMessage to get the original message", async () => {
    mockRepo.getMessage.mockResolvedValue({
      id: 20,
      role: "user",
      content: "original",
      sessionId: SESSION_ID,
      parentId: 10,
      model: "llama3"
    } as any)
    mockRepo.appendMessage.mockResolvedValue(21)
    setupLoadSessionMessagesMocks()

    chatSessionStore.setState({
      sessions: [
        {
          id: SESSION_ID,
          title: "T",
          createdAt: 1,
          updatedAt: 1,
          messages: [],
          currentLeafId: 20
        }
      ],
      currentSessionId: SESSION_ID
    })

    await chatSessionStore.getState().forkMessage(SESSION_ID, 20, "forked")

    expect(mockRepo.getMessage).toHaveBeenCalledWith(20)
  })

  it("atomically appends the fork with the original parent, role and files", async () => {
    mockRepo.getMessage.mockResolvedValue({
      id: 20,
      role: "user",
      content: "original",
      sessionId: SESSION_ID,
      parentId: 10,
      model: "llama3"
    } as any)
    mockRepo.appendMessage.mockResolvedValue(21)
    setupLoadSessionMessagesMocks()
    const files = [{ id: 5, fileId: "doc", fileName: "a.pdf" }] as any
    mockRepo.getFileMetadataByMessageIds.mockImplementation(async (ids) =>
      ids[0] === 20 ? files : []
    )

    chatSessionStore.setState({
      sessions: [
        {
          id: SESSION_ID,
          title: "T",
          createdAt: 1,
          updatedAt: 1,
          messages: [],
          currentLeafId: 20
        }
      ],
      currentSessionId: SESSION_ID
    })

    await chatSessionStore.getState().forkMessage(SESSION_ID, 20, "forked")

    expect(mockRepo.appendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        role: "user",
        content: "forked",
        parentId: 10,
        sessionId: SESSION_ID
      }),
      files,
      expect.objectContaining({ id: SESSION_ID })
    )
  })

  it("returns the id from the atomic fork append", async () => {
    mockRepo.getMessage.mockResolvedValue({
      id: 20,
      role: "user",
      content: "original",
      sessionId: SESSION_ID,
      parentId: 10,
      model: "llama3"
    } as any)
    mockRepo.appendMessage.mockResolvedValue(21)
    setupLoadSessionMessagesMocks()

    chatSessionStore.setState({
      sessions: [
        {
          id: SESSION_ID,
          title: "T",
          createdAt: 1,
          updatedAt: 1,
          messages: [],
          currentLeafId: 20
        }
      ],
      currentSessionId: SESSION_ID
    })

    await expect(
      chatSessionStore.getState().forkMessage(SESSION_ID, 20, "forked")
    ).resolves.toBe(21)
  })

  it("returns the new message id", async () => {
    mockRepo.getMessage.mockResolvedValue({
      id: 20,
      role: "user",
      content: "original",
      sessionId: SESSION_ID,
      parentId: 10,
      model: "llama3"
    } as any)
    mockRepo.appendMessage.mockResolvedValue(99)
    setupLoadSessionMessagesMocks()

    chatSessionStore.setState({
      sessions: [
        {
          id: SESSION_ID,
          title: "T",
          createdAt: 1,
          updatedAt: 1,
          messages: [],
          currentLeafId: 20
        }
      ],
      currentSessionId: SESSION_ID
    })

    const newId = await chatSessionStore
      .getState()
      .forkMessage(SESSION_ID, 20, "forked")

    expect(newId).toBe(99)
  })

  it("returns undefined when original message is not found", async () => {
    mockRepo.getMessage.mockResolvedValue(undefined as any)

    chatSessionStore.setState({
      sessions: [
        {
          id: SESSION_ID,
          title: "T",
          createdAt: 1,
          updatedAt: 1,
          messages: [],
          currentLeafId: undefined
        }
      ],
      currentSessionId: SESSION_ID
    })

    const result = await chatSessionStore
      .getState()
      .forkMessage(SESSION_ID, 999, "forked")

    expect(result).toBeUndefined()
    expect(mockRepo.addMessage).not.toHaveBeenCalled()
  })
})

// ---------------------------------------------------------------------------
// navigateToNode
// ---------------------------------------------------------------------------

describe("navigateToNode", () => {
  beforeEach(() => {
    mockRepo.updateSession.mockResolvedValue(undefined as any)
    setupLoadSessionMessagesMocks()
    chatSessionStore.setState({
      sessions: [
        {
          id: SESSION_ID,
          title: "T",
          createdAt: 1,
          updatedAt: 1,
          messages: [],
          currentLeafId: undefined
        }
      ],
      currentSessionId: SESSION_ID
    })
  })

  it("calls repo.updateSession with nodeId when exact=true", async () => {
    await chatSessionStore.getState().navigateToNode(SESSION_ID, 30, true)

    expect(mockRepo.updateSession).toHaveBeenCalledWith(SESSION_ID, {
      currentLeafId: 30
    })
  })

  it("resolves the leaf from the narrow message tree when exact=false", async () => {
    setupLoadSessionMessagesMocks([
      { id: 30, role: "user", content: "msg", timestamp: 1 },
      {
        id: 31,
        role: "assistant",
        content: "reply",
        parentId: 30,
        timestamp: 2
      }
    ])

    await chatSessionStore.getState().navigateToNode(SESSION_ID, 30, false)

    expect(mockRepo.getMessageTreeBySession).toHaveBeenCalledWith(SESSION_ID)
    expect(
      mockRepo.getMessagesBySessionOrderedByTimestamp
    ).not.toHaveBeenCalled()
    expect(mockRepo.updateSession).toHaveBeenCalledWith(SESSION_ID, {
      currentLeafId: 31
    })
  })

  it("default (no exact arg) behaves like exact=false and fetches messages", async () => {
    setupLoadSessionMessagesMocks([
      { id: 30, role: "user", content: "msg", timestamp: 1 }
    ])

    await chatSessionStore.getState().navigateToNode(SESSION_ID, 30)

    expect(mockRepo.getMessageTreeBySession).toHaveBeenCalledWith(SESSION_ID)
  })
})

// ---------------------------------------------------------------------------
// loadSessions — already-hydrated guard
// ---------------------------------------------------------------------------

describe("loadSessions when hydrated=true", () => {
  it("is a no-op when hydrated=true", async () => {
    chatSessionStore.setState({
      sessions: [
        {
          id: SESSION_ID,
          title: "existing",
          createdAt: 1,
          updatedAt: 1,
          messages: []
        }
      ],
      currentSessionId: SESSION_ID,
      hasSession: true,
      hydrated: true
    })

    await chatSessionStore.getState().loadSessions()

    expect(mockRepo.getAllSessionsOrderedByRecency).not.toHaveBeenCalled()
  })
})

// ---------------------------------------------------------------------------
// togglePinSession / setSessionSystemPrompt
// ---------------------------------------------------------------------------

const seedSession = (extra: Record<string, unknown> = {}) => {
  chatSessionStore.setState({
    sessions: [
      {
        id: SESSION_ID,
        title: "T",
        createdAt: 1,
        updatedAt: 1,
        messages: [],
        ...extra
      }
    ],
    currentSessionId: SESSION_ID,
    hasSession: true,
    hydrated: true
  })
}

describe("togglePinSession", () => {
  it("flips and persists the pinned flag", async () => {
    mockRepo.updateSession.mockResolvedValue(undefined as any)
    seedSession({ pinned: false })

    await chatSessionStore.getState().togglePinSession(SESSION_ID)

    expect(mockRepo.updateSession).toHaveBeenCalledWith(SESSION_ID, {
      pinned: true
    })
    expect(chatSessionStore.getState().sessions[0].pinned).toBe(true)
  })
})

describe("setSessionSystemPrompt", () => {
  it("persists a trimmed prompt", async () => {
    mockRepo.updateSession.mockResolvedValue(undefined as any)
    seedSession()

    await chatSessionStore
      .getState()
      .setSessionSystemPrompt(SESSION_ID, "  Be concise  ")

    expect(mockRepo.updateSession).toHaveBeenCalledWith(SESSION_ID, {
      systemPrompt: "Be concise"
    })
    expect(chatSessionStore.getState().sessions[0].systemPrompt).toBe(
      "Be concise"
    )
  })

  it("clears the override when given only whitespace", async () => {
    mockRepo.updateSession.mockResolvedValue(undefined as any)
    seedSession({ systemPrompt: "old" })

    await chatSessionStore.getState().setSessionSystemPrompt(SESSION_ID, "   ")

    expect(mockRepo.updateSession).toHaveBeenCalledWith(SESSION_ID, {
      systemPrompt: undefined
    })
    expect(chatSessionStore.getState().sessions[0].systemPrompt).toBeUndefined()
  })
})

describe("setSessionTags", () => {
  it("normalizes, deduplicates, and persists tags", async () => {
    mockRepo.updateSession.mockResolvedValue(undefined as any)
    seedSession()

    await chatSessionStore
      .getState()
      .setSessionTags?.(SESSION_ID, [" work ", "research", "work", ""])

    expect(mockRepo.updateSession).toHaveBeenCalledWith(SESSION_ID, {
      tags: ["work", "research"]
    })
    expect(chatSessionStore.getState().sessions[0].tags).toEqual([
      "work",
      "research"
    ])
  })
})

describe("deleteSession", () => {
  it("preserves the active chat and its loaded messages when another chat is deleted", async () => {
    seedSession()
    const active = {
      ...chatSessionStore.getState().sessions[0],
      id: "active-chat",
      messages: [
        {
          id: 9,
          role: "assistant" as const,
          content: "Keep reading",
          timestamp: 1
        }
      ]
    }
    chatSessionStore.setState({
      sessions: [chatSessionStore.getState().sessions[0], active],
      currentSessionId: active.id,
      hasSession: true,
      hasMoreMessages: true
    })
    const load = vi.spyOn(chatSessionStore.getState(), "loadSessionMessages")
    await chatSessionStore.getState().deleteSession(SESSION_ID)
    expect(chatSessionStore.getState().currentSessionId).toBe(active.id)
    expect(chatSessionStore.getState().sessions).toEqual([active])
    expect(chatSessionStore.getState().hasMoreMessages).toBe(true)
    expect(load).not.toHaveBeenCalled()
    load.mockRestore()
  })

  /**
   * The Undo window commits from `pagehide`, and the page may be gone at the
   * next tick. The whole delete must therefore be handed to the background
   * before this first yields, and nothing here may touch storage itself.
   */
  it("hands the whole delete to the background before it first yields", async () => {
    seedSession()
    vi.mocked(requestSessionDelete).mockClear()
    mockRepo.deleteSessionRow.mockClear()
    mockRepo.deleteMessagesBySession.mockClear()
    mockRepo.deleteFilesBySession.mockClear()
    vi.mocked(deleteVectors).mockClear()

    const pending = chatSessionStore.getState().deleteSession(SESSION_ID)
    expect(requestSessionDelete).toHaveBeenCalledWith(SESSION_ID)
    await pending

    expect(mockRepo.deleteSessionRow).not.toHaveBeenCalled()
    expect(mockRepo.deleteMessagesBySession).not.toHaveBeenCalled()
    expect(mockRepo.deleteFilesBySession).not.toHaveBeenCalled()
    expect(deleteVectors).not.toHaveBeenCalled()
    expect(chatSessionStore.getState().sessions).toEqual([])
  })
})

describe("deleteSession after a failed request", () => {
  /**
   * The background runs a delete it received to the end and takes no
   * signal, so a timed-out request is a delete still in progress. Showing
   * the chat again would offer one that can no longer load.
   */
  it("drops the chat when the request timed out", async () => {
    seedSession()
    vi.mocked(requestSessionDelete).mockRejectedValueOnce(
      createAppError("RPC sessions.delete timed out", { status: 408 })
    )
    await expect(
      chatSessionStore.getState().deleteSession(SESSION_ID)
    ).resolves.toBeUndefined()
    expect(mockRepo.getSession).not.toHaveBeenCalled()
    expect(chatSessionStore.getState().sessions).toEqual([])
    expect(chatSessionStore.getState().currentSessionId).toBeNull()
  })

  it("keeps the chat when the delete failed and its row is still stored", async () => {
    seedSession()
    vi.mocked(requestSessionDelete).mockRejectedValueOnce(
      createAppError("failed", { status: 500 })
    )
    mockRepo.getSession.mockResolvedValueOnce({ id: SESSION_ID } as never)
    await expect(
      chatSessionStore.getState().deleteSession(SESSION_ID)
    ).resolves.toBeUndefined()
    expect(mockRepo.getSession).toHaveBeenCalledWith(SESSION_ID)
    expect(chatSessionStore.getState().sessions.map((s) => s.id)).toEqual([
      SESSION_ID
    ])
    expect(chatSessionStore.getState().currentSessionId).toBe(SESSION_ID)
  })

  it("drops the chat when the delete failed after its row was removed", async () => {
    seedSession()
    vi.mocked(requestSessionDelete).mockRejectedValueOnce(
      createAppError("failed", { status: 500 })
    )
    mockRepo.getSession.mockResolvedValueOnce(undefined)
    await chatSessionStore.getState().deleteSession(SESSION_ID)
    expect(chatSessionStore.getState().sessions).toEqual([])
  })

  it("keeps the chat when neither the delete nor the row can be confirmed", async () => {
    seedSession()
    vi.mocked(requestSessionDelete).mockRejectedValueOnce(new Error("gone"))
    mockRepo.getSession.mockRejectedValueOnce(new Error("owner down"))
    await chatSessionStore.getState().deleteSession(SESSION_ID)
    expect(chatSessionStore.getState().sessions.map((s) => s.id)).toEqual([
      SESSION_ID
    ])
  })
})

describe("chat message residency and subscriptions", () => {
  it("projects each session snapshot only once across metadata subscribers", async () => {
    const title = vi.fn(() => "Shared metadata")
    const sessions = [
      {
        id: SESSION_ID,
        get title() {
          return title()
        },
        createdAt: 1,
        updatedAt: 1,
        messages: []
      }
    ]
    chatSessionStore.setState({
      sessions,
      currentSessionId: SESSION_ID,
      hasSession: true
    })
    const { result } = renderHook(() => [
      useChatSessions(false),
      useChatSessions(false),
      useChatSessions(false)
    ])
    expect(title).toHaveBeenCalledOnce()
    expect(result.current[0].sessions).toBe(result.current[1].sessions)
    title.mockClear()
    await act(async () =>
      chatSessionStore.setState({ sessions: [...sessions] })
    )
    expect(title).toHaveBeenCalledOnce()
    expect(result.current[0].sessions).toBe(result.current[2].sessions)
  })

  it("releases inactive messages and reloads their image references on reopen", async () => {
    const message = {
      id: 1,
      role: "assistant" as const,
      content: "saved",
      timestamp: 1
    }
    chatSessionStore.setState({
      sessions: [
        {
          id: SESSION_ID,
          title: "A",
          createdAt: 1,
          updatedAt: 1,
          currentLeafId: 1,
          messages: [
            {
              ...message,
              images: [
                {
                  imageId: "image-1",
                  base64: "AQID",
                  mimeType: "image/png",
                  fileName: "photo.png",
                  size: 3
                }
              ]
            }
          ]
        },
        { id: "other", title: "B", createdAt: 1, updatedAt: 1, messages: [] }
      ],
      currentSessionId: SESSION_ID,
      hasSession: true,
      highlightedMessage: message
    })
    setupLoadSessionMessagesMocks([])
    chatSessionStore.getState().setCurrentSessionId("other")
    expect(chatSessionStore.getState().sessions[0].messages).toEqual([])
    expect(chatSessionStore.getState().sessions[0].currentLeafId).toBe(1)
    expect(chatSessionStore.getState().highlightedMessage).toBeNull()
    setupLoadSessionMessagesMocks([message], {
      id: SESSION_ID,
      title: "A",
      currentLeafId: 1
    })
    mockRepo.getFileMetadataByMessageIds.mockResolvedValue([
      {
        fileId: "image-1",
        fileType: "image/png",
        fileName: "photo.png",
        fileSize: 3,
        id: 41,
        processedAt: 1,
        messageId: 1,
        sessionId: SESSION_ID
      }
    ])
    chatSessionStore.getState().setCurrentSessionId(SESSION_ID)
    await chatSessionStore.getState().loadSessionMessages(SESSION_ID)
    expect(chatSessionStore.getState().sessions[0].messages?.[0].content).toBe(
      "saved"
    )
    // Reopening reads the image reference, not its bytes.
    expect(
      chatSessionStore.getState().sessions[0].messages?.[0].images?.[0]
    ).toMatchObject({ id: 41, imageId: "image-1", base64: "" })
  })

  it("keeps metadata subscribers stable during streaming and updates them on rename", async () => {
    chatSessionStore.setState({
      sessions: [
        {
          id: SESSION_ID,
          title: "A",
          createdAt: 1,
          updatedAt: 1,
          messages: [{ id: 1, role: "assistant", content: "", timestamp: 1 }]
        }
      ],
      currentSessionId: SESSION_ID,
      hasSession: true
    })
    let renders = 0
    const { result } = renderHook(() => {
      renders += 1
      return useChatSessions(false)
    })
    const initial = result.current.sessions
    await act(async () => {
      await chatSessionStore
        .getState()
        .updateMessage(1, { content: "token" }, true)
    })
    expect(renders).toBe(1)
    expect(result.current.sessions).toBe(initial)
    await act(async () =>
      chatSessionStore.getState().renameSessionTitle(SESSION_ID, "Renamed")
    )
    expect(result.current.sessions[0].title).toBe("Renamed")
    expect(renders).toBe(2)
  })
})

describe("naming a chat", () => {
  const seed = (extra: Record<string, unknown> = {}) =>
    chatSessionStore.setState({
      sessions: [
        {
          id: SESSION_ID,
          title: "New Chat",
          createdAt: 1,
          updatedAt: 1,
          messages: [],
          ...extra
        }
      ] as never,
      currentSessionId: SESSION_ID,
      hasSession: true
    })

  it("stores a trimmed, single-line, capped title and marks it as the user's", async () => {
    seed()
    mockRepo.updateSession.mockResolvedValue(1)
    const { result } = renderHook(() => useChatSessions(false))

    let saved: boolean | undefined
    await act(async () => {
      saved = await result.current.setSessionTitle(
        SESSION_ID,
        `  Trip\n  to   ${"x".repeat(200)}  `
      )
    })

    const title = `Trip to ${"x".repeat(92)}`
    expect(saved).toBe(true)
    expect(mockRepo.updateSession).toHaveBeenCalledWith(SESSION_ID, {
      title,
      titleSource: "manual"
    })
    expect(chatSessionStore.getState().sessions[0]).toMatchObject({
      title,
      titleSource: "manual"
    })
    expect(title).toHaveLength(100)
  })

  it("refuses an empty title and changes nothing", async () => {
    seed()
    const { result } = renderHook(() => useChatSessions(false))

    let saved: boolean | undefined
    await act(async () => {
      saved = await result.current.setSessionTitle(SESSION_ID, "   \n ")
    })

    expect(saved).toBe(false)
    expect(mockRepo.updateSession).not.toHaveBeenCalled()
    expect(chatSessionStore.getState().sessions[0].title).toBe("New Chat")
  })

  it("never lets the automatic first-message title replace a manual one", async () => {
    seed({ title: "Mine", titleSource: "manual" })
    const { result } = renderHook(() => useChatSessions(false))

    await act(async () => {
      await result.current.renameSessionTitle(SESSION_ID, "first line of chat")
    })

    expect(mockRepo.updateSession).not.toHaveBeenCalled()
    expect(chatSessionStore.getState().sessions[0].title).toBe("Mine")
  })

  it("waits for a manual save in flight before the automatic title checks", async () => {
    seed()
    let finishManual = () => {}
    mockRepo.updateSession.mockImplementationOnce(
      () => new Promise((resolve) => (finishManual = () => resolve(1)))
    )
    const { result } = renderHook(() => useChatSessions(false))

    await act(async () => {
      const manual = result.current.setSessionTitle(SESSION_ID, "Mine")
      const auto = result.current.renameSessionTitle(SESSION_ID, "first line")
      await vi.waitFor(() => expect(mockRepo.updateSession).toHaveBeenCalled())
      finishManual()
      await Promise.all([manual, auto])
    })

    expect(mockRepo.updateSession).toHaveBeenCalledTimes(1)
    expect(chatSessionStore.getState().sessions[0].title).toBe("Mine")
  })

  it("still lets the automatic title name an unnamed chat", async () => {
    seed()
    mockRepo.updateSession.mockResolvedValue(1)
    const { result } = renderHook(() => useChatSessions(false))

    await act(async () => {
      await result.current.renameSessionTitle(SESSION_ID, "first line")
    })

    expect(mockRepo.updateSession).toHaveBeenCalledWith(SESSION_ID, {
      title: "first line"
    })
  })

  it("keeps a manual title even when it is the literal default name", async () => {
    seed()
    mockRepo.updateSession.mockResolvedValue(1)
    const { result } = renderHook(() => useChatSessions(false))

    await act(async () => {
      await result.current.setSessionTitle(SESSION_ID, "New Chat")
    })
    mockRepo.updateSession.mockClear()
    await act(async () => {
      await result.current.renameSessionTitle(SESSION_ID, "first line")
    })

    expect(mockRepo.updateSession).not.toHaveBeenCalled()
  })
})

describe("per-chat connector selection", () => {
  it("persists a sorted, de-duplicated exclusion list and clears it when empty", async () => {
    chatSessionStore.setState({
      sessions: [
        { id: SESSION_ID, title: "t", createdAt: 1, updatedAt: 1, messages: [] }
      ] as never,
      currentSessionId: SESSION_ID,
      hasSession: true
    })
    mockRepo.updateSession.mockResolvedValue(1)
    const { result } = renderHook(() => useChatSessions(false))

    await act(async () => {
      await result.current.setSessionDisabledConnectors(SESSION_ID, [
        "c_b",
        "c_a",
        "c_b"
      ])
    })
    expect(mockRepo.updateSession).toHaveBeenLastCalledWith(SESSION_ID, {
      disabledConnectorIds: ["c_a", "c_b"]
    })
    expect(
      chatSessionStore.getState().sessions[0].disabledConnectorIds
    ).toEqual(["c_a", "c_b"])

    await act(async () => {
      await result.current.setSessionDisabledConnectors(SESSION_ID, [])
    })
    expect(
      chatSessionStore.getState().sessions[0].disabledConnectorIds
    ).toBeUndefined()
  })
})

describe("per-chat context switches", () => {
  const seed = (contextOverrides?: Record<string, boolean>) =>
    chatSessionStore.setState({
      sessions: [
        {
          id: SESSION_ID,
          title: "t",
          createdAt: 1,
          updatedAt: 1,
          messages: [],
          ...(contextOverrides ? { contextOverrides } : {})
        }
      ] as never,
      currentSessionId: SESSION_ID,
      hasSession: true
    })

  it("shows the choice before the save lands, then the stored merge", async () => {
    seed({ web: true })
    let finish: (value: Record<string, boolean>) => void = () => undefined
    mockRepo.setContextSwitch.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve
      }) as never
    )
    const saving = chatSessionStore
      .getState()
      .setSessionContextSwitch(SESSION_ID, "knowledge", false)
    expect(chatSessionStore.getState().sessions[0].contextOverrides).toEqual({
      web: true,
      knowledge: false
    })
    finish({ web: false, knowledge: false })
    await saving
    expect(chatSessionStore.getState().sessions[0].contextOverrides).toEqual({
      web: false,
      knowledge: false
    })
  })

  it("puts the earlier value back when the save fails", async () => {
    seed({ tabs: true })
    mockRepo.setContextSwitch.mockRejectedValue(new Error("write failed"))
    await expect(
      chatSessionStore
        .getState()
        .setSessionContextSwitch(SESSION_ID, "tabs", false)
    ).rejects.toThrow()
    expect(chatSessionStore.getState().sessions[0].contextOverrides).toEqual({
      tabs: true
    })
  })
})
