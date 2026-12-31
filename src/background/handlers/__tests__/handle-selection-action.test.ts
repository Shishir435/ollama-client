import { beforeEach, describe, expect, it, vi } from "vitest"
import type { SelectionActionMessage } from "@/application/selection-actions/types"
import { MESSAGE_KEYS, STORAGE_KEYS } from "@/lib/constants"
import {
  resetModelPreferences,
  seedModelPreferences
} from "@/test/model-preferences-fake"
import { handleSelectionAction } from "../handle-selection-action"
import {
  clearHandlerMocks,
  createMockIsPortClosed,
  createMockPort,
  setupHandlerMocks
} from "./test-utils"

const { mockProvider, mockStreamChat } = vi.hoisted(() => {
  const streamChat = vi.fn().mockImplementation(async (_req, onChunk) => {
    onChunk({ delta: "Clean text", done: false })
    onChunk({ done: true })
  })
  return {
    mockStreamChat: streamChat,
    mockProvider: {
      id: "ollama",
      config: {
        id: "ollama",
        type: "ollama",
        enabled: true,
        baseUrl: "http://localhost:11434",
        name: "Ollama"
      },
      streamChat,
      getModels: vi.fn()
    }
  }
})

const saved = vi.hoisted(() => ({ list: vi.fn() }))
vi.mock("@/lib/repositories/selection-prompts", () => ({
  listPromptTexts: saved.list
}))

vi.mock("@/lib/plasmo-global-storage", () => ({
  getPlasmoStoredValue: vi.fn()
}))

vi.mock(
  "@/lib/repositories/model-preferences",
  () => import("@/test/model-preferences-fake")
)

vi.mock("@/background/lib/abort-controller-registry", () => ({
  setAbortController: vi.fn()
}))

vi.mock("@/lib/providers/factory", () => ({
  ProviderFactory: {
    getProviderForModel: vi.fn().mockResolvedValue(mockProvider)
  }
}))

const message: SelectionActionMessage = {
  type: MESSAGE_KEYS.PROVIDER.START_SELECTION_ACTION,
  payload: {
    actionId: "summarize",
    selection: {
      selectedText: "Local text only.",
      pageUrl: "https://example.com",
      pageTitle: "Example",
      selectionType: "plain-text",
      canReplace: false,
      canInsert: false
    }
  }
}

describe("handleSelectionAction", () => {
  beforeEach(async () => {
    clearHandlerMocks()
    setupHandlerMocks()
    vi.clearAllMocks()
    resetModelPreferences()
    mockProvider.config.enabled = true
    const storage = await import("@/lib/plasmo-global-storage")
    vi.mocked(storage.getPlasmoStoredValue).mockResolvedValue(undefined)
  })

  describe("a saved prompt", () => {
    const run = async (userPrompt: string, savedPromptId = "p1") => {
      saved.list.mockResolvedValue([
        { id: "p1", title: "Tweet", userPrompt, systemPrompt: "Be witty." }
      ])
      const port = createMockPort(MESSAGE_KEYS.PROVIDER.START_SELECTION_ACTION)
      await handleSelectionAction(
        {
          ...message,
          payload: {
            ...message.payload,
            actionId: "custom",
            model: "llama3",
            savedPromptId
          }
        },
        port,
        createMockIsPortClosed(false)
      )
      return port
    }

    it("is sent as written, with the selected text in its place", async () => {
      await run("Turn {{selection}} into a tweet.")
      const [{ messages }] = mockStreamChat.mock.calls[0]
      expect(messages.at(-1).content).toBe(
        "Turn Local text only. into a tweet."
      )
      expect(messages[0].content).toContain("Be witty.")
    })

    it.each([
      ["was deleted", "Turn {{selection}} into a tweet.", "gone"],
      ["no longer takes the selection", "Write a tweet.", "p1"]
    ])("is refused when it %s", async (_what, text, id) => {
      const port = await run(text, id)
      expect(mockStreamChat).not.toHaveBeenCalled()
      expect(port.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          failure: expect.objectContaining({
            messageKey: "selection_button.panel.prompt_gone"
          })
        })
      )
    })
  })

  it("streams selection action chunks through selected provider", async () => {
    const { ProviderFactory } = await import("@/lib/providers/factory")
    const { getPlasmoStoredValue } = await import("@/lib/plasmo-global-storage")
    vi.mocked(getPlasmoStoredValue).mockImplementation(async (key) => {
      if (key === STORAGE_KEYS.PROVIDER.SELECTED_MODEL_REF) {
        return { modelId: "llama3:latest", providerId: "ollama" }
      }
      return undefined
    })

    const port = createMockPort(MESSAGE_KEYS.PROVIDER.START_SELECTION_ACTION)
    await handleSelectionAction(message, port, createMockIsPortClosed(false))

    expect(ProviderFactory.getProviderForModel).toHaveBeenCalledWith(
      "llama3:latest",
      "ollama"
    )
    expect(mockStreamChat).toHaveBeenCalledWith(
      expect.objectContaining({
        model: "llama3:latest",
        messages: expect.arrayContaining([
          expect.objectContaining({ role: "user" })
        ])
      }),
      expect.any(Function),
      expect.any(AbortSignal)
    )
    expect(port.postMessage).toHaveBeenCalledWith({
      version: 1,
      type: MESSAGE_KEYS.BROWSER.SELECTION_ACTION_CHUNK,
      payload: { delta: "Clean text", thinkingDelta: "" }
    })
    expect(port.postMessage).toHaveBeenCalledWith({
      version: 1,
      type: MESSAGE_KEYS.BROWSER.SELECTION_ACTION_DONE
    })
  })

  it.each([
    ["rewrite", undefined, "none"],
    ["translate-english", "auto", "none"],
    ["rewrite", "high", "high"],
    ["explain", undefined, undefined]
  ] as const)(
    "sends %s with thinking set to %s as %s",
    async (actionId, chosen, sent) => {
      const { getPlasmoStoredValue } =
        await import("@/lib/plasmo-global-storage")
      if (chosen)
        seedModelPreferences("config", {
          "ollama::qwen3:8b": { reasoning_effort: chosen }
        })
      vi.mocked(getPlasmoStoredValue).mockImplementation(async (key) =>
        key === STORAGE_KEYS.PROVIDER.SELECTED_MODEL_REF
          ? { modelId: "qwen3:8b", providerId: "ollama" }
          : undefined
      )
      await handleSelectionAction(
        { ...message, payload: { ...message.payload, actionId } },
        createMockPort(MESSAGE_KEYS.PROVIDER.START_SELECTION_ACTION),
        createMockIsPortClosed(false)
      )
      const effort = mockStreamChat.mock.calls[0][0].reasoningEffort
      expect(effort === "auto" ? undefined : effort).toBe(sent)
    }
  )

  it("passes the configured model system prompt into the selection action", async () => {
    const { getPlasmoStoredValue } = await import("@/lib/plasmo-global-storage")
    seedModelPreferences("config", {
      "llama3:latest": { system: "Antworte immer auf Deutsch." }
    })
    vi.mocked(getPlasmoStoredValue).mockImplementation(async (key) => {
      if (key === STORAGE_KEYS.PROVIDER.SELECTED_MODEL_REF) {
        return { modelId: "llama3:latest", providerId: "ollama" }
      }
      return undefined
    })

    const port = createMockPort(MESSAGE_KEYS.PROVIDER.START_SELECTION_ACTION)
    await handleSelectionAction(message, port, createMockIsPortClosed(false))

    const request = mockStreamChat.mock.calls[0][0]
    expect(request.messages[0]).toEqual(
      expect.objectContaining({
        role: "system",
        content: expect.stringContaining("Antworte immer auf Deutsch.")
      })
    )
  })

  it("does not inject the default model system prompt when none is configured", async () => {
    const { getPlasmoStoredValue } = await import("@/lib/plasmo-global-storage")
    vi.mocked(getPlasmoStoredValue).mockImplementation(async (key) => {
      if (key === STORAGE_KEYS.PROVIDER.SELECTED_MODEL_REF) {
        return { modelId: "llama3:latest", providerId: "ollama" }
      }
      // No stored config row: resolveModelConfig would merge the default
      // "format with markdown" system prompt, which must not leak into the
      // selection action (it conflicts with "Return plain text only").
      return undefined
    })

    const port = createMockPort(MESSAGE_KEYS.PROVIDER.START_SELECTION_ACTION)
    await handleSelectionAction(message, port, createMockIsPortClosed(false))

    const request = mockStreamChat.mock.calls[0][0]
    expect(request.messages[0].content).not.toContain("markdown")
    expect(request.messages[0].content).not.toContain("helpful, honest")
  })

  it("returns friendly error when no model is selected", async () => {
    const { getPlasmoStoredValue } = await import("@/lib/plasmo-global-storage")
    vi.mocked(getPlasmoStoredValue).mockResolvedValue(undefined)

    const port = createMockPort(MESSAGE_KEYS.PROVIDER.START_SELECTION_ACTION)
    await handleSelectionAction(message, port, createMockIsPortClosed(false))

    expect(port.postMessage).toHaveBeenCalledWith({
      version: 1,
      type: MESSAGE_KEYS.BROWSER.SELECTION_ACTION_ERROR,
      failure: {
        status: 400,
        message: "No model selected for the selection action",
        kind: "validation",
        phase: "configuration",
        recoveryAction: "choose-model",
        messageKey: "selection_button.panel.no_model"
      }
    })
  })

  it("preserves disabled-provider recovery details", async () => {
    const { getPlasmoStoredValue } = await import("@/lib/plasmo-global-storage")
    vi.mocked(getPlasmoStoredValue).mockImplementation(async (key) => {
      if (key === STORAGE_KEYS.PROVIDER.SELECTED_MODEL_REF) {
        return { modelId: "llama3:latest", providerId: "ollama" }
      }
      return undefined
    })
    mockProvider.config.enabled = false

    const port = createMockPort(MESSAGE_KEYS.PROVIDER.START_SELECTION_ACTION)
    await handleSelectionAction(message, port, createMockIsPortClosed(false))

    expect(mockStreamChat).not.toHaveBeenCalled()
    expect(port.postMessage).toHaveBeenCalledWith({
      version: 1,
      type: MESSAGE_KEYS.BROWSER.SELECTION_ACTION_ERROR,
      failure: expect.objectContaining({
        status: 409,
        kind: "validation",
        message:
          "Ollama is disabled. Enable it in Settings → Model behavior before chatting.",
        userMessage:
          "Ollama is disabled. Enable it in Settings → Model behavior before chatting.",
        providerId: "ollama",
        providerName: "Ollama",
        model: "llama3:latest",
        baseUrl: "http://localhost:11434"
      })
    })
  })

  it("registers the abort controller under the per-connection scope key", async () => {
    const { setAbortController } =
      await import("@/background/lib/abort-controller-registry")
    const { getPlasmoStoredValue } = await import("@/lib/plasmo-global-storage")
    vi.mocked(getPlasmoStoredValue).mockImplementation(async (key) => {
      if (key === STORAGE_KEYS.PROVIDER.SELECTED_MODEL_REF) {
        return { modelId: "llama3:latest", providerId: "ollama" }
      }
      return undefined
    })

    // Two connections share the same port name; scope keys must keep their
    // abort registrations separate.
    const portA = createMockPort(MESSAGE_KEYS.PROVIDER.START_SELECTION_ACTION)
    const portB = createMockPort(MESSAGE_KEYS.PROVIDER.START_SELECTION_ACTION)
    portA.abortScopeKey = `${portA.name}#1`
    portB.abortScopeKey = `${portB.name}#2`

    await handleSelectionAction(message, portA, createMockIsPortClosed(false))
    await handleSelectionAction(message, portB, createMockIsPortClosed(false))

    const registeredKeys = vi
      .mocked(setAbortController)
      .mock.calls.filter(([, controller]) => controller !== null)
      .map(([key]) => key)
    expect(registeredKeys).toEqual([`${portA.name}#1`, `${portB.name}#2`])
  })
})
