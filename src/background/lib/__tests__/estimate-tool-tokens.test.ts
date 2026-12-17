import { ModelsEstimateToolTokensResultSchema } from "@ollama-client/contracts/model-rpc"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  getProviderForModel: vi.fn(),
  resolveModelTools: vi.fn(),
  disabled: vi.fn(),
  config: vi.fn(),
  policy: vi.fn(),
  setting: vi.fn()
}))

vi.mock("@/application/context/retrieval-policy", () => ({
  resolveRetrievalPolicy: mocks.policy
}))
vi.mock("@/lib/storage/setting-access", () => ({
  readSetting: mocks.setting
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

beforeEach(() => {
  mocks.policy.mockResolvedValue(undefined)
})
afterEach(() => vi.resetAllMocks())

describe("estimateToolTokens", () => {
  it("offers retrieval tools in the chat's scope, with staged files", async () => {
    const policy = {
      memoryEnabled: true,
      ragEnabled: true,
      groundedOnlyMode: false,
      fileIds: ["f1"]
    }
    mocks.getProviderForModel.mockResolvedValue({})
    mocks.disabled.mockResolvedValue([])
    mocks.config.mockResolvedValue({})
    mocks.setting.mockResolvedValue(true)
    mocks.policy.mockResolvedValue(policy)
    mocks.resolveModelTools.mockResolvedValue({ tools: [tool], mode: "native" })

    await estimateToolTokens({
      modelId: "m",
      sessionId: "s",
      files: ["f1", ""]
    })

    expect(mocks.policy).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "s",
        memoryEnabled: true,
        groundedOnlyMode: true,
        files: [
          { text: "", metadata: { fileName: "", fileId: "f1" } },
          { text: "", metadata: { fileName: "" } }
        ]
      })
    )
    expect(mocks.resolveModelTools.mock.calls[0][6]).toBe(policy)
  })

  it("scopes a chat not created yet to its workspace", async () => {
    mocks.getProviderForModel.mockResolvedValue({})
    mocks.disabled.mockResolvedValue([])
    mocks.config.mockResolvedValue({})
    mocks.setting.mockResolvedValue(false)
    mocks.resolveModelTools.mockResolvedValue(undefined)

    await estimateToolTokens({ modelId: "m", workspaceId: "w" })
    await estimateToolTokens({ modelId: "m", sessionId: "s", workspaceId: "w" })

    expect(mocks.policy.mock.calls[0][0].draftWorkspaceId).toBe("w")
    expect(mocks.resolveModelTools.mock.calls[0][10]).toBe("w")
    expect(mocks.policy.mock.calls[1][0].draftWorkspaceId).toBeUndefined()
    expect(mocks.resolveModelTools.mock.calls[1][10]).toBeUndefined()
  })

  it("uses the composer's grounded mode after site rules", async () => {
    mocks.getProviderForModel.mockResolvedValue({})
    mocks.disabled.mockResolvedValue([])
    mocks.config.mockResolvedValue({})
    mocks.setting.mockResolvedValue(true)
    mocks.resolveModelTools.mockResolvedValue(undefined)

    await estimateToolTokens({ modelId: "m", groundedOnlyMode: false })

    expect(mocks.setting).not.toHaveBeenCalled()
    expect(mocks.policy).toHaveBeenCalledWith(
      expect.objectContaining({ groundedOnlyMode: false })
    )
  })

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
