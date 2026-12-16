import { ModelsEstimateToolTokensResultSchema } from "@ollama-client/contracts/model-rpc"
import { afterEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  getProviderForModel: vi.fn(),
  resolveModelTools: vi.fn(),
  disabled: vi.fn(),
  config: vi.fn()
}))

vi.mock("@/lib/providers/factory", () => ({
  ProviderFactory: { getProviderForModel: mocks.getProviderForModel }
}))
vi.mock("../resolve-model-tools", () => ({
  resolveModelTools: mocks.resolveModelTools
}))
vi.mock("@/background/handlers/handle-chat-with-model", () => ({
  getSessionDisabledConnectorIds: mocks.disabled
}))
vi.mock("@/lib/repositories/model-configs", () => ({
  getResolvedModelConfig: mocks.config
}))
vi.mock("@/lib/logger", () => ({
  logger: { debug: vi.fn(), warn: vi.fn(), error: vi.fn(), info: vi.fn() }
}))

import { textTokens } from "@/lib/prompt-budget"
import { estimateToolTokens } from "../estimate-tool-tokens"

const tool = {
  name: "search",
  description: "Search the web",
  parameters: { type: "object", properties: { q: { type: "string" } } }
}

afterEach(() => vi.resetAllMocks())

describe("estimateToolTokens", () => {
  it("counts the serialized tools with the packer's estimator", async () => {
    mocks.getProviderForModel.mockResolvedValue({})
    mocks.disabled.mockResolvedValue(["c1"])
    mocks.config.mockResolvedValue({ num_predict: 512 })
    mocks.resolveModelTools.mockResolvedValue({ tools: [tool], mode: "native" })

    const result = await estimateToolTokens({
      modelId: "m",
      providerId: "p",
      sessionId: "s"
    })

    expect(result).toEqual({
      toolTokens: textTokens(JSON.stringify([tool]))
    })
    expect(mocks.resolveModelTools.mock.calls[0][7]).toEqual(["c1"])
    expect(mocks.resolveModelTools.mock.calls[0][8]).toBe("s")
    expect(ModelsEstimateToolTokensResultSchema.safeParse(result).success).toBe(
      true
    )
  })

  it("prices browser-data tools separately so the draft decides", async () => {
    const bookmarks = { ...tool, name: "search_bookmarks" }
    mocks.getProviderForModel.mockResolvedValue({})
    mocks.disabled.mockResolvedValue([])
    mocks.config.mockResolvedValue({})
    mocks.resolveModelTools.mockResolvedValue({
      tools: [tool, bookmarks],
      mode: "native"
    })

    const result = await estimateToolTokens({ modelId: "m" })

    expect(mocks.resolveModelTools.mock.calls[0][9]).toBe(true)
    expect(result).toEqual({
      toolTokens: textTokens(JSON.stringify([tool])),
      intentToolTokens: {
        search_bookmarks: textTokens(JSON.stringify(bookmarks)) + 1
      }
    })
    expect(ModelsEstimateToolTokensResultSchema.safeParse(result).success).toBe(
      true
    )
  })

  it("reports the provider's output allowance when it names one", async () => {
    const getOutputTokenLimit = vi.fn().mockReturnValue(4096)
    mocks.getProviderForModel.mockResolvedValue({ getOutputTokenLimit })
    mocks.disabled.mockResolvedValue([])
    mocks.config.mockResolvedValue({ num_predict: 512 })
    mocks.resolveModelTools.mockResolvedValue(undefined)

    const result = await estimateToolTokens({ modelId: "m" })

    expect(result).toEqual({
      toolTokens: textTokens("[]"),
      outputReserve: 4096
    })
    expect(getOutputTokenLimit.mock.calls[0][0].num_predict).toBe(512)
  })

  it("sends no tools for the prompt-based fallback", async () => {
    mocks.getProviderForModel.mockResolvedValue({})
    mocks.disabled.mockResolvedValue([])
    mocks.config.mockResolvedValue({})
    mocks.resolveModelTools.mockResolvedValue({
      tools: [tool],
      mode: "non-native"
    })

    expect((await estimateToolTokens({ modelId: "m" })).toolTokens).toBe(
      textTokens("[]")
    )
  })

  it("returns 0 when anything fails", async () => {
    mocks.getProviderForModel.mockRejectedValue(new Error("no provider"))

    expect(await estimateToolTokens({ modelId: "m" })).toEqual({
      toolTokens: 0
    })
  })
})

describe("ModelsEstimateToolTokens schemas", () => {
  it("rejects extra fields", async () => {
    const { ModelsEstimateToolTokensRequestSchema } =
      await import("@ollama-client/contracts/model-rpc")
    expect(
      ModelsEstimateToolTokensRequestSchema.safeParse({
        modelId: "m",
        tools: []
      }).success
    ).toBe(false)
    expect(
      ModelsEstimateToolTokensResultSchema.safeParse({
        toolTokens: 1,
        tools: []
      }).success
    ).toBe(false)
  })
})
