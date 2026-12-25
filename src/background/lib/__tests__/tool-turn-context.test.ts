import { describe, expect, it } from "vitest"
import type { ChatMessage, ChatWithModelMessage } from "@/types"
import { buildToolContext, pagesJustRead } from "../tool-turn-context"

const turn = (
  messages: ChatMessage[],
  payload: Partial<ChatWithModelMessage["payload"]> = {}
): ChatWithModelMessage => ({
  type: "chat",
  payload: { model: "qwen3", providerId: "ollama", messages, ...payload }
})

const ask: ChatMessage = { role: "user", content: "Find the pricing page" }

describe("buildToolContext", () => {
  it("carries the durable turn's own fields to the tools", () => {
    const signal = new AbortController().signal
    const ctx = buildToolContext(
      turn([ask], {
        sessionId: "chat-1",
        browserTabId: 7,
        pages: [{ id: "7", title: "Pricing", content: "Ten euros" }]
      }),
      signal
    )

    expect(ctx).toMatchObject({
      signal,
      sessionId: "chat-1",
      model: "qwen3",
      providerId: "ollama",
      browserTabId: 7,
      pages: [{ id: "7", title: "Pricing", content: "Ten euros" }]
    })
  })
})

describe("pagesJustRead", () => {
  const sentAt = 1_000_000_000
  const page = (id: string, capturedAt?: number) => ({
    id,
    title: id,
    content: id,
    capturedAt
  })

  it("leaves out a page read long before the message, or at an unknown time", () => {
    const tabDocuments = [
      page("fresh", sentAt - 60_000),
      page("old", sentAt - 60 * 60_000),
      page("unknown")
    ]
    expect(
      pagesJustRead({ hasTabContext: true, tabDocuments }, sentAt).map(
        ({ id }) => id
      )
    ).toEqual(["fresh"])
    expect(
      pagesJustRead({ hasTabContext: false, tabDocuments }, sentAt)
    ).toEqual([])
  })
})
