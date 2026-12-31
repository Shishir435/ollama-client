import { afterEach, describe, expect, it, vi } from "vitest"
import type { ToolDefinition } from "@/lib/tools/types"
import type { ChatStreamMessage } from "@/types"
import { AnthropicProvider } from "../anthropic"
import {
  type ChatRequest,
  type ProviderConfig,
  ProviderServiceProfile,
  ProviderType
} from "../types"

const encoder = new TextEncoder()
const config: ProviderConfig = {
  id: "custom:anthropic:test",
  type: ProviderType.ANTHROPIC,
  enabled: true,
  name: "Claude",
  baseUrl: "https://api.anthropic.com/v1",
  apiKey: "sk-ant-test"
}

const streamResponse = (chunks: string[]) => {
  let index = 0
  return {
    ok: true,
    status: 200,
    body: {
      getReader: () => ({
        read: vi.fn(async () =>
          index < chunks.length
            ? { done: false, value: encoder.encode(chunks[index++]) }
            : { done: true, value: undefined }
        ),
        releaseLock: vi.fn()
      })
    },
    text: async () => ""
  } as unknown as Response
}

const weatherTool: ToolDefinition = {
  name: "weather",
  description: "Get weather",
  parameters: {
    type: "object",
    properties: { city: { type: "string" } }
  }
}

afterEach(() => vi.restoreAllMocks())

describe("AnthropicProvider", () => {
  it("reports the exact default and thinking-expanded wire output allowance", () => {
    const provider = new AnthropicProvider(config)
    const request = {
      model: "claude-sonnet",
      messages: [{ role: "user" as const, content: "question" }],
      num_predict: -1
    }
    expect(provider.getOutputTokenLimit(request)).toBe(4096)
    expect(provider.getOutputTokenLimit({ ...request, num_predict: 512 })).toBe(
      512
    )
    expect(
      provider.getOutputTokenLimit({
        ...request,
        num_predict: 512,
        think: true
      })
    ).toBe(2048)
    expect(provider.getOutputTokenLimit({ ...request, max_tokens: 6000 })).toBe(
      6000
    )
  })
  it("discovers models with native Anthropic headers", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          data: [{ id: "claude-sonnet", created_at: "2026-01-01T00:00:00Z" }]
        }),
        { status: 200 }
      )
    )

    const models = await new AnthropicProvider(config).getModels()

    expect(models.map((model) => model.name)).toEqual(["claude-sonnet"])
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.anthropic.com/v1/models",
      expect.objectContaining({
        headers: expect.objectContaining({
          "x-api-key": "sk-ant-test",
          "anthropic-version": "2023-06-01",
          "anthropic-dangerous-direct-browser-access": "true"
        })
      })
    )
  })

  it("preserves exact effort levels reported by the Anthropic model catalog", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          data: [
            {
              id: "claude-sonnet-4-6",
              capabilities: {
                effort: {
                  supported: true,
                  low: { supported: true },
                  medium: { supported: true },
                  high: { supported: true },
                  max: { supported: true },
                  xhigh: { supported: false }
                }
              }
            }
          ]
        }),
        { status: 200 }
      )
    )

    const [model] = await new AnthropicProvider(config).getModels()

    expect(model.capabilityHints?.reasoning).toMatchObject({
      supportedEfforts: ["low", "medium", "high", "max"],
      canDisable: true,
      source: "model-metadata"
    })
  })

  it("keeps generic Anthropic-compatible requests keyless", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        new Response(JSON.stringify({ data: [] }), { status: 200 })
      )
    const genericConfig: ProviderConfig = {
      ...config,
      id: "custom:anthropic:local",
      baseUrl: "http://localhost:8080/v1",
      apiKey: undefined,
      serviceProfile: ProviderServiceProfile.GENERIC
    }

    await new AnthropicProvider(genericConfig).getModels()

    const headers = fetchMock.mock.calls[0]![1]?.headers as Record<
      string,
      string
    >
    expect(headers["x-api-key"]).toBeUndefined()
    expect(headers["anthropic-dangerous-direct-browser-access"]).toBeUndefined()
    expect(headers["anthropic-version"]).toBe("2023-06-01")
  })

  it("rejects malformed model catalogs with a safe response error", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ data: [{ id: 42 }] }), { status: 200 })
    )

    await expect(
      new AnthropicProvider(config).getModels()
    ).rejects.toMatchObject({
      message: "Provider returned an invalid model catalog",
      kind: "provider",
      phase: "response",
      userMessage: "Anthropic returned an invalid model list."
    })
  })

  it("ignores malformed stream events without crashing the stream", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      streamResponse([
        "data: null\n\n",
        'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ok"}}\n\n'
      ])
    )
    const chunks: ChatStreamMessage[] = []

    await new AnthropicProvider(config).streamChat(
      {
        model: "claude-sonnet",
        messages: [{ role: "user", content: "hi" }]
      },
      (chunk) => chunks.push(chunk)
    )

    expect(chunks).toContainEqual(expect.objectContaining({ delta: "ok" }))
  })

  it("caches only the leading system prompt, not trailing per-turn context", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(streamResponse([]))

    await new AnthropicProvider(config).streamChat(
      {
        model: "claude-sonnet",
        messages: [
          { role: "system", content: "Be concise." },
          { role: "user", content: "Hi" },
          { role: "assistant", content: "Hello" },
          { role: "system", content: "<runtime_context>tab</runtime_context>" }
        ]
      },
      () => {}
    )

    const body = JSON.parse(
      (fetchMock.mock.calls[0]![1] as RequestInit).body as string
    )
    expect(body.system).toEqual([
      {
        type: "text",
        text: "Be concise.",
        cache_control: { type: "ephemeral" }
      },
      { type: "text", text: "<runtime_context>tab</runtime_context>" }
    ])
  })

  it("maps system, tools, and tool results to native content blocks", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(streamResponse([]))

    await new AnthropicProvider(config).streamChat(
      {
        model: "claude-sonnet",
        messages: [
          { role: "system", content: "Be concise." },
          { role: "user", content: "Weather?" },
          {
            role: "assistant",
            content: "",
            toolCalls: [
              {
                id: "tool-1",
                name: "weather",
                arguments: { city: "Paris" }
              }
            ]
          },
          {
            role: "tool",
            content: "18 C",
            toolName: "weather",
            toolCallId: "tool-1"
          },
          {
            role: "assistant",
            content: "",
            toolCalls: [
              { id: "tool-2", name: "weather", arguments: { city: "Lyon" } }
            ]
          },
          {
            role: "tool",
            content: "The user declined this action, so it was not performed.",
            toolName: "weather",
            toolCallId: "tool-2",
            toolIsError: true
          }
        ],
        tools: [weatherTool],
        temperature: 1.8
      },
      () => {}
    )

    const body = JSON.parse(
      (fetchMock.mock.calls[0]![1] as RequestInit).body as string
    )
    expect(body.system).toEqual([
      {
        type: "text",
        text: "Be concise.",
        cache_control: { type: "ephemeral" }
      }
    ])
    expect(body.temperature).toBe(1)
    expect(body.tools).toEqual([
      {
        name: "weather",
        description: "Get weather",
        input_schema: weatherTool.parameters
      }
    ])
    expect(body.messages[1].content).toEqual([
      {
        type: "tool_use",
        id: "tool-1",
        name: "weather",
        input: { city: "Paris" }
      }
    ])
    expect(body.messages[2].content).toEqual([
      {
        type: "tool_result",
        tool_use_id: "tool-1",
        content: "18 C",
        is_error: false
      }
    ])
    // Denied/failed results must carry the native error flag so the model
    // doesn't read the failure text as a successful tool run.
    expect(body.messages[4].content).toEqual([
      {
        type: "tool_result",
        tool_use_id: "tool-2",
        content: "The user declined this action, so it was not performed.",
        is_error: true
      }
    ])
  })

  it("parses text and streamed tool input", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      streamResponse([
        'data: {"type":"message_start","message":{"usage":{"input_tokens":10,"output_tokens":1}}}\n',
        'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Checking"}}\n',
        'data: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"tool-1","name":"weather"}}\n',
        'data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"city\\":\\"Paris\\"}"}}\n',
        'data: {"type":"message_delta","usage":{"output_tokens":8}}\n',
        'data: {"type":"message_stop"}\n'
      ])
    )
    const chunks: ChatStreamMessage[] = []

    await new AnthropicProvider(config).streamChat(
      {
        model: "claude-sonnet",
        messages: [{ role: "user", content: "Weather?" }],
        tools: [weatherTool]
      },
      (chunk) => chunks.push(chunk)
    )

    expect(chunks.some((chunk) => chunk.delta === "Checking")).toBe(true)
    expect(chunks.find((chunk) => chunk.toolCalls)?.toolCalls).toEqual([
      {
        id: "tool-1",
        name: "weather",
        arguments: { city: "Paris" }
      }
    ])
    expect(chunks.at(-1)).toMatchObject({
      done: true,
      metrics: { prompt_eval_count: 10, eval_count: 8 }
    })
  })

  it("enables extended thinking for tool-free requests and drops sampling overrides", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(streamResponse([]))

    await new AnthropicProvider(config).streamChat(
      {
        model: "claude-sonnet",
        messages: [{ role: "user", content: "Think hard." }],
        think: true,
        temperature: 0.4,
        top_p: 0.9,
        num_predict: 1000
      },
      () => {}
    )

    const body = JSON.parse(
      (fetchMock.mock.calls[0]![1] as RequestInit).body as string
    )
    expect(body.thinking).toEqual({ type: "enabled", budget_tokens: 1024 })
    // max_tokens must exceed the thinking budget even when num_predict is small
    expect(body.max_tokens).toBeGreaterThan(body.thinking.budget_tokens)
    expect(body.temperature).toBeUndefined()
    expect(body.top_p).toBeUndefined()
  })

  it("maps an effort level to adaptive thinking on supported Claude models", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(streamResponse([]))

    await new AnthropicProvider(config).streamChat(
      {
        model: "claude-sonnet-4-6",
        messages: [{ role: "user", content: "Think carefully." }],
        reasoningEffort: "medium",
        temperature: 0.4,
        top_p: 0.9
      },
      () => {}
    )

    const body = JSON.parse(
      (fetchMock.mock.calls[0]![1] as RequestInit).body as string
    )
    expect(body.thinking).toEqual({ type: "adaptive" })
    expect(body.output_config).toEqual({ effort: "medium" })
    expect(body.temperature).toBeUndefined()
    expect(body.top_p).toBeUndefined()
  })

  it("enables thinking with auto tool choice", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(streamResponse([]))

    await new AnthropicProvider(config).streamChat(
      {
        model: "claude-sonnet",
        messages: [{ role: "user", content: "Weather?" }],
        tools: [weatherTool],
        think: true,
        temperature: 0.4
      },
      () => {}
    )

    const body = JSON.parse(
      (fetchMock.mock.calls[0]![1] as RequestInit).body as string
    )
    expect(body.thinking).toEqual({ type: "enabled", budget_tokens: 2048 })
    expect(body.temperature).toBeUndefined()
  })

  it("keeps thinking off during tool-loop synthesis (tool_choice none but tool history present)", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(streamResponse([]))

    await new AnthropicProvider(config).streamChat(
      {
        model: "claude-sonnet",
        messages: [
          { role: "user", content: "Weather?" },
          {
            role: "assistant",
            content: "",
            toolCalls: [
              { id: "tool-1", name: "weather", arguments: { city: "Paris" } }
            ]
          },
          {
            role: "tool",
            content: "18 C",
            toolName: "weather",
            toolCallId: "tool-1"
          }
        ],
        // Final synthesis turn: tools suppressed, but the signed thinking blocks
        // for the earlier tool_use turn were never persisted.
        tool_choice: "none",
        think: true
      },
      () => {}
    )

    const body = JSON.parse(
      (fetchMock.mock.calls[0]![1] as RequestInit).body as string
    )
    expect(body.thinking).toBeUndefined()
  })

  describe("what current Claude models accept", () => {
    const bodyFor = async (request: Partial<ChatRequest>) => {
      const fetchMock = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValue(streamResponse([]))
      await new AnthropicProvider(config).streamChat(
        {
          model: "claude-opus-5-6",
          messages: [{ role: "user", content: "Hello" }],
          temperature: 0.7,
          top_p: 0.9,
          num_predict: -1,
          num_ctx: 65_536,
          ...request
        },
        () => {}
      )
      return JSON.parse(
        (fetchMock.mock.calls[0]![1] as RequestInit).body as string
      )
    }

    it.each([
      "claude-opus-5-6",
      "claude-sonnet-5",
      "claude-haiku-5-5",
      "claude-fable-5-2",
      "claude-opus-4-8",
      "claude-opus-4-7",
      "claude-opus-7"
    ])("sends no sampling settings to %s", async (model) => {
      const body = await bodyFor({ model })
      expect(body).not.toHaveProperty("temperature")
      expect(body).not.toHaveProperty("top_p")
      expect(body.max_tokens).toBe(16_000)
    })

    it.each([
      "claude-opus-4-6",
      "claude-sonnet-4-6",
      "claude-haiku-4-5",
      "claude-sonnet-4-5-20250929",
      "claude-opus-4-20250514",
      "claude-3-7-sonnet-latest"
    ])("sends %s a temperature and never both settings", async (model) => {
      const body = await bodyFor({ model })
      expect(body.temperature).toBe(0.7)
      expect(body).not.toHaveProperty("top_p")
    })

    it.each(["claude-opus-5-6", "claude-sonnet-5-5", "claude-fable-5-2"])(
      "asks %s for low effort when thinking is off",
      async (model) => {
        const body = await bodyFor({ model, reasoningEffort: "none" })
        expect(body.thinking).toEqual({ type: "adaptive" })
        expect(body.output_config).toEqual({ effort: "low" })
      }
    )

    it.each(["claude-opus-5", "claude-haiku-5-5", "claude-opus-4-8"])(
      "switches thinking off on %s",
      async (model) => {
        const body = await bodyFor({ model, reasoningEffort: "none" })
        expect(body.thinking).toEqual({ type: "disabled" })
        expect(body).not.toHaveProperty("output_config")
      }
    )

    it("sends no fixed thinking budget to a model that sets its own", async () => {
      const body = await bodyFor({ think: true })
      expect(body.thinking).toEqual({ type: "adaptive" })
    })

    it("keeps the tools a history calls when no more calls are wanted", async () => {
      const body = await bodyFor({ tools: [weatherTool], tool_choice: "none" })
      expect(body.tools).toHaveLength(1)
      expect(body.tool_choice).toEqual({ type: "none" })
    })

    it("leaves a small window room for the question", async () => {
      expect((await bodyFor({ num_ctx: 8192 })).max_tokens).toBe(4096)
    })
  })

  it("captures and exactly replays signed and redacted thinking around tool use", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        streamResponse([
          'data: {"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":"","signature":""}}\n',
          'data: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"plan"}}\n',
          'data: {"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"opaque-signature"}}\n',
          'data: {"type":"content_block_start","index":1,"content_block":{"type":"redacted_thinking","data":"opaque-redacted"}}\n',
          'data: {"type":"content_block_start","index":2,"content_block":{"type":"tool_use","id":"tool-1","name":"weather"}}\n',
          'data: {"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"{\\"city\\":\\"Paris\\"}"}}\n',
          'data: {"type":"message_stop"}\n'
        ])
      )
      .mockResolvedValueOnce(streamResponse([]))
    const chunks: ChatStreamMessage[] = []
    const provider = new AnthropicProvider(config)

    await provider.streamChat(
      {
        model: "claude-sonnet",
        messages: [{ role: "user", content: "Weather?" }],
        tools: [weatherTool],
        think: true
      },
      (chunk) => chunks.push(chunk)
    )

    const toolChunk = chunks.find((chunk) => chunk.toolCalls)
    expect(toolChunk?.replayArtifact?.blocks).toEqual([
      {
        type: "thinking",
        thinking: "plan",
        signature: "opaque-signature"
      },
      { type: "redacted_thinking", data: "opaque-redacted" },
      {
        type: "tool_use",
        id: "tool-1",
        name: "weather",
        input: { city: "Paris" }
      }
    ])

    await provider.streamChat(
      {
        model: "claude-sonnet",
        messages: [
          { role: "user", content: "Weather?" },
          {
            role: "assistant",
            content: "",
            toolCalls: toolChunk?.toolCalls,
            replayArtifact: toolChunk?.replayArtifact
          },
          {
            role: "tool",
            content: "18 C",
            toolName: "weather",
            toolCallId: "tool-1"
          }
        ],
        tools: [weatherTool],
        think: true
      },
      () => {}
    )

    const secondBody = JSON.parse(
      (fetchMock.mock.calls[1]![1] as RequestInit).body as string
    )
    expect(secondBody.messages[1].content).toEqual(
      toolChunk?.replayArtifact?.blocks
    )
    expect(secondBody.thinking).toEqual({
      type: "enabled",
      budget_tokens: 2048
    })
  })

  it("preserves an omitted thinking block when only its signature is streamed", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      streamResponse([
        'data: {"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":"","signature":""}}\n',
        'data: {"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"encrypted-full-thinking"}}\n',
        'data: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"tool-1","name":"weather"}}\n',
        'data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{}"}}\n',
        'data: {"type":"message_stop"}\n'
      ])
    )
    const chunks: ChatStreamMessage[] = []

    await new AnthropicProvider(config).streamChat(
      {
        model: "claude-sonnet",
        messages: [{ role: "user", content: "Weather?" }],
        tools: [weatherTool],
        think: true
      },
      (chunk) => chunks.push(chunk)
    )

    expect(
      chunks.find((chunk) => chunk.toolCalls)?.replayArtifact?.blocks[0]
    ).toEqual({
      type: "thinking",
      thinking: "",
      signature: "encrypted-full-thinking"
    })
    expect(chunks.some((chunk) => chunk.thinkingDelta)).toBe(false)
  })

  it("collapses the unlimited num_predict sentinel to a positive max_tokens", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(streamResponse([]))

    await new AnthropicProvider(config).streamChat(
      {
        model: "claude-sonnet",
        messages: [{ role: "user", content: "Think hard." }],
        think: true,
        num_predict: -1
      },
      () => {}
    )

    const body = JSON.parse(
      (fetchMock.mock.calls[0]![1] as RequestInit).body as string
    )
    // -1 must never reach the API; thinking budget derives from the default cap.
    expect(body.max_tokens).toBeGreaterThan(body.thinking.budget_tokens)
    expect(body.thinking.budget_tokens).toBe(2048)
  })
})
