import { beforeEach, describe, expect, it, vi } from "vitest"
import { chatSessionStore } from "@/features/sessions/stores/chat-session-store"
import * as repo from "@/lib/repositories/chat-history"
import type { ChatMessage } from "@/types"
import { readShownMessages } from "../shown-messages"

vi.mock("@/lib/repositories/chat-history")

const CHAT = "kept"
const rows = [
  { id: 1, sessionId: CHAT, role: "user", content: "one", timestamp: 1 },
  {
    id: 2,
    sessionId: CHAT,
    role: "assistant",
    content: "two",
    timestamp: 2,
    parentId: 1
  }
] as Awaited<ReturnType<typeof repo.getMessagesByIds>>
const mockRepo = vi.mocked(repo)

/** A chat as it is just after it was opened: listed, with nothing read yet. */
const openUnreadChat = (messages: ChatMessage[] = []) =>
  chatSessionStore.setState({
    currentSessionId: CHAT,
    sessions: [
      { id: CHAT, title: "Kept", createdAt: 1, updatedAt: 1, messages }
    ]
  })

describe("readShownMessages", () => {
  beforeEach(() => {
    vi.resetAllMocks()
    openUnreadChat()
    mockRepo.getSession.mockResolvedValue({
      id: CHAT,
      title: "Kept",
      createdAt: 1,
      updatedAt: 1,
      currentLeafId: 2
    })
    mockRepo.getMessageTreeBySession.mockResolvedValue(
      rows.map(({ id, parentId, timestamp }) => ({
        id,
        parentId,
        timestamp,
        hidden: false
      })) as repo.MessageTreeRow[]
    )
    mockRepo.getMessagesByIds.mockResolvedValue(rows)
    mockRepo.getFileMetadataByMessageIds.mockResolvedValue([])
  })

  it("reads a chat opened a moment ago, so the next message follows its end", async () => {
    const shown = await readShownMessages(CHAT)
    expect(shown.map(({ id }) => id)).toEqual([1, 2])

    mockRepo.appendMessage.mockResolvedValue(3)
    await chatSessionStore
      .getState()
      .addMessage(CHAT, { role: "user", content: "three" })
    expect(mockRepo.appendMessage.mock.calls[0][0]).toMatchObject({
      parentId: 2
    })
  })

  it("reads nothing when the messages are already there", async () => {
    openUnreadChat(rows)
    expect(await readShownMessages(CHAT)).toEqual(rows)
    expect(mockRepo.getMessageTreeBySession).not.toHaveBeenCalled()
  })

  it("takes a new chat as empty", async () => {
    mockRepo.getMessageTreeBySession.mockResolvedValue([])
    expect(await readShownMessages(CHAT)).toEqual([])
  })

  it("reads again when a refresh cancelled the first read", async () => {
    let refresh: Promise<void> | undefined
    mockRepo.getSession.mockImplementationOnce(async () => {
      /** Its own read fails, so only a second try can fill the chat. */
      mockRepo.getSession.mockResolvedValueOnce(undefined)
      refresh = chatSessionStore
        .getState()
        .loadSessionMessages(CHAT, { refresh: true })
      return { id: CHAT, title: "Kept", createdAt: 1, updatedAt: 1 }
    })
    expect((await readShownMessages(CHAT)).map(({ id }) => id)).toEqual([1, 2])
    await refresh
  })

  it("refuses a chat whose messages cannot be read", async () => {
    mockRepo.getSession.mockResolvedValue(undefined)
    await expect(readShownMessages(CHAT)).rejects.toThrow("did not load")
  })
})
