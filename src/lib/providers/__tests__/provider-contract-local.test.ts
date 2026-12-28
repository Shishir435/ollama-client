import { afterEach, describe, expect, it, vi } from "vitest"
import { LlamaCppProvider } from "../llama-cpp"
import { LMStudioProvider } from "../lm-studio"
import { OllamaProvider } from "../ollama"
import { ProviderId, ProviderType } from "../types"
import {
  collectChunks,
  jsonResponse,
  openAIStream,
  requestBody,
  streamResponse,
  weatherTool
} from "./provider-contract-fixtures"

afterEach(() => vi.restoreAllMocks())

describe("local provider wire contracts", () => {
  it("keeps Ollama on its native chat stream including thinking and tools", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      streamResponse([
        `${JSON.stringify({ message: { thinking: "plan" }, done: false })}\n`,
        `${JSON.stringify({ message: { content: "done" }, done: false })}\n`,
        `${JSON.stringify({
          message: {
            tool_calls: [
              {
                id: "call-1",
                function: {
                  name: "get_weather",
                  arguments: { city: "Paris" }
                }
              }
            ]
          },
          done: true,
          prompt_eval_count: 7,
          eval_count: 3
        })}\n`
      ])
    )
    const collected = collectChunks()

    await new OllamaProvider({
      id: ProviderId.OLLAMA,
      type: ProviderType.OLLAMA,
      enabled: true,
      name: "Ollama",
      baseUrl: "http://localhost:11434"
    }).streamChat(
      {
        model: "qwen3.5:latest",
        messages: [{ role: "user", content: "Weather?" }],
        tools: [weatherTool]
      },
      collected.onChunk
    )

    expect(fetchMock).toHaveBeenCalledWith(
      "http://localhost:11434/api/chat",
      expect.objectContaining({ method: "POST" })
    )
    expect(requestBody(fetchMock)).toMatchObject({
      model: "qwen3.5:latest",
      stream: true,
      tools: [
        {
          type: "function",
          function: expect.objectContaining({ name: "get_weather" })
        }
      ]
    })
    expect(collected.chunks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ thinkingDelta: "plan" }),
        expect.objectContaining({ delta: "done" }),
        expect.objectContaining({
          toolCalls: [
            {
              id: "call-1",
              name: "get_weather",
              arguments: { city: "Paris" }
            }
          ]
        }),
        expect.objectContaining({
          done: true,
          metrics: expect.objectContaining({
            prompt_eval_count: 7,
            eval_count: 3
          })
        })
      ])
    )
  })

  it("keeps LM Studio on OpenAI chat while requesting streamed usage", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(streamResponse(openAIStream()))
    const collected = collectChunks()

    await new LMStudioProvider({
      id: ProviderId.LM_STUDIO,
      type: ProviderType.OPENAI,
      enabled: true,
      name: "LM Studio",
      baseUrl: "http://localhost:1234/v1"
    }).streamChat(
      {
        model: "qwen3-8b",
        messages: [{ role: "user", content: "Weather?" }],
        tools: [weatherTool]
      },
      collected.onChunk
    )

    expect(fetchMock).toHaveBeenCalledWith(
      "http://localhost:1234/v1/chat/completions",
      expect.objectContaining({ method: "POST" })
    )
    expect(requestBody(fetchMock)).toMatchObject({
      model: "qwen3-8b",
      stream: true,
      stream_options: { include_usage: true }
    })
    expect(
      collected.chunks.find((chunk) => chunk.toolCalls)?.toolCalls
    ).toEqual([
      {
        id: "call-1",
        name: "get_weather",
        arguments: { city: "Paris" }
      }
    ])
  })

  it("accepts llama.cpp's hybrid model catalog metadata", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonResponse({
        data: [
          {
            id: "Qwen3.5-9B-Q4_K_M.gguf",
            created: 1_700_000_000,
            meta: {
              n_params: 9_000_000_000,
              n_ctx_train: 262_144,
              size: "6123456789"
            }
          }
        ]
      })
    )

    const models = await new LlamaCppProvider({
      id: ProviderId.LLAMA_CPP,
      type: ProviderType.OPENAI,
      enabled: true,
      name: "llama.cpp",
      baseUrl: "http://localhost:8000/v1"
    }).getModels()

    expect(fetchMock).toHaveBeenCalledWith("http://localhost:8000/v1/models", {
      headers: {}
    })
    expect(models).toEqual([
      expect.objectContaining({
        name: "Qwen3.5-9B-Q4_K_M.gguf",
        size: 6_123_456_789,
        details: expect.objectContaining({
          family: "llama-cpp",
          parameter_size: "9B"
        })
      })
    ])
  })
})

it("sends llama.cpp's key to every route and reports a refused one", async () => {
  const config = {
    id: ProviderId.LLAMA_CPP,
    type: ProviderType.OPENAI,
    enabled: true,
    name: "llama.cpp",
    baseUrl: "http://localhost:8000/v1"
  }
  const fetchMock = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async () => jsonResponse({ data: [{ id: "model" }] }))
  await new LlamaCppProvider({ ...config, apiKey: "llama-key" }).getModels()
  expect(
    fetchMock.mock.calls.map(([url, init]) => [
      url,
      new Headers(init?.headers).get("Authorization")
    ])
  ).toEqual([
    ["http://localhost:8000/v1/models", "Bearer llama-key"],
    ["http://localhost:8000/props", "Bearer llama-key"]
  ])

  fetchMock.mockImplementation(async () => new Response("", { status: 401 }))
  await expect(new LlamaCppProvider(config).getModels()).rejects.toMatchObject({
    status: 401
  })
})

it("reads llama.cpp's loaded slot window rather than its training limit", async () => {
  vi.spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(
      jsonResponse({ data: [{ id: "model", meta: { n_ctx_train: 262144 } }] })
    )
    .mockResolvedValueOnce(
      jsonResponse({ default_generation_settings: { n_ctx: 4096 } })
    )
  const [model] = await new LlamaCppProvider({
    id: ProviderId.LLAMA_CPP,
    type: ProviderType.OPENAI,
    enabled: true,
    name: "llama.cpp",
    baseUrl: "http://localhost:8000/v1"
  }).getModels()
  expect(model.capabilityHints?.contextLength).toBe(4096)
})

it("leaves every window unknown when a llama.cpp router lists several models", async () => {
  const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
    jsonResponse({
      data: [
        { id: "small", meta: { n_ctx_train: 8192 } },
        { id: "large", meta: { n_ctx_train: 262144 } }
      ]
    })
  )
  const models = await new LlamaCppProvider({
    id: ProviderId.LLAMA_CPP,
    type: ProviderType.OPENAI,
    enabled: true,
    name: "llama.cpp",
    baseUrl: "http://localhost:8000/v1"
  }).getModels()
  expect(fetchMock).toHaveBeenCalledTimes(1)
  expect(models.map((model) => model.capabilityHints?.contextLength)).toEqual([
    undefined,
    undefined
  ])
})

describe("llama.cpp tool support", () => {
  const provider = () =>
    new LlamaCppProvider({
      id: ProviderId.LLAMA_CPP,
      type: ProviderType.OPENAI,
      enabled: true,
      name: "llama.cpp",
      baseUrl: "http://localhost:8000/v1"
    })
  const list = (count: number, caps: unknown) =>
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url) =>
      String(url).endsWith("/props")
        ? jsonResponse({ chat_template_caps: caps })
        : jsonResponse({
            data: Array.from({ length: count }, (_, id) => ({ id: `m${id}` }))
          })
    )

  it("believes a server whose template carries a whole tool exchange", async () => {
    list(1, { supports_tools: true, supports_tool_calls: true })
    const [model] = await provider().getModels()
    expect(model.capabilityHints?.capabilityTags).toEqual(["tool_use"])
  })

  it.each([
    [
      "the template drops tool calls",
      1,
      { supports_tools: true, supports_tool_calls: false }
    ],
    ["an older server says nothing", 1, undefined],
    [
      "a router serves several models",
      2,
      { supports_tools: true, supports_tool_calls: true }
    ]
  ])("claims nothing when %s", async (_, count, caps) => {
    list(count, caps)
    for (const model of await provider().getModels())
      expect(model.capabilityHints?.capabilityTags).toBeUndefined()
  })

  it("asks again without tools when the server refuses them", async () => {
    const bodies: Record<string, unknown>[] = []
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_, init) => {
      const body = JSON.parse(String(init?.body))
      bodies.push(body)
      return body.tools
        ? new Response(
            JSON.stringify({
              error: { message: "tools param requires --jinja flag" }
            }),
            { status: 500 }
          )
        : new Response(
            'data: {"choices":[{"delta":{"content":"Paris"}}]}\n\ndata: [DONE]\n\n',
            { headers: { "content-type": "text/event-stream" } }
          )
    })
    const text: string[] = []
    await provider().streamChat(
      {
        model: "m0",
        messages: [{ role: "user", content: "Capital of France?" }],
        tools: [
          {
            type: "function",
            function: { name: "current_tab", description: "", parameters: {} }
          }
        ]
      } as never,
      (chunk) => {
        if (chunk.delta) text.push(chunk.delta)
      }
    )
    expect(bodies.map((body) => Boolean(body.tools))).toEqual([true, false])
    expect(text.join("")).toBe("Paris")
  })
})
