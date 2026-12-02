import { beforeEach, describe, expect, it, vi } from "vitest"
import { STORAGE_KEYS } from "@/lib/constants"
import { resetModelPreferences } from "@/test/model-preferences-fake"
import type { ChatWithModelMessage } from "@/types"
import { handleChatWithModel } from "../handle-chat-with-model"
import {
  clearHandlerMocks,
  createMockIsPortClosed,
  createMockPort,
  setupHandlerMocks
} from "./test-utils"

const { mockProvider, mockStreamChat } = vi.hoisted(() => {
  const streamChat = vi.fn().mockImplementation(async (_req, onChunk) => {
    onChunk({ delta: "I am an AI.", done: false })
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
      streamChat: streamChat,
      getModels: vi.fn()
    }
  }
})

const { mockHasRetrievalTool } = vi.hoisted(() => ({
  mockHasRetrievalTool: vi.fn(() => false)
}))

// Mock dependencies
vi.mock("@/background/lib/retrieval-tools", () => ({
  hasRetrievalTool: () => mockHasRetrievalTool(),
  RETRIEVAL_TOOL_NAMES: new Set(["rag_search", "file_search"])
}))

vi.mock("@/lib/repositories/chat-history", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/repositories/chat-history")>()),
  getContextOverrides: vi.fn().mockResolvedValue({})
}))

vi.mock(
  "@/lib/repositories/model-preferences",
  () => import("@/test/model-preferences-fake")
)
vi.mock("@/lib/plasmo-global-storage", () => ({
  plasmoSyncStorage: {
    get: vi.fn(),
    set: vi.fn().mockResolvedValue(undefined)
  },
  getPlasmoStoredValue: vi.fn().mockResolvedValue(undefined),
  setPlasmoStoredValue: vi.fn().mockResolvedValue(undefined)
}))

vi.mock("@/background/lib/abort-controller-registry", () => ({
  setAbortController: vi.fn(),
  clearAbortController: vi.fn()
}))

vi.mock("@/application/context/rag/rag-pipeline", () => ({
  retrieveContextEnhanced: vi.fn().mockResolvedValue([]),
  formatEnhancedResults: vi
    .fn()
    .mockReturnValue({ formattedContext: "", sources: [] })
}))

vi.mock("@/lib/providers/factory", () => ({
  ProviderFactory: {
    getProviderForModel: vi.fn().mockResolvedValue(mockProvider),
    getProvider: vi.fn().mockResolvedValue(mockProvider)
  }
}))

vi.mock("@/lib/providers/manager", () => ({
  ProviderManager: {
    getProviders: vi.fn().mockResolvedValue([mockProvider.config]),
    getProviderConfig: vi.fn().mockResolvedValue(mockProvider.config),
    getModelMapping: vi.fn().mockResolvedValue(null)
  },
  DEFAULT_PROVIDERS: []
}))

describe("handleChatWithModel - Contextual Memory", () => {
  let mockPort: ReturnType<typeof createMockPort>
  let mockIsPortClosed: ReturnType<typeof createMockIsPortClosed>

  beforeEach(() => {
    clearHandlerMocks()
    setupHandlerMocks()
    mockPort = createMockPort("chat-port")
    mockIsPortClosed = createMockIsPortClosed(false)
    vi.clearAllMocks()
    resetModelPreferences()
    mockHasRetrievalTool.mockReturnValue(false)
  })

  it("warns and continues chat when memory retrieval is unavailable", async () => {
    const { getPlasmoStoredValue } = await import("@/lib/plasmo-global-storage")
    vi.mocked(getPlasmoStoredValue).mockImplementation(async (key) =>
      key === STORAGE_KEYS.MEMORY.ENABLED ? true : undefined
    )
    const { retrieveContextEnhanced } =
      await import("@/application/context/rag/rag-pipeline")
    vi.mocked(retrieveContextEnhanced).mockRejectedValueOnce(
      new Error("Query embedding failed")
    )
    await handleChatWithModel(
      {
        type: "CHAT_WITH_MODEL",
        payload: {
          model: "llama3:latest",
          messages: [{ role: "user", content: "Hello" }]
        }
      },
      mockPort,
      mockIsPortClosed
    )
    expect(mockPort.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "context_warning",
        payload: expect.objectContaining({
          descriptionKey: "chat.errors.context_retrieval_warning_description"
        })
      })
    )
    expect(mockStreamChat).toHaveBeenCalled()
  })

  it("should inject context when memory is enabled", async () => {
    const { getPlasmoStoredValue } = await import("@/lib/plasmo-global-storage")
    const { retrieveContextEnhanced, formatEnhancedResults } =
      await import("@/application/context/rag/rag-pipeline")

    // Mock Memory Enabled
    vi.mocked(getPlasmoStoredValue).mockImplementation(async (key) => {
      if (key === STORAGE_KEYS.MEMORY.ENABLED) return true
      return undefined
    })

    // Mock Context Retrieval
    vi.mocked(retrieveContextEnhanced).mockResolvedValue([
      { document: { content: "User likes pizza", metadata: {} }, score: 0.9 },
      {
        document: { content: "User lives in New York", metadata: {} },
        score: 0.8
      }
    ] as any)
    vi.mocked(formatEnhancedResults).mockReturnValue({
      formattedContext: "- User likes pizza\n- User lives in New York",
      sources: []
    } as any)

    const message: ChatWithModelMessage = {
      type: "CHAT_WITH_MODEL",
      payload: {
        model: "llama3:latest",
        messages: [{ role: "user", content: "What do I like?" }],
        sessionId: "session-123"
      }
    }

    await handleChatWithModel(message, mockPort, mockIsPortClosed)

    expect(retrieveContextEnhanced).toHaveBeenCalledWith(
      "What do I like?",
      expect.objectContaining({ type: "chat" })
    )

    expect(mockStreamChat).toHaveBeenCalledWith(
      expect.objectContaining({
        messages: expect.arrayContaining([
          expect.objectContaining({
            role: "user",
            content: expect.stringContaining(
              "context from previous conversations"
            )
          })
        ])
      }),
      expect.any(Function),
      expect.any(AbortSignal)
    )
  })

  it("should NOT retrieve memory when the client already prepared context", async () => {
    const { getPlasmoStoredValue } = await import("@/lib/plasmo-global-storage")
    const { retrieveContextEnhanced } =
      await import("@/application/context/rag/rag-pipeline")

    // Memory enabled, but the UI already built page/file/memory context for
    // this turn — the background must not run a second memory retrieval.
    vi.mocked(getPlasmoStoredValue).mockImplementation(async (key) => {
      if (key === STORAGE_KEYS.MEMORY.ENABLED) return true
      return undefined
    })

    const message: ChatWithModelMessage = {
      type: "CHAT_WITH_MODEL",
      payload: {
        model: "llama3:latest",
        messages: [{ role: "user", content: "What do I like?" }],
        sessionId: "session-123",
        clientContextPrepared: true
      }
    }

    await handleChatWithModel(message, mockPort, mockIsPortClosed)

    expect(retrieveContextEnhanced).not.toHaveBeenCalled()

    expect(mockStreamChat).toHaveBeenCalledWith(
      expect.objectContaining({
        messages: expect.not.arrayContaining([
          expect.objectContaining({
            content: expect.stringContaining(
              "context from previous conversations"
            )
          })
        ])
      }),
      expect.any(Function),
      expect.any(AbortSignal)
    )
  })

  it("should NOT inject memory on a regenerate turn when retrieval tools are active", async () => {
    const { getPlasmoStoredValue } = await import("@/lib/plasmo-global-storage")
    const { retrieveContextEnhanced } =
      await import("@/application/context/rag/rag-pipeline")

    // Memory enabled, regenerate path (clientContextPrepared unset), but the
    // model has rag_search/file_search this turn — it pulls memory itself, so
    // the background must not also inject it into the system prompt.
    vi.mocked(getPlasmoStoredValue).mockImplementation(async (key) => {
      if (key === STORAGE_KEYS.MEMORY.ENABLED) return true
      return undefined
    })
    mockHasRetrievalTool.mockReturnValue(true)

    const message: ChatWithModelMessage = {
      type: "CHAT_WITH_MODEL",
      payload: {
        model: "llama3:latest",
        messages: [{ role: "user", content: "What do I like?" }],
        sessionId: "session-123"
      }
    }

    await handleChatWithModel(message, mockPort, mockIsPortClosed)

    expect(retrieveContextEnhanced).not.toHaveBeenCalled()
    expect(mockStreamChat).toHaveBeenCalledWith(
      expect.objectContaining({
        messages: expect.not.arrayContaining([
          expect.objectContaining({
            content: expect.stringContaining(
              "context from previous conversations"
            )
          })
        ])
      }),
      expect.any(Function),
      expect.any(AbortSignal)
    )
  })

  it("should NOT inject context when memory is disabled", async () => {
    const { getPlasmoStoredValue } = await import("@/lib/plasmo-global-storage")
    const { retrieveContextEnhanced } =
      await import("@/application/context/rag/rag-pipeline")

    // Mock Memory Disabled
    vi.mocked(getPlasmoStoredValue).mockImplementation(async (key) => {
      if (key === STORAGE_KEYS.MEMORY.ENABLED) return false
      return undefined
    })

    const message: ChatWithModelMessage = {
      type: "CHAT_WITH_MODEL",
      payload: {
        model: "llama3:latest",
        messages: [{ role: "user", content: "What do I like?" }],
        sessionId: "session-123"
      }
    }

    await handleChatWithModel(message, mockPort, mockIsPortClosed)

    expect(retrieveContextEnhanced).not.toHaveBeenCalled()

    expect(mockStreamChat).toHaveBeenCalledWith(
      expect.objectContaining({
        messages: expect.not.arrayContaining([
          expect.objectContaining({
            content: expect.stringContaining(
              "context from previous conversations"
            )
          })
        ])
      }),
      expect.any(Function),
      expect.any(AbortSignal)
    )
  })
})
