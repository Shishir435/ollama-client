import { act, renderHook, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { browser } from "@/lib/browser-api"
import { PROVIDER_MESSAGE_KEYS } from "@/lib/constants/keys"
import { logger } from "@/lib/logger"
import type { UseChatStreamProps } from "../use-chat-stream"
import { useChatStream } from "../use-chat-stream"

const mockToast = vi.hoisted(() => vi.fn())

// Mock browser API
vi.mock("@/lib/browser-api", () => ({
  browser: {
    runtime: {
      connect: vi.fn()
    }
  }
}))

vi.mock("@/lib/logger", () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn()
  }
}))

vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: mockToast })
}))

describe("useChatStream", () => {
  let mockPort: any
  let setMessages: UseChatStreamProps["setMessages"]
  let setIsLoading: UseChatStreamProps["setIsLoading"]
  let setIsStreaming: UseChatStreamProps["setIsStreaming"]

  beforeEach(() => {
    // Reset mocks
    vi.clearAllMocks()

    // Create mock port
    mockPort = {
      postMessage: vi.fn(),
      onMessage: {
        addListener: vi.fn(),
        removeListener: vi.fn()
      },
      onDisconnect: {
        addListener: vi.fn(),
        removeListener: vi.fn()
      },
      disconnect: vi.fn()
    }

    vi.mocked(browser.runtime.connect).mockReturnValue(mockPort)

    // Create mock setter functions
    setMessages = vi.fn() as UseChatStreamProps["setMessages"]
    setIsLoading = vi.fn() as UseChatStreamProps["setIsLoading"]
    setIsStreaming = vi.fn() as UseChatStreamProps["setIsStreaming"]
  })

  it("should initialize streaming correctly", () => {
    const { result } = renderHook(() =>
      useChatStream({
        setMessages,
        setIsLoading,
        setIsStreaming
      })
    )

    expect(result.current).toHaveProperty("startStream")
    expect(result.current).toHaveProperty("stopStream")
  })

  it("should start stream and set loading state", () => {
    const { result } = renderHook(() =>
      useChatStream({
        setMessages,
        setIsLoading,
        setIsStreaming
      })
    )

    const messages = [{ role: "user" as const, content: "Hello" }]

    act(() => {
      result.current.startStream({ model: "llama2", messages })
    })

    expect(browser.runtime.connect).toHaveBeenCalledWith({
      name: PROVIDER_MESSAGE_KEYS.STREAM_RESPONSE
    })
    expect(setIsLoading).toHaveBeenCalledWith(true)
    expect(setIsStreaming).toHaveBeenCalledWith(false)
  })

  it("keeps one active stream when start is called twice", () => {
    const { result } = renderHook(() =>
      useChatStream({ setMessages, setIsLoading, setIsStreaming })
    )
    const messages = [{ role: "user" as const, content: "Hello" }]

    act(() => {
      result.current.startStream({ model: "llama2", messages })
      result.current.startStream({ model: "llama3", messages })
    })

    expect(browser.runtime.connect).toHaveBeenCalledOnce()
    expect(mockPort.postMessage).toHaveBeenCalledOnce()
    expect(logger.warn).toHaveBeenCalledWith(
      "Ignored stream start while another request is active",
      "useChatStream",
      expect.objectContaining({ requestId: expect.any(String) })
    )
  })

  it("reserves ownership before asynchronous submission work", () => {
    const { result } = renderHook(() =>
      useChatStream({ setMessages, setIsLoading, setIsStreaming })
    )
    const messages = [{ role: "user" as const, content: "Hello" }]

    const firstClaim = result.current.claimStream()
    const concurrentClaim = result.current.claimStream()

    expect(firstClaim).not.toBeNull()
    expect(concurrentClaim).toBeNull()

    let started = false
    act(() => {
      started = result.current.startStream(
        { model: "llama2", messages },
        firstClaim ?? undefined
      )
    })

    expect(started).toBe(true)
    expect(browser.runtime.connect).toHaveBeenCalledOnce()
    expect(mockPort.postMessage).toHaveBeenCalledOnce()
  })

  it("submits durable turns as one background-owned command", () => {
    const { result } = renderHook(() =>
      useChatStream({ setMessages, setIsLoading, setIsStreaming })
    )
    const durableTurn = {
      submission: {
        id: "turn-1",
        sessionId: "session-1",
        mode: "new" as const,
        model: "llama2",
        request: {
          version: 1 as const,
          context: {
            rawInput: "Hello",
            messages: [],
            hasTabContext: false,
            contextText: "",
            tabDocuments: [],
            memoryEnabled: false,
            maxTabContextChars: 1000,
            maxRagContextChars: 1000,
            groundedOnlyMode: false,
            selectedModel: "llama2",
            selectedModelRef: null
          },
          userMessage: { role: "user" as const, content: "Hello" }
        },
        createdAt: 1
      },
      userMessageId: 1,
      assistantMessageId: 2
    }

    act(() => {
      result.current.startStream({
        model: "llama2",
        messages: [{ role: "user", content: "Hello" }],
        durableTurn
      })
    })

    expect(mockPort.postMessage).toHaveBeenCalledWith({
      version: 1,
      type: PROVIDER_MESSAGE_KEYS.START_TURN,
      payload: {
        start: {
          submission: durableTurn.submission,
          userMessageId: 1
        },
        assistantMessageId: 2
      }
    })
  })

  it("should handle streaming chunks", () => {
    vi.useFakeTimers()
    const { result } = renderHook(() =>
      useChatStream({
        setMessages,
        setIsLoading,
        setIsStreaming
      })
    )

    const messages = [{ role: "user" as const, content: "Hello" }]

    act(() => {
      result.current.startStream({ model: "llama2", messages })
    })

    // Get the message listener
    const listener = mockPort.onMessage.addListener.mock.calls[0][0]

    // Simulate first chunk
    act(() => {
      listener({ delta: "Hello" })
    })

    expect(setIsStreaming).toHaveBeenCalledWith(true)
    expect(setMessages).toHaveBeenCalled()

    // Simulate second chunk
    act(() => {
      listener({ delta: " world" })
    })

    /** Initial + first chunk now; the second is drawn with its interval. */
    expect(setMessages).toHaveBeenCalledTimes(2)
    act(() => {
      vi.advanceTimersByTime(50)
    })
    expect(setMessages).toHaveBeenCalledTimes(3)
    vi.useRealTimers()
  })

  it("drops duplicate and out-of-order sequenced chunks", () => {
    vi.useFakeTimers()
    const { result } = renderHook(() =>
      useChatStream({
        setMessages,
        setIsLoading,
        setIsStreaming
      })
    )

    act(() => {
      result.current.startStream({
        model: "llama2",
        messages: [{ role: "user" as const, content: "Hello" }]
      })
    })

    const listener = mockPort.onMessage.addListener.mock.calls[0][0]
    ;(setMessages as ReturnType<typeof vi.fn>).mockClear()

    act(() => {
      listener({ seq: 0, delta: "Hello" })
      listener({ seq: 1, delta: " world" })
      listener({ seq: 1, delta: " DUP" }) // duplicate seq — dropped
      listener({ seq: 0, delta: " STALE" }) // out-of-order — dropped
    })

    act(() => {
      vi.advanceTimersByTime(50)
    })
    vi.useRealTimers()

    // Only the two in-order chunks were applied.
    expect(setMessages).toHaveBeenCalledTimes(2)
    expect(setMessages).toHaveBeenLastCalledWith([
      expect.anything(),
      expect.objectContaining({ content: "Hello world" })
    ])
  })

  it("accepts raw provider thinking chunks if normalization is bypassed", () => {
    const { result } = renderHook(() =>
      useChatStream({
        setMessages,
        setIsLoading,
        setIsStreaming
      })
    )

    const messages = [{ role: "user" as const, content: "Hello" }]

    act(() => {
      result.current.startStream({ model: "llama2", messages })
    })

    const listener = mockPort.onMessage.addListener.mock.calls[0][0]

    act(() => {
      listener({
        message: {
          role: "assistant",
          content: "",
          thinking: "raw thought"
        },
        done: false
      })
    })

    const latestMessages = vi.mocked(setMessages).mock.calls.at(-1)?.[0]
    expect(latestMessages?.at(-1)).toMatchObject({
      content: "",
      thinking: "raw thought"
    })
  })

  it("should handle stream completion", async () => {
    const { result } = renderHook(() =>
      useChatStream({
        setMessages,
        setIsLoading,
        setIsStreaming
      })
    )

    const messages = [{ role: "user" as const, content: "Hello" }]

    act(() => {
      result.current.startStream({
        model: "llama2",
        messages
      })
    })

    const listener = mockPort.onMessage.addListener.mock.calls[0][0]

    act(() => {
      listener({ delta: "Response" })
      listener({ done: true, metrics: { total_duration: 1000 } })
    })

    expect(setIsLoading).toHaveBeenCalledWith(false)
    expect(setIsStreaming).toHaveBeenCalledWith(false)
    expect(mockPort.disconnect).toHaveBeenCalled()
  })

  it("reports success only after final message persistence resolves", async () => {
    let resolvePersistence: (() => void) | undefined
    const persistence = new Promise<void>((resolve) => {
      resolvePersistence = resolve
    })
    const onSuccessfulResponse = vi.fn()
    setMessages = vi.fn((messages) =>
      messages.at(-1)?.done ? persistence : undefined
    )
    const { result } = renderHook(() =>
      useChatStream({
        setMessages,
        setIsLoading,
        setIsStreaming,
        onSuccessfulResponse
      })
    )
    act(() => {
      result.current.startStream({
        model: "llama2",
        messages: [{ role: "user", content: "Hello" }]
      })
    })
    const listener = mockPort.onMessage.addListener.mock.calls[0][0]

    act(() => listener({ delta: "Response" }))
    act(() => listener({ done: true }))
    expect(onSuccessfulResponse).not.toHaveBeenCalled()

    resolvePersistence?.()
    await waitFor(() => expect(onSuccessfulResponse).toHaveBeenCalledOnce())
  })

  it("does not report provider errors as successful responses", () => {
    const onSuccessfulResponse = vi.fn()
    const { result } = renderHook(() =>
      useChatStream({
        setMessages,
        setIsLoading,
        setIsStreaming,
        onSuccessfulResponse
      })
    )
    act(() => {
      result.current.startStream({
        model: "llama2",
        messages: [{ role: "user", content: "Hello" }]
      })
    })
    const listener = mockPort.onMessage.addListener.mock.calls[0][0]
    act(() => listener({ error: { status: 500, message: "failed" } }))

    expect(onSuccessfulResponse).not.toHaveBeenCalled()
  })

  it("keeps opaque replay state separate on the assistant message", () => {
    const { result } = renderHook(() =>
      useChatStream({ setMessages, setIsLoading, setIsStreaming })
    )
    act(() => {
      result.current.startStream({
        model: "remote-model",
        messages: [{ role: "user", content: "Hello" }]
      })
    })
    const listener = mockPort.onMessage.addListener.mock.calls[0][0]
    const replayArtifact = {
      version: 1,
      wire: "openai",
      providerId: "openrouter",
      model: "remote-model",
      blocks: [{ type: "reasoning.encrypted", data: "opaque" }]
    }

    act(() => {
      listener({ delta: "Answer" })
      listener({ done: true, replayArtifact })
    })

    const latestMessages = vi.mocked(setMessages).mock.calls.at(-1)?.[0]
    expect(latestMessages?.at(-1)).toMatchObject({
      content: "Answer",
      replayArtifact
    })
  })

  it("flags a turn that finished without any answer and leaves its content empty", () => {
    // The provider reported success with nothing in it — the shape behind
    // "connected, model loaded, says nothing back". The flag is what the
    // bubble explains it from; copy in `content` would vanish on reload.
    const { result } = renderHook(() =>
      useChatStream({ setMessages, setIsLoading, setIsStreaming })
    )

    act(() => {
      result.current.startStream({
        model: "llama2",
        messages: [{ role: "user" as const, content: "hi" }]
      })
    })

    const listener = mockPort.onMessage.addListener.mock.calls[0][0]
    act(() => {
      listener({ done: true })
    })

    const finalMessages = vi.mocked(setMessages).mock.calls.at(-1)?.[0]
    expect(finalMessages?.at(-1)).toMatchObject({
      role: "assistant",
      content: "",
      metrics: { emptyResponse: true },
      done: true
    })
  })

  it("flags a thinking-only turn and keeps its reasoning", () => {
    const { result } = renderHook(() =>
      useChatStream({
        setMessages,
        setIsLoading,
        setIsStreaming
      })
    )

    const messages = [{ role: "user" as const, content: "what is this?" }]

    act(() => {
      result.current.startStream({ model: "llama2", messages })
    })

    const listener = mockPort.onMessage.addListener.mock.calls[0][0]

    act(() => {
      listener({ thinkingDelta: "This is the answer." })
      listener({ done: true })
    })

    const finalMessages = vi.mocked(setMessages).mock.calls.at(-1)?.[0]
    expect(finalMessages?.at(-1)).toMatchObject({
      role: "assistant",
      content: "",
      thinking: "This is the answer.",
      metrics: {
        thinkingOnlyResponse: true
      },
      done: true
    })
  })

  it("uses thinking as visible content when a tool-backed turn returns only thinking", () => {
    const { result } = renderHook(() =>
      useChatStream({
        setMessages,
        setIsLoading,
        setIsStreaming
      })
    )

    const messages = [{ role: "user" as const, content: "who is current PM?" }]

    act(() => {
      result.current.startStream({ model: "llama2", messages })
    })

    const listener = mockPort.onMessage.addListener.mock.calls[0][0]

    act(() => {
      listener({
        toolRuns: [
          {
            toolId: "web_search",
            label: "web_search",
            status: "done",
            startedAt: 1
          }
        ]
      })
      listener({ thinkingDelta: "The current answer is from web results." })
      listener({ done: true })
    })

    const finalMessages = vi.mocked(setMessages).mock.calls.at(-1)?.[0]
    expect(finalMessages?.at(-1)).toMatchObject({
      role: "assistant",
      content: "The current answer is from web results.",
      thinking: "The current answer is from web results.",
      metrics: {
        thinkingOnlyResponse: true,
        toolRuns: [
          expect.objectContaining({
            toolId: "web_search",
            status: "done"
          })
        ]
      },
      done: true
    })
  })

  it("should handle stream errors", () => {
    const { result } = renderHook(() =>
      useChatStream({
        setMessages,
        setIsLoading,
        setIsStreaming
      })
    )

    const messages = [{ role: "user" as const, content: "Hello" }]

    act(() => {
      result.current.startStream({ model: "llama2", messages })
    })

    const listener = mockPort.onMessage.addListener.mock.calls[0][0]

    act(() => {
      listener({
        error: { status: 500, message: "Internal server error" }
      })
    })

    expect(setIsLoading).toHaveBeenCalledWith(false)
    expect(setIsStreaming).toHaveBeenCalledWith(false)
    expect(mockPort.disconnect).toHaveBeenCalled()
  })

  it("preserves the generated assistant id on stream errors", () => {
    const { result } = renderHook(() =>
      useChatStream({
        setMessages,
        setIsLoading,
        setIsStreaming
      })
    )

    const messages = [{ role: "user" as const, content: "Hello" }]
    const generatedMessage = {
      id: 42,
      role: "assistant" as const,
      content: "",
      model: "llama2"
    }

    act(() => {
      result.current.startStream({
        model: "llama2",
        messages,
        generatedMessage
      })
    })

    const listener = mockPort.onMessage.addListener.mock.calls[0][0]

    act(() => {
      listener({
        error: { status: 500, message: "Internal server error" }
      })
    })

    const finalMessages = vi.mocked(setMessages).mock.calls.at(-1)?.[0]
    expect(finalMessages?.at(-1)).toMatchObject({
      id: 42,
      role: "assistant",
      done: true
    })
  })

  it("marks the final assistant message with error metadata for retry", () => {
    const { result } = renderHook(() =>
      useChatStream({
        setMessages,
        setIsLoading,
        setIsStreaming
      })
    )

    act(() => {
      result.current.startStream({
        model: "llama2",
        messages: [{ role: "user" as const, content: "Hello" }]
      })
    })

    const listener = mockPort.onMessage.addListener.mock.calls[0][0]

    act(() => {
      listener({
        error: {
          status: 503,
          message: "connection refused",
          kind: "provider",
          retryable: true
        }
      })
    })

    const finalMessages = vi.mocked(setMessages).mock.calls.at(-1)?.[0]
    expect(finalMessages?.at(-1)).toMatchObject({
      role: "assistant",
      done: true,
      error: { status: 503, retryable: true }
    })
  })

  it("should show typed provider errors with guidance", () => {
    const { result } = renderHook(() =>
      useChatStream({
        setMessages,
        setIsLoading,
        setIsStreaming
      })
    )

    const messages = [{ role: "user" as const, content: "Hello" }]

    act(() => {
      result.current.startStream({ model: "llama2", messages })
    })

    const listener = mockPort.onMessage.addListener.mock.calls[0][0]

    act(() => {
      listener({
        error: {
          status: 500,
          kind: "provider",
          message: "Provider failed",
          retryable: true
        }
      })
    })

    // The bubble carries the failure and its actions; a toast would repeat it.
    expect(mockToast).not.toHaveBeenCalled()
    const lastMessages = vi.mocked(setMessages).mock.calls.at(-1)?.[0]
    expect(lastMessages?.at(-1)?.content).toContain("internal error")
    expect(lastMessages?.at(-1)?.content).not.toContain("HTTP 500")
  })

  it("hints at memory when a local server fails soon after the request began", () => {
    const { result } = renderHook(() =>
      useChatStream({ setMessages, setIsLoading, setIsStreaming })
    )
    act(() => {
      result.current.startStream({
        model: "llama3.2",
        providerId: "ollama",
        messages: [{ role: "user" as const, content: "Hello" }]
      })
    })
    const listener = mockPort.onMessage.addListener.mock.calls[0][0]
    act(() => {
      listener({
        error: {
          status: 500,
          kind: "provider",
          code: "OLC-PROVIDER-HTTP",
          phase: "response",
          durationMs: 1_200,
          messageKey: "chat.errors.provider_server_error",
          providerId: "ollama",
          providerName: "Ollama",
          message: "Ollama Error (500)"
        }
      })
    })

    const lastMessages = vi.mocked(setMessages).mock.calls.at(-1)?.[0]
    expect(lastMessages?.at(-1)?.content).toBe(
      "chat.errors.provider_server_error_quick"
    )
  })

  it("keeps a quick 503 on the plain copy, since only a 500 suggests memory", () => {
    const { result } = renderHook(() =>
      useChatStream({ setMessages, setIsLoading, setIsStreaming })
    )
    act(() => {
      result.current.startStream({
        model: "llama3.2",
        providerId: "ollama",
        messages: [{ role: "user" as const, content: "Hello" }]
      })
    })
    const listener = mockPort.onMessage.addListener.mock.calls[0][0]
    act(() => {
      listener({
        error: {
          status: 503,
          kind: "provider",
          code: "OLC-PROVIDER-HTTP",
          phase: "response",
          durationMs: 1_200,
          messageKey: "chat.errors.provider_server_error",
          message: "Ollama Error (503)"
        }
      })
    })

    const lastMessages = vi.mocked(setMessages).mock.calls.at(-1)?.[0]
    expect(lastMessages?.at(-1)?.content).toBe(
      "chat.errors.provider_server_error"
    )
  })

  it("keeps a slow server error on the plain copy", () => {
    const { result } = renderHook(() =>
      useChatStream({ setMessages, setIsLoading, setIsStreaming })
    )
    act(() => {
      result.current.startStream({
        model: "llama3.2",
        providerId: "ollama",
        messages: [{ role: "user" as const, content: "Hello" }]
      })
    })
    const listener = mockPort.onMessage.addListener.mock.calls[0][0]
    act(() => {
      listener({
        error: {
          status: 500,
          kind: "provider",
          code: "OLC-PROVIDER-HTTP",
          phase: "response",
          durationMs: 90_000,
          messageKey: "chat.errors.provider_server_error",
          message: "Ollama Error (500)"
        }
      })
    })

    const lastMessages = vi.mocked(setMessages).mock.calls.at(-1)?.[0]
    expect(lastMessages?.at(-1)?.content).toBe(
      "chat.errors.provider_server_error"
    )
  })

  it("keeps the text already streamed when the response then fails", () => {
    const { result } = renderHook(() =>
      useChatStream({ setMessages, setIsLoading, setIsStreaming })
    )
    act(() => {
      result.current.startStream({
        model: "llama2",
        messages: [{ role: "user" as const, content: "Hello" }]
      })
    })
    const listener = mockPort.onMessage.addListener.mock.calls[0][0]
    act(() => {
      listener({ seq: 1, delta: "The first half" })
    })
    act(() => {
      listener({
        error: {
          status: 0,
          kind: "network",
          message: "stream dropped"
        }
      })
    })

    const last = vi.mocked(setMessages).mock.calls.at(-1)?.[0]?.at(-1)
    expect(last?.content).toBe("The first half")
    expect(last?.error?.userMessage).toBeTruthy()
    expect(last?.error?.userMessage).not.toBe("The first half")
  })

  it("fills provider and model into a keyed provider failure", () => {
    const { result } = renderHook(() =>
      useChatStream({ setMessages, setIsLoading, setIsStreaming })
    )
    act(() => {
      result.current.startStream({
        model: "glm-5.3:cloud",
        providerId: "ollama",
        messages: [{ role: "user" as const, content: "Hello" }]
      })
    })
    const listener = mockPort.onMessage.addListener.mock.calls[0][0]
    act(() => {
      listener({
        error: {
          status: 0,
          kind: "provider",
          code: "OLC-PROVIDER-UNREACHABLE",
          messageKey: "chat.errors.ollama_cloud_signin",
          providerId: "ollama",
          providerName: "Ollama",
          message: "fetch failed"
        }
      })
    })

    expect(mockToast).not.toHaveBeenCalled()
    const lastMessages = vi.mocked(setMessages).mock.calls.at(-1)?.[0]
    expect(lastMessages?.at(-1)?.content).toBe(
      "chat.errors.ollama_cloud_signin"
    )
  })

  it("names the selected provider and hides the issue URL behind an action", () => {
    const { result } = renderHook(() =>
      useChatStream({ setMessages, setIsLoading, setIsStreaming })
    )
    const messages = [{ role: "user" as const, content: "Hello" }]

    act(() => {
      result.current.startStream({
        model: "gemma.gguf",
        providerId: "llamacpp",
        messages
      })
    })
    const listener = mockPort.onMessage.addListener.mock.calls[0][0]

    act(() => {
      listener({
        error: {
          status: 500,
          kind: "provider",
          providerId: "llamacpp",
          providerName: "llama.cpp",
          model: "gemma.gguf",
          baseUrl: "http://localhost:8000/v1",
          message: "raw failure",
          userMessage:
            'llama.cpp at http://localhost:8000/v1 returned HTTP 500 while generating a response with model "gemma.gguf".',
          retryable: true
        }
      })
    })

    expect(mockToast).not.toHaveBeenCalled()
    const lastMessages = vi.mocked(setMessages).mock.calls.at(-1)?.[0]
    expect(lastMessages?.at(-1)?.content).not.toContain("[Open a new issue](")
    expect(lastMessages?.at(-1)?.content).toContain("llama.cpp")
    expect(lastMessages?.at(-1)?.error).toMatchObject({
      providerId: "llamacpp",
      providerName: "llama.cpp",
      model: "gemma.gguf",
      baseUrl: "http://localhost:8000/v1"
    })
  })

  it("keeps the provider id on a non-provider-kind error so recovery can act", () => {
    const { result } = renderHook(() =>
      useChatStream({ setMessages, setIsLoading, setIsStreaming })
    )

    act(() => {
      result.current.startStream({
        model: "gemma4:e2b-mlx",
        providerId: "ollama",
        messages: [{ role: "user" as const, content: "Hello" }]
      })
    })
    const listener = mockPort.onMessage.addListener.mock.calls[0][0]

    act(() => {
      listener({
        error: {
          status: 409,
          // A disabled provider is a config problem, not a provider failure —
          // but the id still has to survive or the in-place enable action
          // cannot target it.
          kind: "validation",
          code: "OLC-PROVIDER-DISABLED",
          phase: "configuration",
          recoveryAction: "enable-provider",
          providerId: "ollama",
          providerName: "Ollama",
          model: "gemma4:e2b-mlx",
          incidentId: "INC-0F5976C7",
          message: "Ollama is disabled.",
          userMessage: "Ollama is disabled."
        }
      })
    })

    const lastMessages = vi.mocked(setMessages).mock.calls.at(-1)?.[0]
    expect(lastMessages?.at(-1)?.error).toMatchObject({
      providerId: "ollama",
      providerName: "Ollama",
      code: "OLC-PROVIDER-DISABLED",
      recoveryAction: "enable-provider",
      incidentId: "INC-0F5976C7"
    })
  })

  it("keeps the local request-budget failure and submitted prompt in chat", () => {
    const { result } = renderHook(() =>
      useChatStream({ setMessages, setIsLoading, setIsStreaming })
    )
    const userMessage = { role: "user" as const, content: "Oversized prompt" }
    const messageKey = "chat.errors.request_context_limit"
    act(() => {
      result.current.startStream({
        model: "llama3:latest",
        messages: [userMessage]
      })
    })
    const listener = mockPort.onMessage.addListener.mock.calls[0][0]

    act(() => {
      listener({
        error: {
          status: 400,
          kind: "validation",
          code: "OLC-CONTEXT-TOO-LARGE",
          messageKey,
          message: "The request exceeds the local budget."
        }
      })
    })

    expect(vi.mocked(setMessages).mock.calls.at(-1)?.[0]).toEqual([
      userMessage,
      expect.objectContaining({
        role: "assistant",
        content: messageKey,
        done: true,
        error: expect.objectContaining({
          code: "OLC-CONTEXT-TOO-LARGE",
          messageKey
        })
      })
    ])
  })

  it("does not mislabel a generic background 500 as a provider failure", () => {
    const { result } = renderHook(() =>
      useChatStream({ setMessages, setIsLoading, setIsStreaming })
    )

    act(() => {
      result.current.startStream({
        model: "gemma.gguf",
        providerId: "llamacpp",
        messages: [{ role: "user" as const, content: "Hello" }]
      })
    })
    const listener = mockPort.onMessage.addListener.mock.calls[0][0]

    act(() => {
      listener({
        error: {
          status: 500,
          message: "Tool-loop checkpoint failed"
        }
      })
    })

    expect(mockToast).not.toHaveBeenCalled()
    const lastMessages = vi.mocked(setMessages).mock.calls.at(-1)?.[0]
    expect(lastMessages?.at(-1)?.content).toBe(
      "chat.errors.unknown_error_generic"
    )
  })

  it("should stop stream correctly", () => {
    const { result } = renderHook(() =>
      useChatStream({
        setMessages,
        setIsLoading,
        setIsStreaming
      })
    )

    const messages = [{ role: "user" as const, content: "Hello" }]

    act(() => {
      result.current.startStream({
        model: "llama2",
        messages
      })
    })

    act(() => {
      result.current.stopStream()
    })

    expect(mockPort.postMessage).toHaveBeenCalledWith({
      version: 1,
      type: PROVIDER_MESSAGE_KEYS.STOP_GENERATION,
      payload: { requestId: expect.any(String) }
    })
    expect(mockPort.disconnect).toHaveBeenCalled()
    expect(setIsLoading).toHaveBeenCalledWith(false)
    expect(setIsStreaming).toHaveBeenCalledWith(false)
  })

  it("reconnects an awaiting approval with the same request id", () => {
    vi.useFakeTimers()
    const resumedPort = {
      postMessage: vi.fn(),
      onMessage: {
        addListener: vi.fn(),
        removeListener: vi.fn()
      },
      onDisconnect: {
        addListener: vi.fn(),
        removeListener: vi.fn()
      },
      disconnect: vi.fn()
    } as any
    vi.mocked(browser.runtime.connect)
      .mockReturnValueOnce(mockPort)
      .mockReturnValueOnce(resumedPort)

    const { result } = renderHook(() =>
      useChatStream({
        setMessages,
        setIsLoading,
        setIsStreaming
      })
    )

    act(() => {
      result.current.startStream({
        model: "llama2",
        messages: [{ role: "user" as const, content: "Hello" }]
      })
    })
    const streamListener = mockPort.onMessage.addListener.mock.calls[0][0]
    act(() => {
      streamListener({
        toolRuns: [
          {
            toolId: "danger",
            callId: "call-1",
            label: "danger",
            status: "awaiting-confirmation",
            startedAt: 1
          }
        ]
      })
      mockPort.onDisconnect.addListener.mock.calls[0][0]()
      vi.advanceTimersByTime(250)
    })

    const originalPayload = mockPort.postMessage.mock.calls[0][0].payload
    expect(resumedPort.postMessage).toHaveBeenCalledWith({
      version: 1,
      type: PROVIDER_MESSAGE_KEYS.CHAT_WITH_MODEL,
      payload: originalPayload
    })
    expect(setIsLoading).not.toHaveBeenLastCalledWith(false)
    vi.useRealTimers()
  })

  it("reconnects durable turns with a snapshot cursor", () => {
    vi.useFakeTimers()
    const resumedPort = {
      postMessage: vi.fn(),
      onMessage: {
        addListener: vi.fn(),
        removeListener: vi.fn()
      },
      onDisconnect: {
        addListener: vi.fn(),
        removeListener: vi.fn()
      },
      disconnect: vi.fn()
    } as any
    vi.mocked(browser.runtime.connect)
      .mockReturnValueOnce(mockPort)
      .mockReturnValueOnce(resumedPort)

    const { result } = renderHook(() =>
      useChatStream({ setMessages, setIsLoading, setIsStreaming })
    )
    const durableTurn = {
      submission: {
        id: "turn-reconnect",
        sessionId: "session-1",
        mode: "new" as const,
        model: "llama2",
        request: {
          version: 1 as const,
          context: {
            rawInput: "Hello",
            messages: [],
            hasTabContext: false,
            contextText: "",
            tabDocuments: [],
            memoryEnabled: false,
            maxTabContextChars: 1000,
            maxRagContextChars: 1000,
            groundedOnlyMode: false,
            selectedModel: "llama2",
            selectedModelRef: null
          },
          userMessage: { role: "user" as const, content: "Hello" }
        },
        createdAt: 1
      },
      userMessageId: 1,
      assistantMessageId: 2
    }

    act(() => {
      result.current.startStream({
        model: "llama2",
        messages: [{ role: "user", content: "Hello" }],
        durableTurn
      })
    })
    const streamListener = mockPort.onMessage.addListener.mock.calls[0][0]
    act(() => {
      streamListener({ seq: 3, delta: "partial" })
      mockPort.onDisconnect.addListener.mock.calls[0][0]()
      vi.advanceTimersByTime(250)
    })

    expect(resumedPort.postMessage).toHaveBeenCalledWith({
      version: 1,
      type: PROVIDER_MESSAGE_KEYS.RECONNECT_STREAM,
      payload: { requestId: "turn-reconnect", afterSeq: 3 }
    })

    const resumedListener = resumedPort.onMessage.addListener.mock.calls[0][0]
    act(() => {
      resumedListener({
        version: 1,
        type: "stream_snapshot",
        requestId: "turn-reconnect",
        seq: 3,
        sequenceReset: false,
        status: "generating",
        assistant: {
          role: "assistant",
          content: "persisted ",
          done: false
        },
        thinkingState: { inThinking: false, pending: "<thi" }
      })
      resumedListener({
        version: 1,
        type: "chat_chunk",
        seq: 4,
        delta: "nk>hidden</think>answer",
        done: true
      })
    })
    const lastMessages = (setMessages as any).mock.calls.at(-1)[0]
    expect(lastMessages.at(-1).content).toBe("persisted answer")
    expect(lastMessages.at(-1).thinking).toBe("hidden")
    expect(setIsLoading).toHaveBeenLastCalledWith(false)
    vi.useRealTimers()
  })

  it("flags an unexpected disconnect as interrupted with the partial preserved", () => {
    const { result } = renderHook(() =>
      useChatStream({ setMessages, setIsLoading, setIsStreaming })
    )
    act(() => {
      result.current.startStream({
        model: "llama2",
        messages: [{ role: "user" as const, content: "Hi" }]
      })
    })
    const streamListener = mockPort.onMessage.addListener.mock.calls[0][0]
    act(() => {
      streamListener({ delta: "partial answer" })
      // Worker death mid-stream, not a tool-confirmation reconnect.
      mockPort.onDisconnect.addListener.mock.calls[0][0]()
    })

    const lastMessages = (setMessages as any).mock.calls.at(-1)[0]
    const assistant = lastMessages.at(-1)
    expect(assistant.done).toBe(true)
    expect(assistant.content).toBe("partial answer")
    expect(assistant.metrics?.interrupted).toBe(true)
  })

  it("persists a clean done:true on a user stop, without the interrupted flag", () => {
    // A user stop calls port.disconnect() ourselves, which does NOT fire our
    // own onDisconnect — so stopStream itself must render the clean completion
    // (no manual disconnect invoked here, mirroring real browser behavior).
    const { result } = renderHook(() =>
      useChatStream({ setMessages, setIsLoading, setIsStreaming })
    )
    act(() => {
      result.current.startStream({
        model: "llama2",
        messages: [{ role: "user" as const, content: "Hi" }]
      })
    })
    const streamListener = mockPort.onMessage.addListener.mock.calls[0][0]
    act(() => {
      streamListener({ delta: "partial answer" })
      result.current.stopStream()
    })

    const lastMessages = (setMessages as any).mock.calls.at(-1)[0]
    const assistant = lastMessages.at(-1)
    expect(assistant.done).toBe(true)
    expect(assistant.content).toBe("partial answer")
    expect(assistant.metrics?.interrupted).toBeUndefined()
  })

  it("should handle stop when port not created", () => {
    const { result } = renderHook(() =>
      useChatStream({
        setMessages,
        setIsLoading,
        setIsStreaming
      })
    )

    act(() => {
      result.current.stopStream()
    })

    expect(logger.warn).toHaveBeenCalledWith(
      "Stop requested but port not created yet",
      "useChatStream"
    )
    expect(setIsLoading).toHaveBeenCalledWith(false)
    expect(setIsStreaming).toHaveBeenCalledWith(false)
  })

  it("should handle stop message failure", () => {
    const { result } = renderHook(() =>
      useChatStream({
        setMessages,
        setIsLoading,
        setIsStreaming
      })
    )

    const messages = [{ role: "user" as const, content: "Hello" }]

    act(() => {
      result.current.startStream({ model: "llama2", messages })
    })

    // Make postMessage throw
    mockPort.postMessage.mockImplementation(() => {
      throw new Error("Port disconnected")
    })

    act(() => {
      result.current.stopStream()
    })

    expect(logger.error).toHaveBeenCalled()
    expect(setIsLoading).toHaveBeenCalledWith(false)
    expect(setIsStreaming).toHaveBeenCalledWith(false)
  })

  it("should handle aborted stream", () => {
    const { result } = renderHook(() =>
      useChatStream({
        setMessages,
        setIsLoading,
        setIsStreaming
      })
    )

    const messages = [{ role: "user" as const, content: "Hello" }]

    act(() => {
      result.current.startStream({ model: "llama2", messages })
    })

    const listener = mockPort.onMessage.addListener.mock.calls[0][0]

    act(() => {
      listener({ aborted: true })
    })

    expect(setIsLoading).toHaveBeenCalledWith(false)
    expect(setIsStreaming).toHaveBeenCalledWith(false)
    expect(mockPort.disconnect).toHaveBeenCalled()
  })
})
