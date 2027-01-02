import { afterEach, describe, expect, it, vi } from "vitest"
import { isAppError } from "@/lib/error-utils"
import type { ToolDefinition } from "@/lib/tools/types"
import type { ChatStreamMessage } from "@/types"
import { OllamaProvider } from "../ollama"
import { OpenAICompatibleProvider } from "../openai-compatible"
import {
  type ChatRequest,
  type ProviderConfig,
  ProviderId,
  ProviderServiceProfile,
  ProviderType
} from "../types"

const encoder = new TextEncoder()

/** A fetch Response whose body streams the given string chunks then ends. */
const streamResponse = (chunks: string[]) => {
  let i = 0
  return {
    ok: true,
    status: 200,
    body: {
      getReader: () => ({
        read: vi.fn(async () =>
          i < chunks.length
            ? { done: false, value: encoder.encode(chunks[i++]) }
            : { done: true, value: undefined }
        ),
        cancel: vi.fn(async () => undefined),
        releaseLock: vi.fn()
      })
    },
    text: async () => ""
  } as unknown as Response
}

/** A stream that sends one chunk and then never closes unless cancelled. */
const persistentStreamResponse = (chunk: string) => {
  let sent = false
  let cancelled = false
  return {
    response: {
      ok: true,
      status: 200,
      body: {
        getReader: () => ({
          read: vi.fn(async () => {
            if (!sent) {
              sent = true
              return { done: false, value: encoder.encode(chunk) }
            }
            return await new Promise<never>(() => {})
          }),
          cancel: vi.fn(async () => {
            cancelled = true
          }),
          releaseLock: vi.fn()
        })
      },
      text: async () => ""
    } as unknown as Response,
    wasCancelled: () => cancelled
  }
}

const bodyOf = (fetchMock: ReturnType<typeof vi.spyOn>) =>
  JSON.parse((fetchMock.mock.calls[0]![1] as RequestInit).body as string)

const collect = (chunks: ChatStreamMessage[]) => (c: ChatStreamMessage) =>
  chunks.push(c)

const weatherTool: ToolDefinition = {
  name: "get_weather",
  description: "Get weather",
  displayNameKey: "tool.weather",
  iconKey: "search",
  category: "external",
  risk: "low",
  runtime: { timeoutMs: 5000 },
  parameters: {
    type: "object",
    properties: { city: { type: "string" } },
    required: ["city"]
  }
}

const ollamaConfig: ProviderConfig = {
  id: "ollama",
  type: ProviderType.OLLAMA,
  enabled: true,
  baseUrl: "http://localhost:11434",
  name: "Ollama"
}

const openaiConfig: ProviderConfig = {
  id: "x",
  type: ProviderType.OPENAI,
  enabled: true,
  baseUrl: "http://localhost:8000/v1",
  name: "X"
}

const baseRequest: ChatRequest = {
  model: "m",
  messages: [{ role: "user", content: "weather in Paris?" }],
  tools: [weatherTool]
}

describe("provider tool calling — request mapping", () => {
  afterEach(() => vi.restoreAllMocks())

  it("Ollama maps tools to OpenAI-style function entries", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(streamResponse([]))

    await new OllamaProvider(ollamaConfig).streamChat(baseRequest, () => {})

    expect(bodyOf(fetchMock).tools).toEqual([
      {
        type: "function",
        function: {
          name: "get_weather",
          description: "Get weather",
          parameters: weatherTool.parameters
        }
      }
    ])
    expect(bodyOf(fetchMock).tools[0].function.displayNameKey).toBeUndefined()
  })

  it("omits tools entirely when none are offered (unchanged wire shape)", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(streamResponse([]))

    await new OllamaProvider(ollamaConfig).streamChat(
      { model: "m", messages: [{ role: "user", content: "hi" }] },
      () => {}
    )

    expect(bodyOf(fetchMock).tools).toBeUndefined()
  })

  it("passes Ollama think=false for no-reasoning utility calls", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(streamResponse([]))

    await new OllamaProvider(ollamaConfig).streamChat(
      {
        model: "m",
        messages: [{ role: "user", content: "rewrite query" }],
        think: false,
        num_predict: 64
      },
      () => {}
    )

    expect(bodyOf(fetchMock)).toMatchObject({
      think: false,
      options: { num_predict: 64 }
    })
  })

  it("uses existing Ollama model details to serialize a saved thinking setting", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        Response.json({ capabilities: ["completion", "thinking"] })
      )
      .mockResolvedValueOnce(streamResponse([]))
      .mockResolvedValueOnce(streamResponse([]))
      .mockResolvedValueOnce(streamResponse([]))

    const model = "gemma4:12b"
    await new OllamaProvider(ollamaConfig).getModelDetails(model)
    const provider = new OllamaProvider(ollamaConfig)
    for (const reasoningEffort of ["none", "high", "auto"] as const) {
      await provider.streamChat(
        { model, messages: [], reasoningEffort },
        () => {}
      )
    }

    expect(
      fetchMock.mock.calls.map(([url]) => new URL(String(url)).pathname)
    ).toEqual(["/api/show", "/api/chat", "/api/chat", "/api/chat"])
    const bodies = fetchMock.mock.calls
      .slice(1)
      .map(([, init]) => JSON.parse(String(init?.body)))
    expect(bodies[0].think).toBe(false)
    expect(bodies[1].think).toBe(true)
    expect(bodies[2]).not.toHaveProperty("think")
  })

  it("keeps a saved Off when the model details lookup fails", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(streamResponse([]))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(streamResponse([]))

    const provider = new OllamaProvider(ollamaConfig)
    const model = "lookup-fails:latest"
    await provider.streamChat(
      { model, messages: [], reasoningEffort: "none" },
      () => {}
    )
    await provider.streamChat(
      { model, messages: [], reasoningEffort: "high" },
      () => {}
    )

    const chats = fetchMock.mock.calls
      .filter(([url]) => new URL(String(url)).pathname === "/api/chat")
      .map(([, init]) => JSON.parse(String(init?.body)))
    expect(chats[0].think).toBe(false)
    // A level is never guessed for a model nobody has described.
    expect(chats[1]).not.toHaveProperty("think")
  })

  it("uses the reported gpt-oss family for an effort on a cold cache", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        Response.json({
          capabilities: ["thinking"],
          details: { family: "gptoss" }
        })
      )
      .mockResolvedValueOnce(streamResponse([]))

    await new OllamaProvider(ollamaConfig).streamChat(
      {
        model: "renamed-model:latest",
        messages: [],
        reasoningEffort: "medium"
      },
      () => {}
    )

    expect(
      fetchMock.mock.calls.map(([url]) => new URL(String(url)).pathname)
    ).toEqual(["/api/show", "/api/chat"])
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)).think).toBe(
      "medium"
    )
  })

  it("omits the Auto num_predict sentinel from Ollama requests", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(streamResponse([]))

    await new OllamaProvider(ollamaConfig).streamChat(
      {
        model: "minimax-m3:cloud",
        messages: [{ role: "user", content: "hi" }],
        num_predict: -1
      },
      () => {}
    )

    expect(bodyOf(fetchMock).options?.num_predict).toBeUndefined()
  })

  it("preserves an explicit zero num_predict for existing local behavior", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(streamResponse([]))

    await new OllamaProvider(ollamaConfig).streamChat(
      {
        model: "local-model",
        messages: [{ role: "user", content: "hi" }],
        num_predict: 0
      },
      () => {}
    )

    expect(bodyOf(fetchMock).options?.num_predict).toBe(0)
  })

  it("Ollama maps assistant tool calls and tool results back to the wire", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(streamResponse([]))

    await new OllamaProvider(ollamaConfig).streamChat(
      {
        model: "m",
        messages: [
          { role: "user", content: "weather?" },
          {
            role: "assistant",
            content: "",
            toolCalls: [
              { id: "c1", name: "get_weather", arguments: { city: "Paris" } }
            ]
          },
          {
            role: "tool",
            content: "18C",
            toolName: "get_weather",
            toolCallId: "c1"
          }
        ]
      },
      () => {}
    )

    const messages = bodyOf(fetchMock).messages
    expect(messages[1].tool_calls).toEqual([
      { function: { name: "get_weather", arguments: { city: "Paris" } } }
    ])
    expect(messages[2]).toMatchObject({
      role: "tool",
      tool_name: "get_weather",
      content: "18C"
    })
  })

  it("OpenAI maps tools, assistant tool calls (string args), and tool results", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(streamResponse([]))

    await new OpenAICompatibleProvider(openaiConfig).streamChat(
      {
        model: "m",
        messages: [
          {
            role: "assistant",
            content: "",
            toolCalls: [
              { id: "c1", name: "get_weather", arguments: { city: "Paris" } }
            ]
          },
          {
            role: "tool",
            content: "18C",
            toolName: "get_weather",
            toolCallId: "c1"
          }
        ],
        tools: [weatherTool]
      },
      () => {}
    )

    const body = bodyOf(fetchMock)
    expect(body.tools).toEqual([
      {
        type: "function",
        function: {
          name: "get_weather",
          description: "Get weather",
          parameters: weatherTool.parameters
        }
      }
    ])
    expect(body.tools[0].function.displayNameKey).toBeUndefined()
    expect(body.messages[0].tool_calls[0]).toEqual({
      id: "c1",
      type: "function",
      function: { name: "get_weather", arguments: '{"city":"Paris"}' }
    })
    expect(body.messages[1]).toEqual({
      role: "tool",
      tool_call_id: "c1",
      content: "18C"
    })
  })

  it("maps num_predict to the configured OpenAI output-token field", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(streamResponse([]))
    const config: ProviderConfig = {
      ...openaiConfig,
      id: "custom:openai:tokens",
      compatibility: { maxTokensField: "max_completion_tokens" }
    }

    const provider = new OpenAICompatibleProvider(config)
    await provider.streamChat(
      { model: "m", messages: [], num_predict: 321 },
      () => {}
    )

    expect(provider.id).toBe("custom:openai:tokens")
    expect(bodyOf(fetchMock)).toMatchObject({ max_completion_tokens: 321 })
    expect(bodyOf(fetchMock).max_tokens).toBeUndefined()
  })

  it("applies the OpenRouter profile without leaking the current page", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(streamResponse([]))
    const provider = new OpenAICompatibleProvider({
      ...openaiConfig,
      id: "custom:openai:openrouter",
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: "sk-or-test",
      serviceProfile: ProviderServiceProfile.OPENROUTER
    })

    await provider.streamChat(
      { model: "openai/gpt-test", messages: [], num_predict: 64 },
      () => {}
    )

    const request = fetchMock.mock.calls[0]![1] as RequestInit
    expect(request.headers).toMatchObject({
      Authorization: "Bearer sk-or-test",
      "HTTP-Referer": "https://www.ollamaclient.in",
      "X-OpenRouter-Title": "Ollama Client"
    })
    expect(JSON.stringify(request.headers)).not.toContain("chrome-extension://")
    expect(bodyOf(fetchMock)).toMatchObject({
      max_tokens: 64,
      stream_options: { include_usage: true }
    })
  })

  it("infers OpenAI usage and token defaults from its hosted endpoint", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(streamResponse([]))

    await new OpenAICompatibleProvider({
      ...openaiConfig,
      id: "custom:openai:openai",
      baseUrl: "https://api.openai.com/v1"
    }).streamChat(
      { model: "gpt-test", messages: [], num_predict: 48 },
      () => {}
    )

    expect(bodyOf(fetchMock)).toMatchObject({
      max_completion_tokens: 48,
      stream_options: { include_usage: true }
    })
    expect(bodyOf(fetchMock).max_tokens).toBeUndefined()
  })

  it("sends direct OpenAI reasoning_effort and removes incompatible sampling", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(streamResponse([]))

    await new OpenAICompatibleProvider({
      ...openaiConfig,
      baseUrl: "https://api.openai.com/v1"
    }).streamChat(
      {
        model: "gpt-5.6-terra",
        messages: [],
        reasoningEffort: "xhigh",
        temperature: 0.7,
        top_p: 0.9
      },
      () => {}
    )

    expect(bodyOf(fetchMock)).toMatchObject({ reasoning_effort: "xhigh" })
    expect(bodyOf(fetchMock).temperature).toBeUndefined()
    expect(bodyOf(fetchMock).top_p).toBeUndefined()
  })

  it("sends nested reasoning to OpenRouter and DeepSeek-specific controls", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(streamResponse([]))

    await new OpenAICompatibleProvider({
      ...openaiConfig,
      baseUrl: "https://openrouter.ai/api/v1"
    }).streamChat(
      { model: "openai/gpt-5.6", messages: [], reasoningEffort: "max" },
      () => {}
    )
    expect(bodyOf(fetchMock).reasoning).toEqual({ effort: "max" })

    fetchMock.mockClear()
    await new OpenAICompatibleProvider({
      ...openaiConfig,
      baseUrl: "https://api.deepseek.com"
    }).streamChat(
      { model: "deepseek-v4-pro", messages: [], reasoningEffort: "high" },
      () => {}
    )
    expect(bodyOf(fetchMock)).toMatchObject({
      reasoning_effort: "high",
      thinking: { type: "enabled" }
    })
  })

  it("omits stream_options for generic compatible endpoints", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(streamResponse([]))

    await new OpenAICompatibleProvider(openaiConfig).streamChat(
      { model: "m", messages: [] },
      () => {}
    )

    expect(bodyOf(fetchMock).stream_options).toBeUndefined()
  })

  it("keeps usage streaming enabled for verified built-ins", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(streamResponse([]))

    await new OpenAICompatibleProvider({
      ...openaiConfig,
      id: ProviderId.LM_STUDIO
    }).streamChat({ model: "m", messages: [] }, () => {})

    expect(bodyOf(fetchMock).stream_options).toEqual({ include_usage: true })
  })
})

describe("provider tool calling — stream parsing", () => {
  afterEach(() => vi.restoreAllMocks())

  it("Ollama parses a whole tool_calls array (object args) into one chunk", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      streamResponse([
        `${JSON.stringify({
          message: {
            role: "assistant",
            content: "",
            tool_calls: [
              {
                id: "call_x",
                function: {
                  index: 0,
                  name: "get_weather",
                  arguments: { city: "Paris" }
                }
              }
            ]
          },
          done: false
        })}\n`,
        `${JSON.stringify({ message: { content: "" }, done: true })}\n`
      ])
    )

    const chunks: ChatStreamMessage[] = []
    await new OllamaProvider(ollamaConfig).streamChat(
      baseRequest,
      collect(chunks)
    )

    const toolChunk = chunks.find((c) => c.toolCalls)
    expect(toolChunk?.toolCalls).toEqual([
      { id: "call_x", name: "get_weather", arguments: { city: "Paris" } }
    ])
  })

  it("OpenAI accumulates streamed tool_call fragments into one normalized call", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      streamResponse([
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"get_weather","arguments":"{\\"ci"}}]}}]}\n',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"ty\\":\\"Paris\\"}"}}]}}]}\n',
        'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n',
        "data: [DONE]\n"
      ])
    )

    const chunks: ChatStreamMessage[] = []
    await new OpenAICompatibleProvider(openaiConfig).streamChat(
      baseRequest,
      collect(chunks)
    )

    const toolChunk = chunks.find((c) => c.toolCalls)
    expect(toolChunk?.toolCalls).toEqual([
      { id: "c1", name: "get_weather", arguments: { city: "Paris" } }
    ])
  })

  it.each([
    ["an object sent twice encoded", '"{\\"city\\":\\"Paris\\"}"', false],
    ["JSON that was cut off", '{"city":"Par', true],
    ["a list", '["Paris"]', true]
  ])("reads or flags %s as tool arguments", async (_name, args, unreadable) => {
    const call = { function: { name: "get_weather", arguments: args } }
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      streamResponse([
        `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", ...call }] } }] })}\n`,
        `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] })}\n`,
        "data: [DONE]\n"
      ])
    )
    const openai: ChatStreamMessage[] = []
    await new OpenAICompatibleProvider(openaiConfig).streamChat(
      baseRequest,
      collect(openai)
    )
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      streamResponse([
        `${JSON.stringify({ message: { role: "assistant", content: "", tool_calls: [call] }, done: false })}\n`,
        `${JSON.stringify({ done: true })}\n`
      ])
    )
    const ollama: ChatStreamMessage[] = []
    await new OllamaProvider(ollamaConfig).streamChat(
      baseRequest,
      collect(ollama)
    )

    for (const chunks of [openai, ollama]) {
      const [read] = chunks.flatMap((chunk) => chunk.toolCalls ?? [])
      expect(read.arguments).toEqual(unreadable ? {} : { city: "Paris" })
      expect(read.argumentsUnreadable ?? false).toBe(unreadable)
    }
  })

  it("reads server-sent events that leave out the space after data:", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      streamResponse([
        `data:${JSON.stringify({ choices: [{ delta: { content: "Hello" } }] })}\n`,
        "data:[DONE]\n"
      ])
    )
    const chunks: ChatStreamMessage[] = []
    await new OpenAICompatibleProvider(openaiConfig).streamChat(
      baseRequest,
      collect(chunks)
    )
    expect(chunks.map((chunk) => chunk.delta ?? "").join("")).toBe("Hello")
  })

  it("keeps whole tool calls from a server that sends no index", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      streamResponse([
        'data: {"choices":[{"delta":{"tool_calls":[{"id":"c1","function":{"name":"get_weather","arguments":"{\\"city\\":\\"Paris\\"}"}},{"id":"c2","function":{"name":"get_weather","arguments":"{\\"city\\":"}}]}}]}\n',
        'data: {"choices":[{"delta":{"tool_calls":[{"function":{"arguments":"\\"Rome\\"}"}}]}}]}\n',
        'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n',
        "data: [DONE]\n"
      ])
    )
    const chunks: ChatStreamMessage[] = []
    await new OpenAICompatibleProvider(openaiConfig).streamChat(
      baseRequest,
      collect(chunks)
    )
    expect(chunks.find((c) => c.toolCalls)?.toolCalls).toEqual([
      { id: "c1", name: "get_weather", arguments: { city: "Paris" } },
      { id: "c2", name: "get_weather", arguments: { city: "Rome" } }
    ])
  })

  it("flushes a final tool call without a newline on persistent SSE", async () => {
    const persistent = persistentStreamResponse(
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"get_weather","arguments":"{\\"city\\":\\"Paris\\"}"}}]},"finish_reason":"tool_calls"}]}'
    )
    vi.spyOn(globalThis, "fetch").mockResolvedValue(persistent.response)

    const chunks: ChatStreamMessage[] = []
    await new OpenAICompatibleProvider(openaiConfig).streamChat(
      baseRequest,
      collect(chunks)
    )

    expect(chunks.find((chunk) => chunk.toolCalls)?.toolCalls).toEqual([
      { id: "c1", name: "get_weather", arguments: { city: "Paris" } }
    ])
    expect(chunks.filter((chunk) => chunk.done)).toHaveLength(1)
    expect(persistent.wasCancelled()).toBe(true)
  })

  it("keeps usage sent after finish_reason before [DONE]", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      streamResponse([
        'data: {"choices":[{"delta":{"content":"answer"},"finish_reason":"stop"}]}\n',
        'data: {"choices":[],"usage":{"prompt_tokens":7,"completion_tokens":2}}\n',
        "data: [DONE]\n"
      ])
    )

    const chunks: ChatStreamMessage[] = []
    await new OpenAICompatibleProvider(openaiConfig).streamChat(
      baseRequest,
      collect(chunks)
    )

    expect(chunks.find((chunk) => chunk.metrics?.eval_count)?.metrics).toEqual(
      expect.objectContaining({
        prompt_eval_count: 7,
        eval_count: 2
      })
    )
    expect(chunks.filter((chunk) => chunk.done)).toHaveLength(1)
  })

  it("reads usage from a finish chunk that also carries it", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      streamResponse([
        'data: {"choices":[{"delta":{"content":"answer"},"finish_reason":"stop"}],"usage":{"prompt_tokens":1200,"completion_tokens":80,"total_tokens":1280,"prompt_tokens_details":{"cached_tokens":1000},"completion_tokens_details":{"reasoning_tokens":30},"cost":0.0004}}\n',
        "data: [DONE]\n"
      ])
    )

    const chunks: ChatStreamMessage[] = []
    await new OpenAICompatibleProvider(openaiConfig).streamChat(
      baseRequest,
      collect(chunks)
    )

    expect(chunks.find((chunk) => chunk.done)?.metrics).toEqual(
      expect.objectContaining({
        prompt_eval_count: 1200,
        eval_count: 80,
        prompt_cached_count: 1000,
        reasoning_count: 30,
        cost_usd: 0.0004
      })
    )
  })

  it("emits url_citation annotations as web citations before the finish", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      streamResponse([
        'data: {"choices":[{"delta":{"content":"LTS is v24."}}]}\n',
        'data: {"choices":[{"delta":{"annotations":[{"type":"url_citation","url_citation":{"url":"https://nodejs.org/en/blog/release/v24.21.0","title":"Node.js 24.21.0"}},{"type":"url_citation","url_citation":{"url":"javascript:alert(1)","title":"bad"}},{"type":"file_citation","file_id":"f"}]}}]}\n',
        'data: {"choices":[{"delta":{"annotations":[{"type":"url_citation","url_citation":{"url":"https://nodejs.org/en/blog/release/v24.21.0","title":"dup"}}]}}]}\n',
        'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n',
        "data: [DONE]\n"
      ])
    )

    const chunks: ChatStreamMessage[] = []
    await new OpenAICompatibleProvider(openaiConfig).streamChat(
      baseRequest,
      collect(chunks)
    )

    const cited = chunks.filter((chunk) => chunk.webCitations)
    // Each chunk's valid citations go out as they arrive; the stream reducer
    // merges the repeat.
    expect(cited).toHaveLength(2)
    expect(cited[0]).toEqual({
      done: false,
      webCitations: [
        {
          url: "https://nodejs.org/en/blog/release/v24.21.0",
          title: "Node.js 24.21.0"
        }
      ]
    })
  })

  it("preserves fragmented OpenRouter reasoning details across a tool turn", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        streamResponse([
          'data: {"choices":[{"delta":{"reasoning_details":[{"type":"reasoning.text","text":"plan ","signature":null,"id":"r1","format":"anthropic-claude-v1","index":0}]}}]}\n',
          'data: {"choices":[{"delta":{"reasoning_details":[{"type":"reasoning.text","text":"continued","signature":"opaque-sig","id":"r1","format":"anthropic-claude-v1","index":0}]}}]}\n',
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call-1","type":"function","function":{"name":"get_weather","arguments":"{\\"city\\":\\"Paris\\"}"}}]},"finish_reason":"tool_calls"}]}\n'
        ])
      )
      .mockResolvedValueOnce(streamResponse([]))
    const config: ProviderConfig = {
      ...openaiConfig,
      id: "custom:openai:openrouter",
      baseUrl: "https://openrouter.ai/api/v1",
      serviceProfile: ProviderServiceProfile.OPENROUTER
    }
    const provider = new OpenAICompatibleProvider(config)
    const chunks: ChatStreamMessage[] = []

    await provider.streamChat(baseRequest, collect(chunks))

    const toolChunk = chunks.find((chunk) => chunk.toolCalls)
    expect(toolChunk?.replayArtifact?.blocks).toEqual([
      {
        type: "reasoning.text",
        text: "plan ",
        signature: null,
        id: "r1",
        format: "anthropic-claude-v1",
        index: 0
      },
      {
        type: "reasoning.text",
        text: "continued",
        signature: "opaque-sig",
        id: "r1",
        format: "anthropic-claude-v1",
        index: 0
      }
    ])

    await provider.streamChat(
      {
        ...baseRequest,
        messages: [
          ...baseRequest.messages,
          {
            role: "assistant",
            content: "",
            toolCalls: toolChunk?.toolCalls,
            replayArtifact: toolChunk?.replayArtifact
          },
          {
            role: "tool",
            content: "18 C",
            toolName: "get_weather",
            toolCallId: "call-1"
          }
        ]
      },
      () => {}
    )

    const secondBody = JSON.parse(
      (fetchMock.mock.calls[1]![1] as RequestInit).body as string
    )
    expect(secondBody.messages[1].reasoning_details).toEqual(
      toolChunk?.replayArtifact?.blocks
    )
  })

  it("ignores OpenRouter keep-alive comments and surfaces in-band errors", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      streamResponse([
        ": OPENROUTER PROCESSING\n",
        'data: {"choices":[{"delta":{"content":"partial"}}]}\n',
        'data: {"error":{"code":429,"message":"upstream rate limit","metadata":{"headers":{"Retry-After":"7"}}}}\n'
      ])
    )
    const chunks: ChatStreamMessage[] = []

    try {
      await new OpenAICompatibleProvider(openaiConfig).streamChat(
        baseRequest,
        collect(chunks)
      )
      throw new Error("Expected streamChat to fail")
    } catch (error) {
      expect(isAppError(error)).toBe(true)
      if (isAppError(error)) {
        expect(error.message).toContain("upstream rate limit")
        expect(error.status).toBe(429)
        expect(error.retryable).toBe(true)
        expect(error.retryAfterMs).toBe(7000)
        expect(error.userMessage).toContain("7 seconds")
      }
    }
    expect(chunks).toContainEqual({ delta: "partial", done: false })
  })

  it("Ollama surfaces provider stream errors instead of swallowing them as parse warnings", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      streamResponse([`${JSON.stringify({ error: "model crashed" })}\n`])
    )

    await expect(
      new OllamaProvider(ollamaConfig).streamChat(baseRequest, () => {})
    ).rejects.toThrow("model crashed")
  })
})
