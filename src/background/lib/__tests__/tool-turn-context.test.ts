import { describe, expect, it } from "vitest"
import type { ChatMessage, ChatWithModelMessage } from "@/types"
import { buildToolContext } from "../tool-turn-context"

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
        browserTabId: 7
      }),
      signal
    )

    expect(ctx).toMatchObject({
      signal,
      sessionId: "chat-1",
      model: "qwen3",
      providerId: "ollama",
      browserTabId: 7
    })
  })
})
