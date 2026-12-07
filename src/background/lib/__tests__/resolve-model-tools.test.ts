import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

// The global setup stubs every stored value to `undefined`, which would make a
// remembered catalog answer unreadable and hide the very behavior being tested.
const storageBacking = vi.hoisted(() => new Map<string, unknown>())
vi.mock("@/lib/plasmo-global-storage", () => ({
  getPlasmoStoredValue: vi.fn(async (key: string) => storageBacking.get(key)),
  setPlasmoStoredValue: vi.fn(async (key: string, value: unknown) => {
    storageBacking.set(key, value)
  })
}))

import { STORAGE_KEYS } from "@/lib/constants"
import { createAppError } from "@/lib/error-utils"
import { clearModelCatalogSupport } from "@/lib/providers/model-catalog-support"
import type { LLMProvider } from "@/lib/providers/types"
import type { ToolDefinition } from "@/lib/tools"
import {
  clearModelToolCapabilityCache,
  resolveModelTools as resolveModelToolsRaw
} from "../resolve-model-tools"

const resolveModelTools: typeof resolveModelToolsRaw = (...args) =>
  resolveModelToolsRaw(args[0], args[1], args[2], args[3], args[4], args[5], {
    memoryEnabled: true,
    ragEnabled: true,
    groundedOnlyMode: false,
    fileIds: ["test-file"]
  })

vi.mock("@/lib/providers/model-capability-overrides", () => ({
  getModelCapabilityOverride: vi.fn(async () => null)
}))

let probedCapability: {
  toolCalling?: boolean
  toolCallingMode?: "native" | "native-user-results"
  probedAt: number
} | null = null
vi.mock("@/lib/providers/capability-probe", () => ({
  getCapabilityProbe: vi.fn(async () => probedCapability)
}))

const baseDefinitions: ToolDefinition[] = [
  {
    name: "current_tab",
    description: "Read tab",
    parameters: { type: "object" as const, properties: {} }
  },
  {
    name: "rag_search",
    description: "Search memory",
    parameters: { type: "object" as const, properties: {} }
  },
  {
    name: "web_search",
    description: "Search web",
    parameters: { type: "object" as const, properties: {} }
  }
]

// Mutable so a test can swap in a vision-only tool; reset in afterEach.
let definitions: ToolDefinition[] = baseDefinitions

const definitionsWithWebSearchPolicy = () =>
  definitions.map((definition) =>
    definition.name === "web_search"
      ? {
          ...definition,
          parameters: {
            ...definition.parameters,
            "x-ollama-client-web-search": {
              source: "client" as const,
              mode: "cached" as const
            }
          }
        }
      : definition
  )

const captureScreenshotTool: ToolDefinition = {
  name: "capture_screenshot",
  description: "Screenshot the tab",
  parameters: { type: "object", properties: {} },
  requires: ["vision"]
}

vi.mock("@/lib/tools", () => ({
  getToolRegistry: () => ({
    listDefinitions: vi.fn(async () => definitions)
  })
}))

const allOn = {
  enabled: true,
  families: {
    browser: true,
    knowledge: true,
    history: true,
    web: true,
    automation: true
  }
}
let toolSettings: typeof allOn = allOn
// Per-model raw override; only the `nonNativeToolFallback` flag is read directly
// (the family settings come pre-merged via getEffectiveToolFamilySettings).
let modelOverride: { nonNativeToolFallback?: boolean } | null = null
// resolve-model-tools reads the per-model effective settings, which already
// fold the global family settings in; mocking it covers both layers.
vi.mock("@/lib/tools/tool-model-overrides", () => ({
  getEffectiveToolFamilySettings: () => Promise.resolve(toolSettings),
  getToolModelOverride: () => Promise.resolve(modelOverride)
}))

const toolModel = (): LLMProvider =>
  providerWithDetails(vi.fn(async () => ({ capabilities: ["tools"] })))

const visionToolModel = (): LLMProvider =>
  providerWithDetails(
    vi.fn(async () => ({ capabilities: ["tools", "vision"] }))
  )

const providerWithDetails = (
  getModelDetails: LLMProvider["getModelDetails"]
): LLMProvider => ({
  id: "ollama",
  config: {
    id: "ollama",
    type: "ollama" as never,
    name: "Ollama",
    enabled: true,
    baseUrl: "http://localhost:11434"
  },
  capabilities: {} as LLMProvider["capabilities"],
  streamChat: vi.fn(),
  getModels: vi.fn(async () => []),
  getModelDetails
})

describe("resolveModelTools", () => {
  beforeEach(() => {
    storageBacking.set(STORAGE_KEYS.WEB_SEARCH.CONFIG, {
      provider: "searxng",
      enabled: true
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.clearAllMocks()
    clearModelToolCapabilityCache()
    toolSettings = allOn
    definitions = baseDefinitions
    modelOverride = null
    probedCapability = null
  })

  it("re-reads cached model capability tags after the short TTL expires", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)

    const getModelDetails = vi
      .fn()
      .mockResolvedValueOnce({ capabilities: ["completion"] })
      .mockResolvedValueOnce({ capabilities: ["completion", "tools"] })
    const provider = providerWithDetails(getModelDetails)

    await expect(
      resolveModelTools("qwen", "ollama", provider)
    ).resolves.toBeUndefined()
    await expect(
      resolveModelTools("qwen", "ollama", provider)
    ).resolves.toBeUndefined()
    expect(getModelDetails).toHaveBeenCalledTimes(1)

    vi.setSystemTime(61_000)

    await expect(
      resolveModelTools("qwen", "ollama", provider)
    ).resolves.toEqual({
      tools: definitionsWithWebSearchPolicy(),
      mode: "native"
    })
    expect(getModelDetails).toHaveBeenCalledTimes(2)
  })

  it("passes cancellation to provider capability metadata", async () => {
    const controller = new AbortController()
    const getModelDetails = vi.fn(async () => ({ capabilities: ["tools"] }))
    const provider = providerWithDetails(getModelDetails)

    await resolveModelTools(
      "qwen",
      "ollama",
      provider,
      undefined,
      undefined,
      controller.signal
    )

    expect(getModelDetails).toHaveBeenCalledWith("qwen", controller.signal)
  })

  it("offers all tools when every family is enabled (default)", async () => {
    await expect(
      resolveModelTools("qwen", "ollama", toolModel())
    ).resolves.toEqual({
      tools: definitionsWithWebSearchPolicy(),
      mode: "native"
    })
  })

  it("offers no tools when the master switch is off", async () => {
    toolSettings = { ...allOn, enabled: false }
    await expect(
      resolveModelTools("qwen", "ollama", toolModel())
    ).resolves.toBeUndefined()
  })

  it("drops tools whose family is disabled", async () => {
    toolSettings = {
      enabled: true,
      families: { ...allOn.families, browser: false, web: false }
    }
    const resolved = await resolveModelTools("qwen", "ollama", toolModel())
    expect(resolved?.tools.map((t) => t.name)).toEqual(["rag_search"])
  })

  it("hides vision-only tools from a non-vision model", async () => {
    definitions = [...baseDefinitions, captureScreenshotTool]
    const resolved = await resolveModelTools("qwen", "ollama", toolModel())
    expect(resolved?.tools.map((t) => t.name)).not.toContain(
      "capture_screenshot"
    )
    expect(resolved?.tools.map((t) => t.name)).toEqual([
      "current_tab",
      "rag_search",
      "web_search"
    ])
  })

  it("offers vision-only tools to a vision-capable model", async () => {
    definitions = [...baseDefinitions, captureScreenshotTool]
    const resolved = await resolveModelTools(
      "qwen-vl",
      "ollama",
      visionToolModel()
    )
    expect(resolved?.tools.map((t) => t.name)).toContain("capture_screenshot")
  })

  it("falls back to catalog metadata when model details return null", async () => {
    definitions = [...baseDefinitions, captureScreenshotTool]
    const getModelDetails = vi.fn(async () => null)
    const getModels = vi.fn(async () => [
      {
        name: "remote-vl",
        model: "remote-vl",
        modified_at: "",
        size: 0,
        digest: "",
        details: {
          parent_model: "",
          format: "",
          family: "",
          families: [],
          parameter_size: "",
          quantization_level: ""
        },
        capabilityHints: {
          modalities: ["text", "image"],
          supportedParameters: ["tools"]
        }
      }
    ])
    const provider: LLMProvider = {
      ...providerWithDetails(getModelDetails),
      id: "custom:openai:remote",
      config: {
        id: "custom:openai:remote",
        type: "openai" as never,
        name: "Remote",
        enabled: true,
        baseUrl: "https://example.test/v1"
      },
      capabilities: {
        modelDiscovery: true
      } as LLMProvider["capabilities"],
      getModels
    }

    const resolved = await resolveModelTools(
      "remote-vl",
      "custom:openai:remote",
      provider
    )

    expect(getModelDetails).toHaveBeenCalledOnce()
    expect(getModels).toHaveBeenCalledOnce()
    expect(resolved).toEqual({
      tools: definitionsWithWebSearchPolicy(),
      mode: "native"
    })
  })

  it("returns no tools for a non-tool-calling model without the fallback opt-in", async () => {
    const nonToolModel = providerWithDetails(
      vi.fn(async () => ({ capabilities: ["completion"] }))
    )
    await expect(
      resolveModelTools("plain", "ollama", nonToolModel)
    ).resolves.toBeUndefined()
  })

  it("offers tools in non-native mode when the model opts into the fallback", async () => {
    modelOverride = { nonNativeToolFallback: true }
    const nonToolModel = providerWithDetails(
      vi.fn(async () => ({ capabilities: ["completion"] }))
    )
    await expect(
      resolveModelTools("plain", "ollama", nonToolModel)
    ).resolves.toEqual({
      tools: definitionsWithWebSearchPolicy(),
      mode: "non-native"
    })
  })

  it("uses alternating user-role results when the probe detects that mode", async () => {
    probedCapability = {
      toolCalling: true,
      toolCallingMode: "native-user-results",
      probedAt: 1
    }
    const nonToolModel = providerWithDetails(
      vi.fn(async () => ({ capabilities: ["completion"] }))
    )

    await expect(
      resolveModelTools("gemma", "llamacpp", nonToolModel)
    ).resolves.toEqual({
      tools: definitionsWithWebSearchPolicy(),
      mode: "native-user-results"
    })
  })

  it("still honors family governance in non-native mode", async () => {
    modelOverride = { nonNativeToolFallback: true }
    toolSettings = { ...allOn, enabled: false }
    const nonToolModel = providerWithDetails(
      vi.fn(async () => ({ capabilities: ["completion"] }))
    )
    await expect(
      resolveModelTools("plain", "ollama", nonToolModel)
    ).resolves.toBeUndefined()
  })

  it("returns undefined when all families are disabled", async () => {
    toolSettings = {
      enabled: true,
      families: {
        browser: false,
        knowledge: false,
        history: false,
        web: false,
        automation: false
      }
    }
    await expect(
      resolveModelTools("qwen", "ollama", toolModel())
    ).resolves.toBeUndefined()
  })

  it("asks a catalog-less provider once, not on every turn", async () => {
    // Tool gating runs per turn and a catalog-less provider never resolves
    // metadata, so nothing here caches. Without the shared discovery policy the
    // 404 was re-requested every time — against a hosted endpoint's rate limit,
    // for an answer that cannot change.
    await clearModelCatalogSupport("custom:openai:chat-only")
    const getModels = vi
      .fn()
      .mockRejectedValue(createAppError("no catalog", { status: 404 }))
    const provider: LLMProvider = {
      ...providerWithDetails(vi.fn(async () => null)),
      id: "custom:openai:chat-only",
      config: {
        id: "custom:openai:chat-only",
        type: "openai" as never,
        name: "Chat only",
        enabled: true,
        baseUrl: "https://gateway.test/v1"
      },
      capabilities: { modelDiscovery: true } as LLMProvider["capabilities"],
      getModels
    }

    await resolveModelTools("router-model", provider.id, provider)
    await resolveModelTools("router-model", provider.id, provider)

    expect(getModels).toHaveBeenCalledTimes(1)
    await clearModelCatalogSupport(provider.id)
  })

  it("never offers the tools of a connector the chat switched off", async () => {
    const connectorTool = (
      name: string,
      connectorId: string
    ): ToolDefinition => ({
      name,
      description: "",
      parameters: { type: "object", properties: {} },
      connectorId
    })
    definitions = [
      ...baseDefinitions,
      connectorTool("mail_send", "c_mail"),
      connectorTool("notes_append", "c_notes")
    ]
    const names = async (disabled?: readonly string[]) =>
      (
        await resolveModelToolsRaw(
          "qwen",
          "ollama",
          toolModel(),
          undefined,
          undefined,
          undefined,
          {
            memoryEnabled: true,
            ragEnabled: true,
            groundedOnlyMode: false,
            fileIds: ["test-file"]
          },
          disabled
        )
      )?.tools.map((tool) => tool.name)

    expect(await names()).toEqual(
      expect.arrayContaining(["mail_send", "notes_append", "current_tab"])
    )
    const filtered = await names(["c_mail"])
    expect(filtered).not.toContain("mail_send")
    expect(filtered).toEqual(
      expect.arrayContaining(["notes_append", "current_tab", "web_search"])
    )
  })
})
