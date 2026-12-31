import { afterEach, describe, expect, it, vi } from "vitest"
import { AnthropicProvider } from "../anthropic"
import { OllamaProvider } from "../ollama"
import { OpenAICompatibleProvider } from "../openai-compatible"
import { ProviderId, ProviderType } from "../types"
import { streamResponse } from "./provider-contract-fixtures"

const request = {
  model: "test",
  messages: [{ role: "user" as const, content: "Read" }]
}
const remote = {
  id: "custom:selected",
  type: ProviderType.OPENAI,
  enabled: true,
  name: "Selected",
  baseUrl: "https://provider.test/v1"
}
afterEach(() => vi.restoreAllMocks())

/** Each API names the length limit in its own way; the turn has one flag. */
describe("an answer that hit the length limit", () => {
  const ollama = {
    ...remote,
    id: ProviderId.OLLAMA,
    type: ProviderType.OLLAMA,
    baseUrl: "http://localhost:11434"
  }
  const cases = [
    {
      api: "Ollama",
      provider: () => new OllamaProvider(ollama),
      lines: (cut: boolean) => [
        '{"message":{"content":"The first"}}\n',
        `{"done":true,"done_reason":"${cut ? "length" : "stop"}","eval_count":2}\n`
      ]
    },
    {
      api: "OpenAI",
      provider: () => new OpenAICompatibleProvider(remote),
      lines: (cut: boolean) => [
        'data: {"choices":[{"delta":{"content":"The first"}}]}\n\n',
        `data: {"choices":[{"delta":{},"finish_reason":"${cut ? "length" : "stop"}"}]}\n\n`,
        "data: [DONE]\n\n"
      ]
    },
    {
      api: "Anthropic",
      provider: () =>
        new AnthropicProvider({ ...remote, type: ProviderType.ANTHROPIC }),
      lines: (cut: boolean) => [
        'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"The first"}}\n\n',
        `data: {"type":"message_delta","delta":{"stop_reason":"${cut ? "max_tokens" : "end_turn"}"}}\n\n`,
        'data: {"type":"message_stop"}\n\n'
      ]
    }
  ]

  it.each(cases)("is marked, and a finished one is not: $api", async (row) => {
    for (const cut of [true, false]) {
      vi.spyOn(globalThis, "fetch").mockResolvedValue(
        streamResponse(row.lines(cut))
      )
      const onChunk = vi.fn()
      await row.provider().streamChat(request, onChunk)
      const last = onChunk.mock.calls.at(-1)?.[0]
      expect(last.done).toBe(true)
      expect(last.metrics?.truncated).toBe(cut ? true : undefined)
    }
  })
})

describe("provider failure wire contracts", () => {
  it.each([
    { delta: { refusal: "private refusal text" } },
    { message: { refusal: "private refusal text" } },
    { delta: {}, finish_reason: "content_filter" }
  ])(
    "retains OpenAI refusal separately from missing tool output",
    async (choice) => {
      vi.spyOn(globalThis, "fetch").mockResolvedValue(
        streamResponse([`data: ${JSON.stringify({ choices: [choice] })}\n\n`])
      )
      await expect(
        new OpenAICompatibleProvider(remote).streamChat(request, vi.fn())
      ).rejects.toMatchObject({
        code: "OLC-MODEL-REFUSED",
        retryable: false,
        userMessage: expect.not.stringContaining("private refusal")
      })
    }
  )

  it("retains Anthropic's refusal stop reason", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      streamResponse([
        'data: {"type":"message_delta","delta":{"stop_reason":"refusal"}}\n\n'
      ])
    )
    await expect(
      new AnthropicProvider({
        ...remote,
        type: ProviderType.ANTHROPIC
      }).streamChat(request, vi.fn())
    ).rejects.toMatchObject({ code: "OLC-MODEL-REFUSED", retryable: false })
  })

  it.each([
    ["authentication_error", 401, false, "OLC-AUTH-FAILED"],
    ["permission_error", 403, false, "OLC-AUTH-FAILED"],
    ["rate_limit_error", 429, true, "OLC-RATE-LIMITED"],
    ["api_error", 500, true, "OLC-PROVIDER-HTTP"],
    ["overloaded_error", 529, true, "OLC-PROVIDER-OVERLOADED"]
  ])(
    "maps Anthropic %s to a typed failure",
    async (type, status, retryable, code) => {
      vi.spyOn(globalThis, "fetch").mockResolvedValue(
        streamResponse([
          `data: ${JSON.stringify({ type: "error", error: { type, message: "private detail" } })}\n\n`
        ])
      )
      await expect(
        new AnthropicProvider({
          ...remote,
          type: ProviderType.ANTHROPIC
        }).streamChat(request, vi.fn())
      ).rejects.toMatchObject({
        status,
        retryable,
        code,
        userMessage: expect.not.stringContaining("private detail")
      })
    }
  )

  it.each([429, 503])(
    "retains Ollama HTTP %s retry guidance",
    async (status) => {
      vi.spyOn(globalThis, "fetch").mockResolvedValue(
        new Response("private detail", {
          status,
          headers: { "Retry-After": "2" }
        })
      )
      await expect(
        new OllamaProvider({
          ...remote,
          id: ProviderId.OLLAMA,
          type: ProviderType.OLLAMA,
          baseUrl: "http://localhost:11434"
        }).streamChat(request, vi.fn())
      ).rejects.toMatchObject({ status, retryable: true, retryAfterMs: 2_000 })
    }
  )
})
