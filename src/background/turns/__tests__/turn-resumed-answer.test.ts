import { beforeEach, describe, expect, it, vi } from "vitest"
import type { TurnGenerationInput } from "@/application/turns/turn-service"
import { CHAT_STREAM_EVENT_TYPES } from "@/protocol/streams"
import type { ChatStreamSink } from "@/types"

const repo = vi.hoisted(() => ({
  appendMessage: vi.fn(),
  getMessage: vi.fn(),
  getSession: vi.fn(),
  updateMessage: vi.fn(async () => 1),
  updateMessageWithImages: vi.fn(async () => 1)
}))
vi.mock("@/lib/repositories/chat-history", () => repo)
vi.mock("@/background/lib/answer-badge", () => ({ showAnswerBadge: vi.fn() }))
vi.mock("@/application/embeddings/message-indexer", () => ({
  resumeMessageIndexing: vi.fn(async () => undefined)
}))
const chat = vi.hoisted(() => ({ events: [] as unknown[] }))
vi.mock("@/background/handlers/handle-chat-with-model", () => ({
  handleChatWithModel: async (_message: unknown, sink: ChatStreamSink) => {
    for (const event of chat.events)
      sink.postMessage(event as Parameters<ChatStreamSink["postMessage"]>[0])
  }
}))

import { makeGenerationOwner } from "../turn-generation"

const chunk = (seq: number, rest: object) => ({
  version: 1,
  type: CHAT_STREAM_EVENT_TYPES.CHUNK,
  seq,
  ...rest
})

const resume = () =>
  makeGenerationOwner().start({
    submission: {
      id: "turn-1",
      sessionId: "s-1",
      model: "m",
      createdAt: 1,
      request: {
        userMessage: { role: "user", content: "q" },
        context: { messages: [] }
      }
    },
    context: {
      result: {
        contentWithRAG: "q",
        promptContextStats: { usedContextChunks: [] }
      }
    },
    userMessageId: 6,
    assistantMessageId: 7
  } as unknown as TurnGenerationInput)

const contents = () =>
  repo.updateMessage.mock.calls.map(
    (call) => (call as unknown as [number, { content: string }])[1].content
  )

describe("an answer taken up again after its worker died", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    repo.getMessage.mockResolvedValue({
      content: "Half an answer",
      done: false
    })
  })

  it("is never blanked, and keeps its text when the retry fails at once", async () => {
    chat.events = [
      chunk(0, { error: { status: 500, kind: "provider", message: "stopped" } })
    ]
    await expect(resume()).rejects.toMatchObject({
      partial: { content: "Half an answer" }
    })
    expect(new Set(contents())).toEqual(new Set(["Half an answer"]))
  })

  it("keeps its text when stopped before the new answer starts", async () => {
    chat.events = [chunk(0, { done: true, aborted: true })]
    await expect(resume()).resolves.toMatchObject({ outcome: "cancelled" })
    expect(new Set(contents())).toEqual(new Set(["Half an answer"]))
  })

  it("gives way to the new answer", async () => {
    chat.events = [
      chunk(0, { delta: "A whole answer" }),
      chunk(1, { done: true })
    ]
    await resume()
    expect(contents()[0]).toBe("Half an answer")
    expect(contents().at(-1)).toBe("A whole answer")
  })
})
