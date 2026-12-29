import { afterEach, describe, expect, it, vi } from "vitest"
import type { ChatStreamMessage } from "@/types"
import { AnthropicProvider } from "../anthropic"
import { OllamaProvider } from "../ollama"
import { OpenAICompatibleProvider } from "../openai-compatible"
import { type LLMProvider, ProviderId, ProviderType } from "../types"

const config = (id: string, type: ProviderType) => ({
  id,
  type,
  name: id,
  enabled: true,
  baseUrl: "http://localhost:1234"
})

const answers: [string, LLMProvider, string][] = [
  [
    "Ollama",
    new OllamaProvider(config(ProviderId.OLLAMA, ProviderType.OLLAMA)),
    `${JSON.stringify({
      message: {
        role: "assistant",
        content: "",
        tool_calls: [{ function: { name: "note", arguments: {} } }]
      },
      done: true
    })}\n`
  ],
  [
    "OpenAI-compatible",
    new OpenAICompatibleProvider(config("custom", ProviderType.OPENAI)),
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"note","arguments":"{}"}}]}}]}\n' +
      'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n' +
      "data: [DONE]\n"
  ],
  [
    "Anthropic",
    new AnthropicProvider(config("anthropic", ProviderType.ANTHROPIC)),
    'data: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","name":"note"}}\n' +
      'data: {"type":"message_stop"}\n'
  ]
]

describe("tool calls the server sends without an id", () => {
  afterEach(() => vi.restoreAllMocks())

  it.each(answers)(
    "%s gives the same call a new id in every reply",
    async (_name, provider, body) => {
      vi.spyOn(globalThis, "fetch").mockImplementation(
        async () => new Response(body)
      )
      const callId = async () => {
        const chunks: ChatStreamMessage[] = []
        await provider.streamChat(
          {
            model: "m",
            messages: [{ role: "user", content: "Hi" }],
            tools: [
              {
                name: "note",
                description: "Take a note",
                parameters: { type: "object", properties: {} }
              }
            ]
          },
          (chunk) => chunks.push(chunk)
        )
        return chunks.find((chunk) => chunk.toolCalls)?.toolCalls?.[0]?.id
      }
      const first = await callId()
      const second = await callId()
      expect(first).toMatch(/^call_[0-9a-f]{24}$/)
      expect(second).toMatch(/^call_[0-9a-f]{24}$/)
      expect(second).not.toBe(first)
    }
  )
})
