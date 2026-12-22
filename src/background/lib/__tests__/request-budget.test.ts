import { describe, expect, it } from "vitest"
import type { ChatMessage } from "@/types"
import { packChatRequest, packProviderRequest } from "../request-budget"

describe("complete provider request budget", () => {
  it("keeps system policy and a tool-call/result pair intact", () => {
    const messages = [
      { role: "system" as const, content: "policy" },
      { role: "user" as const, content: "question" },
      {
        role: "assistant" as const,
        content: "",
        toolCalls: [
          { id: "call", name: "file_search", arguments: { query: "question" } }
        ]
      },
      { role: "tool" as const, content: "evidence", toolCallId: "call" }
    ]
    const packed = packChatRequest({ model: "test", messages }, 4096)
    expect(packed.messages).toEqual(messages)
    expect(packed.num_predict).toBeUndefined()
  })
  it.each([-1, 0, 2048])(
    "preserves the requested output setting %i",
    (num_predict) => {
      const request = {
        model: "test",
        messages: [{ role: "user" as const, content: "hello" }],
        num_predict
      }
      expect(packChatRequest(request, 8192).num_predict).toBe(num_predict)
    }
  )
  it("counts the adapter's actual default output without changing unlimited output", () => {
    const request = {
      model: "anthropic",
      num_predict: -1,
      messages: [{ role: "user" as const, content: "history ".repeat(1400) }]
    }
    expect(packChatRequest(request, 8192).num_predict).toBe(-1)
    expect(() => packChatRequest(request, 8192, 4096)).toThrow(/context window/)
    expect(
      packChatRequest({ ...request, num_predict: 512 }, 8192, 512).num_predict
    ).toBe(512)
    expect(() =>
      packChatRequest({ ...request, max_tokens: 6000 }, 8192, 6000)
    ).toThrow(/context window/)
  })
  it("uses the provider's resolved allowance for tool-loop synthesis too", () => {
    const provider = { id: "anthropic", getOutputTokenLimit: () => 4096 }
    const request = {
      model: "test",
      num_predict: -1,
      tool_choice: "none" as const,
      messages: [{ role: "user" as const, content: "history ".repeat(1400) }]
    }
    expect(() => packProviderRequest(provider, request, 8192)).toThrow(
      /context window/
    )
  })
  it("refuses oversized history rather than silently dropping messages", () => {
    expect(() =>
      packChatRequest(
        {
          model: "test",
          messages: [
            { role: "system", content: "policy" },
            { role: "user", content: "history".repeat(5000) }
          ]
        },
        2048
      )
    ).toThrow(/This request was not sent/)
  })
  describe("saved reasoning (#562)", () => {
    const blocks = [{ type: "thinking", thinking: "step ".repeat(4000) }]
    const answer = {
      role: "assistant" as const,
      content: "Short answer.",
      thinking: "step ".repeat(4000)
    }
    const request = (message: ChatMessage) => ({
      model: "m",
      messages: [message, { role: "user" as const, content: "next" }]
    })
    const replay = (wire: "anthropic" | "openai", providerId: string) => ({
      ...answer,
      replayArtifact: {
        version: 1 as const,
        wire,
        providerId,
        model: "m",
        blocks
      }
    })

    it("does not count thinking, which no provider sends back", () => {
      expect(() =>
        packProviderRequest({ id: "ollama" }, request(answer), 4096)
      ).not.toThrow()
    })
    it("ignores continuation blocks saved by another provider or model", () => {
      const message = replay("anthropic", "anthropic")
      expect(() =>
        packProviderRequest({ id: "ollama" }, request(message), 4096)
      ).not.toThrow()
      expect(() =>
        packProviderRequest(
          { id: "anthropic" },
          { ...request(message), model: "other" },
          4096
        )
      ).not.toThrow()
    })
    it.each([
      ["anthropic" as const, "anthropic"],
      ["openai" as const, "openrouter"]
    ])("counts %s blocks the same provider replays", (wire, id) => {
      expect(() =>
        packProviderRequest({ id }, request(replay(wire, id)), 4096)
      ).toThrow(/context window/)
    })
  })
  it("counts image input and the output reserve", () => {
    expect(() =>
      packChatRequest(
        {
          model: "test",
          num_predict: 1024,
          messages: [
            {
              role: "user",
              content: "describe",
              images: [
                {
                  imageId: "1",
                  fileName: "image.png",
                  size: 10,
                  base64: "image",
                  mimeType: "image/png"
                }
              ]
            }
          ]
        },
        2048
      )
    ).toThrow()
  })
})
