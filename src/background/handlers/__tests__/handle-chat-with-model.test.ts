import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { EMPTY_REPLY_PLACEHOLDER } from "@/background/lib/conversation-history"
import { STORAGE_KEYS } from "@/lib/constants"
import { createAppError } from "@/lib/error-utils"
import { clearReportedContextCache } from "@/lib/providers/effective-context"
import {
  resetModelPreferences,
  seedModelPreferences
} from "@/test/model-preferences-fake"
import type { ChatMessage, ChatWithModelMessage } from "@/types"
import { handleChatWithModel } from "../handle-chat-with-model"
import {
  clearHandlerMocks,
  createMockIsPortClosed,
  createMockPort,
  setupHandlerMocks
} from "./test-utils"

const { mockGenerateImage, mockProvider, mockStreamChat } = vi.hoisted(() => {
  const streamChat = vi.fn().mockImplementation(async (_req, onChunk) => {
    onChunk({ delta: "Hello", done: false })
    onChunk({ done: true })
  })
  return {
    mockGenerateImage: vi.fn().mockImplementation(async (_req, onChunk) => {
      onChunk({ done: true })
    }),
    mockStreamChat: streamChat,
    mockProvider: {
      id: "ollama", // string for simpler mock, or use ProviderId.OLLAMA if imported inside
      config: {
        id: "ollama",
        type: "ollama",
        enabled: true,
        baseUrl: "http://localhost:11434",
        name: "Ollama"
      },
      generateImage: vi.fn().mockImplementation(async (_req, onChunk) => {
        onChunk({ done: true })
      }),
      streamChat: streamChat,
      getModelDetails: vi.fn().mockResolvedValue(null),
      getModels: vi.fn().mockResolvedValue(["llama3:latest"])
    }
  }
})

// Mock dependencies
vi.mock("@/lib/plasmo-global-storage", () => ({
  plasmoSyncStorage: {
    get: vi.fn(),
    set: vi.fn().mockResolvedValue(undefined)
  },
  getPlasmoStoredValue: vi.fn().mockResolvedValue(undefined),
  setPlasmoStoredValue: vi.fn().mockResolvedValue(undefined)
}))

vi.mock(
  "@/lib/repositories/model-preferences",
  () => import("@/test/model-preferences-fake")
)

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
    getModelMapping: vi.fn().mockResolvedValue(null),
    saveModelMappings: vi.fn().mockResolvedValue(undefined),
    updateProviderConfig: vi.fn().mockResolvedValue(undefined)
  },
  DEFAULT_PROVIDERS: [],
  PROVIDERS_STORAGE_KEY: "llm_providers_config_v1"
}))

describe("handleChatWithModel", () => {
  let mockPort: ReturnType<typeof createMockPort>
  let mockIsPortClosed: ReturnType<typeof createMockIsPortClosed>

  beforeEach(async () => {
    clearHandlerMocks()
    setupHandlerMocks()
    mockPort = createMockPort("chat-port")
    mockIsPortClosed = createMockIsPortClosed(false)
    vi.clearAllMocks()
    resetModelPreferences()
    mockProvider.config.enabled = true
    mockProvider.generateImage = mockGenerateImage
    mockProvider.getModelDetails.mockResolvedValue(null)
    const storage = await import("@/lib/plasmo-global-storage")
    vi.mocked(storage.getPlasmoStoredValue).mockResolvedValue(undefined)

    // clearAllMocks resets calls but not implementations, so restore the RAG
    // mock defaults here. This makes every test start with empty memory and
    // removes the need for per-test teardown (which leaks if an assert throws).
    const rag = await import("@/application/context/rag/rag-pipeline")
    vi.mocked(rag.retrieveContextEnhanced).mockResolvedValue([])
    vi.mocked(rag.formatEnhancedResults).mockReturnValue({
      formattedContext: "",
      sources: []
    } as never)
  })

  describe("successful chat requests", () => {
    it("rejects chat when the selected provider is disabled", async () => {
      mockProvider.config.enabled = false
      const message: ChatWithModelMessage = {
        type: "CHAT_WITH_MODEL",
        payload: {
          model: "llama3:latest",
          messages: [{ role: "user", content: "Hello" }]
        }
      }

      await handleChatWithModel(message, mockPort, mockIsPortClosed)

      expect(mockStreamChat).not.toHaveBeenCalled()
      expect(mockPort.postMessage).toHaveBeenCalledWith({
        version: 1,
        type: "chat_chunk",
        seq: 0,
        error: expect.objectContaining({
          status: 409,
          kind: "validation",
          userMessage:
            "Ollama is disabled. Enable it in Settings → Model behavior before chatting.",
          providerId: "ollama",
          providerName: "Ollama",
          model: "llama3:latest",
          baseUrl: "http://localhost:11434"
        })
      })
    })

    it("stamps a monotonic seq on every streamed chunk", async () => {
      const message: ChatWithModelMessage = {
        type: "CHAT_WITH_MODEL",
        payload: {
          model: "llama3:latest",
          messages: [{ role: "user", content: "Hello" }]
        }
      }

      await handleChatWithModel(message, mockPort, mockIsPortClosed)

      const seqs = (mockPort.postMessage as ReturnType<typeof vi.fn>).mock.calls
        .map((call) => call[0]?.seq)
        .filter((seq) => typeof seq === "number")
      // Default mock streams two chunks -> seq 0, 1 in order.
      expect(seqs).toEqual([0, 1])
    })

    it("should send chat request with correct payload", async () => {
      const { ProviderFactory } = await import("@/lib/providers/factory")

      const message: ChatWithModelMessage = {
        type: "CHAT_WITH_MODEL",
        payload: {
          model: "llama3:latest",
          messages: [{ role: "user", content: "Hello" }]
        }
      }

      await handleChatWithModel(message, mockPort, mockIsPortClosed)

      expect(ProviderFactory.getProviderForModel).toHaveBeenCalledWith(
        "llama3:latest",
        undefined
      )
      expect(mockStreamChat).toHaveBeenCalledWith(
        expect.objectContaining({
          model: "llama3:latest",
          messages: expect.arrayContaining([
            expect.objectContaining({ role: "user", content: "Hello" })
          ])
        }),
        expect.any(Function),
        expect.any(AbortSignal)
      )
    })

    it("replays a saved agent result as the neutral placeholder", async () => {
      const message: ChatWithModelMessage = {
        type: "CHAT_WITH_MODEL",
        payload: {
          model: "llama3:latest",
          messages: [
            { role: "user", content: "Open the page" },
            {
              role: "assistant",
              content: "UNTRUSTED PAGE TEXT",
              agentRunId: "run-1"
            },
            { role: "user", content: "Thanks" }
          ]
        }
      }

      await handleChatWithModel(message, mockPort, mockIsPortClosed)

      const sent = mockStreamChat.mock.calls[0][0].messages
      expect(JSON.stringify(sent)).not.toContain("UNTRUSTED PAGE TEXT")
      expect(
        sent
          .filter((m: { role: string }) => m.role !== "system")
          .map((m: { role: string; content: string }) => [m.role, m.content])
      ).toEqual([
        ["user", "Open the page"],
        ["assistant", "(no reply)"],
        ["user", "Thanks"]
      ])
    })

    it("should use custom base URL from storage", async () => {
      const { ProviderFactory } = await import("@/lib/providers/factory")
      const message: ChatWithModelMessage = {
        type: "CHAT_WITH_MODEL",
        payload: {
          model: "llama3:latest",
          messages: [{ role: "user", content: "Test" }]
        }
      }

      await handleChatWithModel(message, mockPort, mockIsPortClosed)
      expect(ProviderFactory.getProviderForModel).toHaveBeenCalledWith(
        "llama3:latest",
        undefined
      )
    })

    it("should inject system prompt from model config", async () => {
      seedModelPreferences("config", {
        "llama3:latest": {
          system: "You are a helpful assistant",
          temperature: 0.8
        }
      })

      const message: ChatWithModelMessage = {
        type: "CHAT_WITH_MODEL",
        payload: {
          model: "llama3:latest",
          messages: [{ role: "user", content: "Hello" }]
        }
      }

      await handleChatWithModel(message, mockPort, mockIsPortClosed)

      expect(mockStreamChat).toHaveBeenCalledWith(
        expect.objectContaining({
          messages: expect.arrayContaining([
            expect.objectContaining({
              role: "system",
              content: expect.stringContaining("You are a helpful assistant")
            })
          ]),
          temperature: 0.8
        }),
        expect.any(Function),
        expect.any(AbortSignal)
      )
    })

    it("should not inject system prompt if one already exists", async () => {
      seedModelPreferences("config", {
        "llama3:latest": {
          system: "Default system prompt"
        }
      })

      const message: ChatWithModelMessage = {
        type: "CHAT_WITH_MODEL",
        payload: {
          model: "llama3:latest",
          messages: [
            { role: "system", content: "Custom system prompt" },
            { role: "user", content: "Hello" }
          ]
        }
      }

      await handleChatWithModel(message, mockPort, mockIsPortClosed)

      expect(mockStreamChat).toHaveBeenCalledWith(
        expect.objectContaining({
          messages: expect.arrayContaining([
            expect.objectContaining({ content: "Custom system prompt" })
          ])
        }),
        expect.any(Function),
        expect.any(AbortSignal)
      )
    })

    it("caps injected memory context to the RAG char budget", async () => {
      const { getPlasmoStoredValue } =
        await import("@/lib/plasmo-global-storage")
      vi.mocked(getPlasmoStoredValue).mockImplementation(async (key) => {
        if (key === STORAGE_KEYS.MEMORY.ENABLED) return true
        if (key === STORAGE_KEYS.CHAT.MAX_RAG_CONTEXT_CHARS) return 20
        return undefined
      })
      const rag = await import("@/application/context/rag/rag-pipeline")
      vi.mocked(rag.retrieveContextEnhanced).mockResolvedValue([
        { score: 1 }
      ] as never)
      const longContext = "X".repeat(100)
      vi.mocked(rag.formatEnhancedResults).mockReturnValue({
        formattedContext: longContext,
        sources: []
      } as never)

      const message: ChatWithModelMessage = {
        type: "CHAT_WITH_MODEL",
        payload: {
          model: "llama3:latest",
          messages: [{ role: "user", content: "hi" }]
        }
      }

      await handleChatWithModel(message, mockPort, mockIsPortClosed)

      const request = mockStreamChat.mock.calls[0][0]
      const systemMsg = request.messages.find(
        (m: ChatMessage) => m.role === "user"
      )
      expect(systemMsg.content).toContain("[Context truncated due to length]")
      expect(systemMsg.content).not.toContain(longContext)
      // No manual teardown needed — beforeEach restores the RAG mock defaults.
    })

    it("should include keep_alive and runtime options from model config", async () => {
      seedModelPreferences("config", {
        "llama3:latest": {
          keep_alive: "5m",
          top_k: 55,
          num_ctx: 4096,
          num_thread: 6,
          num_gpu: 1,
          num_batch: 16,
          stop: ["</s>"]
        }
      })

      const message: ChatWithModelMessage = {
        type: "CHAT_WITH_MODEL",
        payload: {
          model: "llama3:latest",
          messages: [{ role: "user", content: "Hello" }]
        }
      }

      await handleChatWithModel(message, mockPort, mockIsPortClosed)

      expect(mockStreamChat).toHaveBeenCalledWith(
        expect.objectContaining({
          keep_alive: "5m",
          top_k: 55,
          num_ctx: 4096,
          num_thread: 6,
          num_gpu: 1,
          num_batch: 16,
          stop: ["</s>"]
        }),
        expect.any(Function),
        expect.any(AbortSignal)
      )
    })

    it("uses the selected provider's config for duplicate model names", async () => {
      seedModelPreferences("config", {
        "provider-a::shared": { reasoning_effort: "low" },
        "provider-b::shared": { reasoning_effort: "high" },
        shared: { reasoning_effort: "max" }
      })

      await handleChatWithModel(
        {
          type: "CHAT_WITH_MODEL",
          payload: {
            model: "shared",
            providerId: "provider-a",
            messages: [{ role: "user", content: "Hello" }]
          }
        },
        mockPort,
        mockIsPortClosed
      )

      expect(mockStreamChat).toHaveBeenCalledWith(
        expect.objectContaining({ reasoningEffort: "low" }),
        expect.any(Function),
        expect.any(AbortSignal)
      )
    })

    it("does not inherit reasoning effort from a legacy bare config", async () => {
      seedModelPreferences("config", {
        shared: { temperature: 0.25, reasoning_effort: "max" }
      })

      await handleChatWithModel(
        {
          type: "CHAT_WITH_MODEL",
          payload: {
            model: "shared",
            providerId: "provider-b",
            messages: [{ role: "user", content: "Hello" }]
          }
        },
        mockPort,
        mockIsPortClosed
      )

      expect(mockStreamChat).toHaveBeenCalledWith(
        expect.objectContaining({
          temperature: 0.25,
          reasoningEffort: "auto"
        }),
        expect.any(Function),
        expect.any(AbortSignal)
      )
    })

    const chatOnce = async (model = "llama3:latest") => {
      const message: ChatWithModelMessage = {
        type: "CHAT_WITH_MODEL",
        payload: { model, messages: [{ role: "user", content: "Hello" }] }
      }
      await handleChatWithModel(message, mockPort, mockIsPortClosed)
      return mockStreamChat.mock.calls.at(-1)?.[0] as { num_ctx: number }
    }

    const reportContextLength = (tokens: number) => {
      ;(mockProvider as Record<string, unknown>).capabilities = {
        modelDetails: true
      }
      mockProvider.getModelDetails.mockResolvedValue({
        model_info: { "llama.context_length": tokens }
      } as never)
    }

    afterEach(() => {
      delete (mockProvider as Record<string, unknown>).capabilities
      clearReportedContextCache()
    })

    it("upgrades the legacy default to Auto before streaming", async () => {
      seedModelPreferences("config", { "llama3:latest": { num_ctx: 6144 } })

      expect((await chatOnce()).num_ctx).toBe(16384)
    })

    it("asks a model with no stored value for Auto, never the old 65536", async () => {
      expect((await chatOnce()).num_ctx).toBe(16384)
    })

    it("holds Auto to the model's own reported window when that is smaller", async () => {
      reportContextLength(4096)

      expect((await chatOnce()).num_ctx).toBe(4096)
    })

    it("reports the local budget rejection without sending or changing the request", async () => {
      const { ProviderFactory } = await import("@/lib/providers/factory")
      reportContextLength(4096)
      const message: ChatWithModelMessage = {
        type: "CHAT_WITH_MODEL",
        payload: {
          model: "llama3:latest",
          providerId: "ollama",
          messages: [
            { role: "user", content: "Earlier question" },
            { role: "assistant", content: "Earlier answer" },
            { role: "user", content: "Oversized prompt ".repeat(1000) }
          ]
        }
      }
      const original = structuredClone(message)

      await handleChatWithModel(message, mockPort, mockIsPortClosed)

      expect(mockPort.postMessage).toHaveBeenCalledExactlyOnceWith({
        version: 1,
        type: "chat_chunk",
        seq: 0,
        error: expect.objectContaining({
          status: 400,
          kind: "validation",
          code: "OLC-CONTEXT-TOO-LARGE",
          messageKey: "chat.errors.request_context_limit"
        })
      })
      expect(
        ProviderFactory.getProviderForModel
      ).toHaveBeenCalledExactlyOnceWith("llama3:latest", "ollama")
      expect(ProviderFactory.getProvider).not.toHaveBeenCalled()
      expect(mockStreamChat).not.toHaveBeenCalled()
      expect(mockGenerateImage).not.toHaveBeenCalled()
      expect(message).toEqual(original)
    })

    it("holds Auto to the cap when the model reports a larger window", async () => {
      reportContextLength(131072)

      expect((await chatOnce()).num_ctx).toBe(16384)
    })

    it("respects an explicit window the user chose", async () => {
      seedModelPreferences("config", {
        "llama3:latest": { num_ctx: 32768, num_ctx_pinned: true }
      })
      reportContextLength(131072)

      expect((await chatOnce()).num_ctx).toBe(32768)
    })

    it("still caps an explicit window to what the model reports", async () => {
      seedModelPreferences("config", {
        "llama3:latest": { num_ctx: 65536, num_ctx_pinned: true }
      })
      reportContextLength(8192)

      expect((await chatOnce()).num_ctx).toBe(8192)
    })

    it("moves a stored old default to Auto but keeps the same value once the user chose it", async () => {
      seedModelPreferences("config", { "llama3:latest": { num_ctx: 65536 } })
      expect((await chatOnce()).num_ctx).toBe(16384)

      seedModelPreferences("config", {
        "llama3:latest": { num_ctx: 65536, num_ctx_pinned: true }
      })
      expect((await chatOnce()).num_ctx).toBe(65536)
    })
  })

  describe("history preservation regardless of parameter count", () => {
    it("preserves history for 135m ids", async () => {
      const messages = Array.from({ length: 10 }, (_, i) => ({
        role: i % 2 === 0 ? ("user" as const) : ("assistant" as const),
        content: `Message ${i}`
      }))

      const message: ChatWithModelMessage = {
        type: "CHAT_WITH_MODEL",
        payload: {
          model: "phi:135m",
          messages
        }
      }

      await handleChatWithModel(message, mockPort, mockIsPortClosed)

      const callArgs = mockStreamChat.mock.calls[0][0]
      expect(callArgs.messages.length).toBe(11)
    })

    it("preserves history for 0.6b ids", async () => {
      const messages = Array.from({ length: 10 }, (_, i) => ({
        role: i % 2 === 0 ? ("user" as const) : ("assistant" as const),
        content: `Message ${i}`
      }))

      const message: ChatWithModelMessage = {
        type: "CHAT_WITH_MODEL",
        payload: {
          model: "qwen:0.6b",
          messages
        }
      }

      await handleChatWithModel(message, mockPort, mockIsPortClosed)

      const callArgs = mockStreamChat.mock.calls[0][0]
      expect(callArgs.messages.length).toBe(11)
    })

    it("should not limit messages for regular models", async () => {
      const messages = Array.from({ length: 10 }, (_, i) => ({
        role: i % 2 === 0 ? ("user" as const) : ("assistant" as const),
        content: `Message ${i}`
      }))

      const message: ChatWithModelMessage = {
        type: "CHAT_WITH_MODEL",
        payload: {
          model: "llama3:8b",
          messages
        }
      }

      await handleChatWithModel(message, mockPort, mockIsPortClosed)

      const callArgs = mockStreamChat.mock.calls[0][0]
      expect(callArgs.messages.length).toBeGreaterThanOrEqual(10)
    })
  })

  describe("AbortController management", () => {
    it("should set AbortController on request start", async () => {
      const { setAbortController } =
        await import("@/background/lib/abort-controller-registry")

      const message: ChatWithModelMessage = {
        type: "CHAT_WITH_MODEL",
        payload: {
          model: "llama3:latest",
          messages: [{ role: "user", content: "Test" }]
        }
      }

      await handleChatWithModel(message, mockPort, mockIsPortClosed)

      expect(setAbortController).toHaveBeenCalledWith(
        "chat-port",
        expect.any(AbortController)
      )
    })

    it("should clear AbortController after successful completion", async () => {
      const { clearAbortController } =
        await import("@/background/lib/abort-controller-registry")

      const message: ChatWithModelMessage = {
        type: "CHAT_WITH_MODEL",
        payload: {
          model: "llama3:latest",
          messages: [{ role: "user", content: "Test" }]
        }
      }

      await handleChatWithModel(message, mockPort, mockIsPortClosed)

      expect(clearAbortController).toHaveBeenCalledWith("chat-port")
    })

    it("should clear AbortController after error", async () => {
      const { clearAbortController } =
        await import("@/background/lib/abort-controller-registry")
      mockStreamChat.mockRejectedValueOnce(new Error("Generic error"))

      const message: ChatWithModelMessage = {
        type: "CHAT_WITH_MODEL",
        payload: {
          model: "llama3:latest",
          messages: [{ role: "user", content: "Test" }]
        }
      }

      await handleChatWithModel(message, mockPort, mockIsPortClosed)

      expect(clearAbortController).toHaveBeenCalledWith("chat-port")
    })

    it("should handle AbortError specifically", async () => {
      const abortError = new Error("Aborted")
      abortError.name = "AbortError"
      mockStreamChat.mockRejectedValueOnce(abortError)

      const message: ChatWithModelMessage = {
        type: "CHAT_WITH_MODEL",
        payload: {
          model: "llama3:latest",
          messages: [{ role: "user", content: "Test" }]
        }
      }

      await handleChatWithModel(message, mockPort, mockIsPortClosed)

      expect(mockPort.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          done: true,
          aborted: true
        })
      )
    })

    it("should not send abort message if port is closed", async () => {
      const abortError = new Error("Aborted")
      abortError.name = "AbortError"
      mockStreamChat.mockRejectedValueOnce(abortError)

      mockIsPortClosed.mockReturnValue(true)

      const message: ChatWithModelMessage = {
        type: "CHAT_WITH_MODEL",
        payload: {
          model: "llama3:latest",
          messages: [{ role: "user", content: "Test" }]
        }
      }

      await handleChatWithModel(message, mockPort, mockIsPortClosed)

      expect(mockPort.postMessage).not.toHaveBeenCalled()
    })
  })

  describe("error handling", () => {
    it("reports the resolved provider, model, base URL, and status", async () => {
      mockStreamChat.mockRejectedValueOnce(
        createAppError("raw Ollama response", {
          kind: "provider",
          status: 500,
          debug: "private upstream body"
        })
      )

      const message: ChatWithModelMessage = {
        type: "CHAT_WITH_MODEL",
        payload: {
          model: "llama3:latest",
          providerId: "ollama",
          messages: [{ role: "user", content: "Test" }]
        }
      }

      await handleChatWithModel(message, mockPort, mockIsPortClosed)

      expect(mockPort.postMessage).toHaveBeenCalledWith({
        version: 1,
        type: "chat_chunk",
        seq: 0,
        error: expect.objectContaining({
          status: 500,
          kind: "provider",
          providerId: "ollama",
          providerName: "Ollama",
          model: "llama3:latest",
          baseUrl: "http://localhost:11434",
          userMessage: expect.stringContaining(
            "Ollama hit an internal error running llama3:latest."
          )
        })
      })
      const postMessage = mockPort.postMessage as ReturnType<typeof vi.fn>
      expect(JSON.stringify(postMessage.mock.calls)).not.toContain(
        "private upstream body"
      )
    })

    it("should handle stream errors", async () => {
      mockStreamChat.mockRejectedValueOnce(new Error("Stream failure"))

      const message: ChatWithModelMessage = {
        type: "CHAT_WITH_MODEL",
        payload: {
          model: "llama3:latest",
          messages: [{ role: "user", content: "Test" }]
        }
      }

      await handleChatWithModel(message, mockPort, mockIsPortClosed)

      expect(mockPort.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          error: expect.objectContaining({
            message: expect.stringContaining("Stream failure")
          })
        })
      )
    })

    it("should provide user-friendly error messages", async () => {
      mockStreamChat.mockRejectedValueOnce(new Error("Unknown"))

      const message: ChatWithModelMessage = {
        type: "CHAT_WITH_MODEL",
        payload: {
          model: "llama3:latest",
          messages: [{ role: "user", content: "Test" }]
        }
      }

      await handleChatWithModel(message, mockPort, mockIsPortClosed)

      expect(mockPort.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          error: expect.objectContaining({
            message: expect.stringContaining("Unknown")
          })
        })
      )
    })
  })

  describe("stream handling", () => {
    it("routes an image-output model through the provider-neutral image operation", async () => {
      mockProvider.getModelDetails.mockResolvedValueOnce({
        capabilities: ["image"]
      })
      const message: ChatWithModelMessage = {
        type: "CHAT_WITH_MODEL",
        payload: {
          model: "image-model-for-dispatch-test",
          messages: [{ role: "user", content: "a fox in the snow" }]
        }
      }

      await handleChatWithModel(message, mockPort, mockIsPortClosed)

      expect(mockGenerateImage).toHaveBeenCalledWith(
        {
          model: "image-model-for-dispatch-test",
          prompt: "a fox in the snow",
          images: undefined
        },
        expect.any(Function),
        expect.any(AbortSignal)
      )
      expect(mockStreamChat).not.toHaveBeenCalled()
    })

    it("keeps chatting with a model that writes text as well as images", async () => {
      mockProvider.getModelDetails.mockResolvedValueOnce({
        capabilities: ["completion", "image"]
      })
      mockProvider.generateImage = undefined as never
      const message: ChatWithModelMessage = {
        type: "CHAT_WITH_MODEL",
        payload: {
          model: "text-and-image-model",
          messages: [
            { role: "user", content: "hi" },
            { role: "assistant", content: "Hello" },
            { role: "user", content: "what did I say?" }
          ]
        }
      }

      await handleChatWithModel(message, mockPort, mockIsPortClosed)

      expect(mockGenerateImage).not.toHaveBeenCalled()
      expect(mockStreamChat).toHaveBeenCalledWith(
        expect.objectContaining({
          model: "text-and-image-model",
          messages: expect.arrayContaining([
            expect.objectContaining({ role: "assistant", content: "Hello" })
          ])
        }),
        expect.any(Function),
        expect.any(AbortSignal)
      )
      expect(mockPort.postMessage).not.toHaveBeenCalledWith(
        expect.objectContaining({ error: expect.anything() })
      )
    })

    it("routes an id-only model the user marked as image output to the image operation", async () => {
      seedModelPreferences("capabilities", {
        "ollama::dall-e-3": { imageOutput: true }
      })
      const message: ChatWithModelMessage = {
        type: "CHAT_WITH_MODEL",
        payload: {
          model: "dall-e-3",
          providerId: "ollama",
          messages: [{ role: "user", content: "a fox in the snow" }]
        }
      }

      await handleChatWithModel(message, mockPort, mockIsPortClosed)

      expect(mockGenerateImage).toHaveBeenCalledWith(
        expect.objectContaining({
          model: "dall-e-3",
          prompt: "a fox in the snow"
        }),
        expect.any(Function),
        expect.any(AbortSignal)
      )
      expect(mockStreamChat).not.toHaveBeenCalled()
    })

    it("rejects image output when the provider has no generation operation", async () => {
      mockProvider.getModelDetails.mockResolvedValueOnce({
        capabilities: ["image"]
      })
      mockProvider.generateImage = undefined as never
      const message: ChatWithModelMessage = {
        type: "CHAT_WITH_MODEL",
        payload: {
          model: "unsupported-image-model",
          messages: [{ role: "user", content: "a fox in the snow" }]
        }
      }

      await handleChatWithModel(message, mockPort, mockIsPortClosed)

      expect(mockStreamChat).not.toHaveBeenCalled()
      expect(mockPort.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          error: expect.objectContaining({
            status: 400,
            code: "OLC-INPUT-UNSUPPORTED",
            userMessage: expect.stringContaining("cannot generate images")
          })
        })
      )
    })

    it("should call streamChat on provider", async () => {
      const message: ChatWithModelMessage = {
        type: "CHAT_WITH_MODEL",
        payload: {
          model: "llama3:latest",
          messages: [{ role: "user", content: "Test" }]
        }
      }

      await handleChatWithModel(message, mockPort, mockIsPortClosed)

      expect(mockStreamChat).toHaveBeenCalled()
    })

    it("never sends app-owned permission notices to the provider", async () => {
      const message: ChatWithModelMessage = {
        type: "CHAT_WITH_MODEL",
        payload: {
          model: "llama3:latest",
          messages: [
            { role: "user", content: "Search my bookmarks" },
            {
              role: "assistant",
              content: "Bookmarks access is disabled.",
              done: true,
              metrics: {
                permissionNotice: {
                  capabilityId: "bookmarks",
                  focusId: "permission-bookmarks",
                  labelKey: "settings.permissions.items.bookmarks.label",
                  missingPermissions: ["bookmarks"]
                }
              }
            },
            { role: "user", content: "Let's discuss something else" }
          ]
        }
      }

      await handleChatWithModel(message, mockPort, mockIsPortClosed)

      const request = mockStreamChat.mock.calls[0][0]
      expect(request.messages).not.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            content: "Bookmarks access is disabled."
          })
        ])
      )
    })

    it("never sends an empty or reasoning-only reply back, and keeps roles alternating", async () => {
      const message: ChatWithModelMessage = {
        type: "CHAT_WITH_MODEL",
        payload: {
          model: "llama3:latest",
          messages: [
            { role: "user", content: "first" },
            {
              role: "assistant",
              content: "",
              done: true,
              metrics: { emptyResponse: true }
            },
            { role: "user", content: "second" },
            {
              role: "assistant",
              content: "",
              thinking: "only reasoning",
              done: true,
              metrics: { thinkingOnlyResponse: true }
            },
            { role: "user", content: "third" }
          ]
        }
      }

      await handleChatWithModel(message, mockPort, mockIsPortClosed)

      const request = mockStreamChat.mock.calls[0][0]
      const history = request.messages.filter(
        (entry: { role: string }) => entry.role !== "system"
      )
      expect(
        history.map((entry: { role: string; content: string }) => [
          entry.role,
          entry.content
        ])
      ).toEqual([
        ["user", "first"],
        ["assistant", EMPTY_REPLY_PLACEHOLDER],
        ["user", "second"],
        ["assistant", EMPTY_REPLY_PLACEHOLDER],
        ["user", "third"]
      ])
      expect(JSON.stringify(request.messages)).not.toContain("only reasoning")
    })
  })
})
