import { act, renderHook } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { plasmoSyncStorage } from "@/lib/plasmo-global-storage"
import { SETTINGS } from "@/lib/storage/settings"
import { useChat } from "../use-chat"

const toastMock = vi.hoisted(() => vi.fn())
const primed = vi.hoisted(() => ({
  composer: {} as Record<string, unknown>,
  tabAccess: true,
  usePromptPriming: vi.fn()
}))

// Mock dependencies
vi.mock("@plasmohq/storage/hook", () => ({
  useStorage: vi.fn((config, defaultValue) => {
    const key = config?.key
    if (key === "provider-selected-model") {
      return ["llama3:latest", vi.fn()]
    }
    if (key === "provider-selected-model-ref") {
      return [{ providerId: "ollama", modelId: "llama3:latest" }, vi.fn()]
    }
    if (key === "provider-selection-conflict-model") {
      return [null, vi.fn()]
    }
    return [defaultValue, vi.fn()]
  })
}))

vi.mock("@/hooks/use-setting", () => ({
  useSetting: vi.fn((descriptor) => {
    if (descriptor.key === "provider-selected-model") {
      return ["llama3:latest", vi.fn(), { isLoading: false }]
    }
    if (descriptor.key === "provider-selected-model-ref") {
      return [
        { providerId: "ollama", modelId: "llama3:latest" },
        vi.fn(),
        { isLoading: false }
      ]
    }
    if (descriptor.key === SETTINGS.TABS_ACCESS.key) {
      return [primed.tabAccess, vi.fn(), { isLoading: false }]
    }
    return [descriptor.defaultValue, vi.fn(), { isLoading: false }]
  })
}))

vi.mock("@/features/chat/hooks/use-prompt-priming", () => ({
  usePromptPriming: primed.usePromptPriming
}))

vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: toastMock })
}))

vi.mock("@/features/chat/lib/shown-messages", () => ({
  readShownMessages: vi.fn().mockResolvedValue([])
}))

vi.mock("@/protocol/embedding-client", () => ({
  generateEmbedding: vi.fn()
}))

vi.mock("@/lib/embeddings/vector-store", () => ({
  searchSimilarVectors: vi.fn()
}))

vi.mock("@/application/context/rag/rag-retriever", () => ({
  retrieveContext: vi.fn().mockResolvedValue({
    documents: [],
    formattedContext: "",
    sources: []
  }),
  retrieveContextFromSources: vi.fn().mockResolvedValue({
    documents: [],
    formattedContext: "",
    sources: []
  })
}))

// Context building now runs in the background over a port. Route the hook to
// the real `buildRagContext` so these integration tests still exercise the RAG
// pipeline (with the retrieval mocks above) without a live extension port.
vi.mock("@/features/chat/hooks/use-build-context", async () => {
  const actual = await vi.importActual<
    typeof import("@/application/context/build-context")
  >("@/application/context/build-context")
  return {
    useBuildContext: () => ({
      buildContext: (
        request: Record<string, unknown>,
        callbacks?: {
          onActivityEvent?: (events: unknown[]) => void
          toast?: (input: unknown) => void
        }
      ) =>
        actual
          .buildRagContext({
            ...(request as unknown as Parameters<
              typeof actual.buildRagContext
            >[0]),
            onActivityEvent: callbacks?.onActivityEvent as never,
            toast: (callbacks?.toast ?? (() => {})) as never
          })
          .then((result) => ({
            result,
            receipt: {
              version: 1,
              turnId: String(request.turnId),
              mode: "new",
              createdAt: 1,
              query: String(request.rawInput),
              model: { id: String(request.selectedModel) },
              prompt: {
                inputLength: result.promptContextStats.promptInputLength,
                augmentedLength:
                  result.promptContextStats.promptAugmentedLength,
                tabContextLength: result.promptContextStats.tabContextLength,
                ragContextLength: result.promptContextStats.ragContextLength,
                tabContextTruncated:
                  result.promptContextStats.tabContextTruncated,
                groundedOnlyMode: result.promptContextStats.groundedOnlyMode,
                insufficientContext:
                  result.promptContextStats.insufficientContext
              },
              sources: []
            }
          }))
    })
  }
})

vi.mock("@/lib/knowledge/knowledge-sets", () => ({
  DEFAULT_RAG_PROMPT:
    "Use ONLY the following context in <doc> blocks. If the answer is not in the context, say you don't know.",
  DEFAULT_KNOWLEDGE_SET_ID: "default",
  getActiveKnowledgeSet: vi.fn().mockResolvedValue(undefined),
  getKnowledgeSetFileIds: vi.fn().mockResolvedValue([])
}))

vi.mock("@/lib/plasmo-global-storage", () => ({
  getPlasmoStoredValue: vi.fn(async () => undefined),
  plasmoSyncStorage: {
    get: vi.fn()
  },
  getPlasmoStorageForKey: vi.fn(() => ({
    get: vi.fn(),
    set: vi.fn(),
    remove: vi.fn(),
    watch: vi.fn(),
    unwatch: vi.fn()
  }))
}))

vi.mock("@/features/chat/hooks/use-auto-embed-messages", () => ({
  useAutoEmbedMessages: vi.fn(() => ({
    embedMessages: vi.fn().mockResolvedValue(undefined),
    indexQueuedMessages: vi.fn().mockResolvedValue(undefined)
  }))
}))

vi.mock("@/features/chat/hooks/use-chat-stream", () => ({
  useChatStream: vi.fn(() => ({
    startStream: vi.fn(() => true),
    stopStream: vi.fn(),
    claimStream: vi.fn(() => Symbol("stream-claim")),
    claimChat: vi.fn(async () => true),
    releaseStreamClaim: vi.fn(),
    followStream: vi.fn(() => false),
    unfollowStream: vi.fn()
  }))
}))

vi.mock("@/features/chat/stores/chat-input-store", () => ({
  clearSentDraft: vi.fn(),
  useChatInput: vi.fn(() => ({
    input: "",
    setInput: vi.fn()
  })),
  chatInputStore: {
    getState: () => ({ takeAgentFollowUpRunId: () => undefined })
  },
  useChatInputStore: (select: (state: object) => unknown) =>
    select(primed.composer)
}))

vi.mock("@/features/chat/stores/load-stream-store", () => ({
  useLoadStream: vi.fn(() => ({
    isLoading: false,
    setIsLoading: vi.fn(),
    isStreaming: false,
    setIsStreaming: vi.fn()
  })),
  // sendMessage reads the live store for its re-entrancy guard.
  loadStreamStore: {
    getState: vi.fn(() => ({
      isLoading: false,
      isStreaming: false,
      answeringSessionId: null,
      setAnsweringSession: vi.fn()
    }))
  }
}))

vi.mock("@/features/sessions/stores/chat-session-store", () => ({
  chatSessionStore: { getState: () => ({ currentSessionId: "session-1" }) },
  useChatSessions: vi.fn(() => ({
    currentSessionId: "session-1",
    sessions: [
      {
        id: "session-1",
        title: "New Chat",
        messages: [],
        createdAt: 0,
        updatedAt: 0
      }
    ],
    renameSessionTitle: vi.fn().mockResolvedValue(undefined),
    setSessionTitle: vi.fn().mockResolvedValue(true),
    setSessionDisabledConnectors: vi.fn().mockResolvedValue(undefined),
    setSessionContextSwitch: vi.fn(),
    createSession: vi.fn().mockResolvedValue("session-1"),
    setCurrentSessionId: vi.fn(),
    hasSession: true,
    deleteSession: vi.fn().mockResolvedValue(undefined),
    loadSessions: vi.fn().mockResolvedValue(undefined),
    refreshSessions: vi.fn().mockResolvedValue(undefined),
    loadSessionMessages: vi.fn().mockResolvedValue(undefined),
    highlightedMessage: null,
    setHighlightedMessage: vi.fn(),
    addMessage: vi.fn().mockResolvedValue(123),
    updateMessage: vi.fn().mockResolvedValue(undefined),
    deleteMessage: vi.fn().mockResolvedValue(undefined),
    ensureMessageLoaded: vi.fn().mockResolvedValue(undefined),
    loadMoreMessages: vi.fn().mockResolvedValue(undefined),
    hasMoreMessages: false,
    forkMessage: vi.fn().mockResolvedValue(undefined),
    togglePinSession: vi.fn().mockResolvedValue(undefined),
    setSessionSystemPrompt: vi.fn().mockResolvedValue(undefined),
    navigateToNode: vi.fn().mockResolvedValue(undefined)
  }))
}))

vi.mock("@/features/tabs/stores/selected-tabs-store", () => ({
  useSelectedTabs: vi.fn(() => ({
    selectedTabIds: []
  }))
}))

vi.mock("@/features/tabs/stores/tab-content-store", () => ({
  useTabContent: vi.fn(() => ({
    builtContent: "",
    documents: []
  }))
}))

describe("useChat", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("should initialize with default values", () => {
    const { result } = renderHook(() => useChat())

    expect(result.current.messages).toEqual([])
    expect(result.current.isLoading).toBe(false)
    expect(result.current.isStreaming).toBe(false)
    expect(typeof result.current.sendMessage).toBe("function")
    expect(typeof result.current.stopGeneration).toBe("function")
  })

  it.each([true, false])(
    "reads a staged page early only while the chat may use pages (%s)",
    (allowed) => {
      primed.tabAccess = allowed
      primed.composer = {
        stagedSummaryPage: {
          id: "9",
          title: "Report",
          url: "https://example.com/report",
          content: "private text"
        }
      }
      renderHook(() => useChat())
      const request = JSON.stringify(
        primed.usePromptPriming.mock.calls.at(-1)?.[1]
      )
      primed.tabAccess = true
      primed.composer = {}

      expect(request).toContain("messageIds")
      expect(request.includes("private text")).toBe(allowed)
    }
  )

  it("should not send empty message", async () => {
    const { useChatStream } =
      await import("@/features/chat/hooks/use-chat-stream")
    const startStream = vi.fn(() => true)
    vi.mocked(useChatStream).mockReturnValue({
      startStream,
      stopStream: vi.fn(),
      claimStream: vi.fn(() => Symbol("stream-claim")),
      claimChat: vi.fn(async () => true),
      releaseStreamClaim: vi.fn(),
      followStream: vi.fn(() => false),
      unfollowStream: vi.fn()
    })

    const { result } = renderHook(() => useChat())

    await act(async () => {
      await result.current.sendMessage("", undefined, [])
    })

    expect(startStream).not.toHaveBeenCalled()
  })

  it("should send message with text", async () => {
    const { useChatStream } =
      await import("@/features/chat/hooks/use-chat-stream")
    const { useChatSessions } =
      await import("@/features/sessions/stores/chat-session-store")
    const startStream = vi.fn(() => true)
    vi.mocked(useChatStream).mockReturnValue({
      startStream,
      stopStream: vi.fn(),
      claimStream: vi.fn(() => Symbol("stream-claim")),
      claimChat: vi.fn(async () => true),
      releaseStreamClaim: vi.fn(),
      followStream: vi.fn(() => false),
      unfollowStream: vi.fn()
    })
    vi.mocked(useChatSessions).mockReturnValue({
      currentSessionId: "session-1",
      sessions: [
        {
          id: "session-1",
          title: "Test",
          messages: [],
          createdAt: 0,
          updatedAt: 0
        }
      ],
      renameSessionTitle: vi.fn().mockResolvedValue(undefined),
      setSessionTitle: vi.fn().mockResolvedValue(true),
      setSessionDisabledConnectors: vi.fn().mockResolvedValue(undefined),
      setSessionContextSwitch: vi.fn(),
      createSession: vi.fn().mockResolvedValue("session-1"),
      setCurrentSessionId: vi.fn(),
      hasSession: true,
      deleteSession: vi.fn().mockResolvedValue(undefined),
      loadSessions: vi.fn().mockResolvedValue(undefined),
      refreshSessions: vi.fn().mockResolvedValue(undefined),
      loadSessionMessages: vi.fn().mockResolvedValue(undefined),
      addMessage: vi.fn().mockResolvedValue(123),
      highlightedMessage: null,
      setHighlightedMessage: vi.fn(),
      updateMessage: vi.fn().mockResolvedValue(undefined),
      deleteMessage: vi.fn().mockResolvedValue(undefined),
      ensureMessageLoaded: vi.fn().mockResolvedValue(undefined),
      loadMoreMessages: vi.fn().mockResolvedValue(undefined),
      hasMoreMessages: false,
      forkMessage: vi.fn().mockResolvedValue(undefined),
      togglePinSession: vi.fn().mockResolvedValue(undefined),
      setSessionSystemPrompt: vi.fn().mockResolvedValue(undefined),
      navigateToNode: vi.fn().mockResolvedValue(undefined)
    })

    const { result } = renderHook(() => useChat())

    await act(async () => {
      await result.current.sendMessage("Hello")
    })

    expect(useChatSessions().addMessage).toHaveBeenCalled()
    expect(startStream).toHaveBeenCalledWith(
      expect.objectContaining({
        model: "llama3:latest",
        providerId: "ollama",
        sessionId: "session-1",
        messages: expect.arrayContaining([
          expect.objectContaining({
            role: "user",
            content: "Hello"
          })
        ])
      }),
      expect.any(Symbol)
    )
  })

  it("submits context work to the background without reading UI storage", async () => {
    const { useLoadStream } =
      await import("@/features/chat/stores/load-stream-store")
    const { useChatStream } =
      await import("@/features/chat/hooks/use-chat-stream")
    const { useChatSessions } =
      await import("@/features/sessions/stores/chat-session-store")
    const addMessage = vi.fn().mockResolvedValue(123)
    const startStream = vi.fn(() => true)
    const setIsLoading = vi.fn()
    const setIsStreaming = vi.fn()

    vi.mocked(plasmoSyncStorage.get).mockRejectedValueOnce(
      new Error("storage unavailable")
    )
    vi.mocked(useLoadStream).mockReturnValue({
      isLoading: false,
      setIsLoading,
      isStreaming: false,
      setIsStreaming
    })
    vi.mocked(useChatStream).mockReturnValue({
      startStream,
      stopStream: vi.fn(),
      claimStream: vi.fn(() => Symbol("stream-claim")),
      claimChat: vi.fn(async () => true),
      releaseStreamClaim: vi.fn(),
      followStream: vi.fn(() => false),
      unfollowStream: vi.fn()
    })
    vi.mocked(useChatSessions).mockReturnValue({
      currentSessionId: "session-1",
      sessions: [
        {
          id: "session-1",
          title: "Test",
          messages: [],
          createdAt: 0,
          updatedAt: 0
        }
      ],
      renameSessionTitle: vi.fn().mockResolvedValue(undefined),
      setSessionTitle: vi.fn().mockResolvedValue(true),
      setSessionDisabledConnectors: vi.fn().mockResolvedValue(undefined),
      setSessionContextSwitch: vi.fn(),
      createSession: vi.fn().mockResolvedValue("session-1"),
      setCurrentSessionId: vi.fn(),
      hasSession: true,
      deleteSession: vi.fn().mockResolvedValue(undefined),
      loadSessions: vi.fn().mockResolvedValue(undefined),
      refreshSessions: vi.fn().mockResolvedValue(undefined),
      loadSessionMessages: vi.fn().mockResolvedValue(undefined),
      addMessage,
      highlightedMessage: null,
      setHighlightedMessage: vi.fn(),
      updateMessage: vi.fn().mockResolvedValue(undefined),
      deleteMessage: vi.fn().mockResolvedValue(undefined),
      ensureMessageLoaded: vi.fn().mockResolvedValue(undefined),
      loadMoreMessages: vi.fn().mockResolvedValue(undefined),
      hasMoreMessages: false,
      forkMessage: vi.fn().mockResolvedValue(undefined),
      togglePinSession: vi.fn().mockResolvedValue(undefined),
      setSessionSystemPrompt: vi.fn().mockResolvedValue(undefined),
      navigateToNode: vi.fn().mockResolvedValue(undefined)
    })

    const { result } = renderHook(() => useChat())

    await act(async () => {
      await result.current.sendMessage("Hello")
    })

    expect(startStream).toHaveBeenCalled()
    expect(setIsLoading).toHaveBeenCalledWith(true)
    expect(addMessage).toHaveBeenNthCalledWith(
      1,
      "session-1",
      expect.objectContaining({
        role: "user",
        content: "Hello"
      })
    )
    expect(addMessage).toHaveBeenNthCalledWith(
      2,
      "session-1",
      expect.objectContaining({
        role: "assistant",
        done: false
      })
    )
    expect(toastMock).not.toHaveBeenCalled()
  })

  it("shows a submission error when persisting the assistant shell fails", async () => {
    const { useChatStream } =
      await import("@/features/chat/hooks/use-chat-stream")
    const { useChatSessions } =
      await import("@/features/sessions/stores/chat-session-store")
    const addMessage = vi
      .fn()
      .mockResolvedValueOnce(123)
      .mockRejectedValueOnce(new Error("assistant save failed"))
    const startStream = vi.fn(() => true)

    vi.mocked(plasmoSyncStorage.get).mockRejectedValueOnce(
      new Error("storage unavailable")
    )
    vi.mocked(useChatStream).mockReturnValue({
      startStream,
      stopStream: vi.fn(),
      claimStream: vi.fn(() => Symbol("stream-claim")),
      claimChat: vi.fn(async () => true),
      releaseStreamClaim: vi.fn(),
      followStream: vi.fn(() => false),
      unfollowStream: vi.fn()
    })
    vi.mocked(useChatSessions).mockReturnValue({
      currentSessionId: "session-1",
      sessions: [
        {
          id: "session-1",
          title: "Test",
          messages: [],
          createdAt: 0,
          updatedAt: 0
        }
      ],
      renameSessionTitle: vi.fn().mockResolvedValue(undefined),
      setSessionTitle: vi.fn().mockResolvedValue(true),
      setSessionDisabledConnectors: vi.fn().mockResolvedValue(undefined),
      setSessionContextSwitch: vi.fn(),
      createSession: vi.fn().mockResolvedValue("session-1"),
      setCurrentSessionId: vi.fn(),
      hasSession: true,
      deleteSession: vi.fn().mockResolvedValue(undefined),
      loadSessions: vi.fn().mockResolvedValue(undefined),
      refreshSessions: vi.fn().mockResolvedValue(undefined),
      loadSessionMessages: vi.fn().mockResolvedValue(undefined),
      addMessage,
      highlightedMessage: null,
      setHighlightedMessage: vi.fn(),
      updateMessage: vi.fn().mockResolvedValue(undefined),
      deleteMessage: vi.fn().mockResolvedValue(undefined),
      ensureMessageLoaded: vi.fn().mockResolvedValue(undefined),
      loadMoreMessages: vi.fn().mockResolvedValue(undefined),
      hasMoreMessages: false,
      forkMessage: vi.fn().mockResolvedValue(undefined),
      togglePinSession: vi.fn().mockResolvedValue(undefined),
      setSessionSystemPrompt: vi.fn().mockResolvedValue(undefined),
      navigateToNode: vi.fn().mockResolvedValue(undefined)
    })

    const { result } = renderHook(() => useChat())

    await act(async () => {
      await result.current.sendMessage("Hello")
    })

    expect(startStream).not.toHaveBeenCalled()
    expect(addMessage).toHaveBeenCalledTimes(2)
    expect(toastMock).toHaveBeenCalledWith(
      expect.objectContaining({
        variant: "destructive",
        title: "chat.errors.response_failed_title"
      })
    )
  })

  it("should create session if none exists", async () => {
    const { useChatSessions } =
      await import("@/features/sessions/stores/chat-session-store")
    const createSession = vi.fn().mockResolvedValue("session-1")
    const setCurrentSessionId = vi.fn()

    vi.mocked(useChatSessions).mockReturnValue({
      currentSessionId: null,
      sessions: [],
      hasSession: false,
      deleteSession: vi.fn().mockResolvedValue(undefined),
      loadSessions: vi.fn().mockResolvedValue(undefined),
      refreshSessions: vi.fn().mockResolvedValue(undefined),
      loadSessionMessages: vi.fn().mockResolvedValue(undefined),
      highlightedMessage: null,
      setHighlightedMessage: vi.fn(),
      renameSessionTitle: vi.fn().mockResolvedValue(undefined),
      setSessionTitle: vi.fn().mockResolvedValue(true),
      setSessionDisabledConnectors: vi.fn().mockResolvedValue(undefined),
      setSessionContextSwitch: vi.fn(),
      createSession,
      setCurrentSessionId,
      addMessage: vi.fn().mockResolvedValue(123),
      updateMessage: vi.fn().mockResolvedValue(undefined),
      deleteMessage: vi.fn().mockResolvedValue(undefined),
      ensureMessageLoaded: vi.fn().mockResolvedValue(undefined),
      loadMoreMessages: vi.fn().mockResolvedValue(undefined),
      hasMoreMessages: false,
      forkMessage: vi.fn().mockResolvedValue(undefined),
      togglePinSession: vi.fn().mockResolvedValue(undefined),
      setSessionSystemPrompt: vi.fn().mockResolvedValue(undefined),
      navigateToNode: vi.fn().mockResolvedValue(undefined)
    })

    const { result } = renderHook(() => useChat())

    await act(async () => {
      await result.current.sendMessage("Hello")
    })

    expect(createSession).toHaveBeenCalled()
    expect(setCurrentSessionId).toHaveBeenCalledWith("session-1")
  })

  it("should rename session from 'New Chat' to first message", async () => {
    const { useChatSessions } =
      await import("@/features/sessions/stores/chat-session-store")
    const renameSessionTitle = vi.fn().mockResolvedValue(undefined)

    vi.mocked(useChatSessions).mockReturnValue({
      currentSessionId: "session-1",
      sessions: [
        {
          id: "session-1",
          title: "New Chat",
          messages: [],
          createdAt: Date.now(),
          updatedAt: Date.now()
        }
      ],
      renameSessionTitle,
      setSessionTitle: vi.fn().mockResolvedValue(true),
      setSessionDisabledConnectors: vi.fn().mockResolvedValue(undefined),
      setSessionContextSwitch: vi.fn(),
      createSession: vi.fn().mockResolvedValue("session-1"),
      setCurrentSessionId: vi.fn(),
      hasSession: true,
      deleteSession: vi.fn().mockResolvedValue(undefined),
      loadSessions: vi.fn().mockResolvedValue(undefined),
      refreshSessions: vi.fn().mockResolvedValue(undefined),
      loadSessionMessages: vi.fn().mockResolvedValue(undefined),
      highlightedMessage: null,
      setHighlightedMessage: vi.fn(),
      addMessage: vi.fn().mockResolvedValue(undefined),
      updateMessage: vi.fn().mockResolvedValue(undefined),
      deleteMessage: vi.fn().mockResolvedValue(undefined),
      ensureMessageLoaded: vi.fn().mockResolvedValue(undefined),
      loadMoreMessages: vi.fn().mockResolvedValue(undefined),
      hasMoreMessages: false,
      forkMessage: vi.fn().mockResolvedValue(undefined),
      togglePinSession: vi.fn().mockResolvedValue(undefined),
      setSessionSystemPrompt: vi.fn().mockResolvedValue(undefined),
      navigateToNode: vi.fn().mockResolvedValue(undefined)
    })

    const { result } = renderHook(() => useChat())

    await act(async () => {
      await result.current.sendMessage("What is the meaning of life?")
    })

    expect(renameSessionTitle).toHaveBeenCalledWith(
      "session-1",
      "What is the meaning of life?"
    )
  })

  it("should not rename session if title is not 'New Chat'", async () => {
    const { useChatSessions } =
      await import("@/features/sessions/stores/chat-session-store")
    const renameSessionTitle = vi.fn().mockResolvedValue(undefined)

    vi.mocked(useChatSessions).mockReturnValue({
      currentSessionId: "session-1",
      sessions: [
        {
          id: "session-1",
          title: "Custom Title",
          messages: [],
          createdAt: Date.now(),
          updatedAt: Date.now()
        }
      ],
      renameSessionTitle,
      setSessionTitle: vi.fn().mockResolvedValue(true),
      setSessionDisabledConnectors: vi.fn().mockResolvedValue(undefined),
      setSessionContextSwitch: vi.fn(),
      createSession: vi.fn().mockResolvedValue("session-1"),
      setCurrentSessionId: vi.fn(),
      hasSession: true,
      deleteSession: vi.fn().mockResolvedValue(undefined),
      loadSessions: vi.fn().mockResolvedValue(undefined),
      refreshSessions: vi.fn().mockResolvedValue(undefined),
      loadSessionMessages: vi.fn().mockResolvedValue(undefined),
      highlightedMessage: null,
      setHighlightedMessage: vi.fn(),
      addMessage: vi.fn().mockResolvedValue(undefined),
      updateMessage: vi.fn().mockResolvedValue(undefined),
      deleteMessage: vi.fn().mockResolvedValue(undefined),
      ensureMessageLoaded: vi.fn().mockResolvedValue(undefined),
      loadMoreMessages: vi.fn().mockResolvedValue(undefined),
      hasMoreMessages: false,
      forkMessage: vi.fn().mockResolvedValue(undefined),
      togglePinSession: vi.fn().mockResolvedValue(undefined),
      setSessionSystemPrompt: vi.fn().mockResolvedValue(undefined),
      navigateToNode: vi.fn().mockResolvedValue(undefined)
    })

    const { result } = renderHook(() => useChat())

    await act(async () => {
      await result.current.sendMessage("Hello")
    })

    expect(renameSessionTitle).not.toHaveBeenCalled()
  })

  it("should include context from tabs when enabled", async () => {
    const { useSelectedTabs } =
      await import("@/features/tabs/stores/selected-tabs-store")
    const { useTabContent } =
      await import("@/features/tabs/stores/tab-content-store")
    const { useChatStream } =
      await import("@/features/chat/hooks/use-chat-stream")
    const { useChatInput } =
      await import("@/features/chat/stores/chat-input-store")

    const startStream = vi.fn(() => true)
    vi.mocked(useChatStream).mockReturnValue({
      startStream,
      stopStream: vi.fn(),
      claimStream: vi.fn(() => Symbol("stream-claim")),
      claimChat: vi.fn(async () => true),
      releaseStreamClaim: vi.fn(),
      followStream: vi.fn(() => false),
      unfollowStream: vi.fn()
    })

    vi.mocked(useSelectedTabs).mockReturnValue({
      selectedTabIds: ["1"],
      setSelectedTabIds: vi.fn(),
      errors: {},
      setErrors: vi.fn()
    })
    vi.mocked(useTabContent).mockReturnValue({
      builtContent: "Page content",
      documents: [{ id: "1", title: "Tab 1", content: "Page content" }]
    })
    vi.mocked(useChatInput).mockReturnValue({
      input: "Summarize this",
      stagedSummaryPage: undefined,
      readingPage: false,
      setInput: vi.fn(),
      appendInput: vi.fn()
    })

    const { result } = renderHook(() => useChat())

    await act(async () => {
      await result.current.sendMessage()
    })

    expect(startStream).toHaveBeenCalledWith(
      expect.objectContaining({
        durableTurn: expect.objectContaining({
          submission: expect.objectContaining({
            request: expect.objectContaining({
              context: expect.objectContaining({
                contextText: "Page content",
                tabDocuments: [
                  { id: "1", title: "Tab 1", content: "Page content" }
                ]
              })
            })
          })
        })
      }),
      expect.any(Symbol)
    )
  })

  it("should include selected tab context for custom input", async () => {
    const { useSelectedTabs } =
      await import("@/features/tabs/stores/selected-tabs-store")
    const { useTabContent } =
      await import("@/features/tabs/stores/tab-content-store")
    const { useChatStream } =
      await import("@/features/chat/hooks/use-chat-stream")

    const startStream = vi.fn(() => true)
    vi.mocked(useChatStream).mockReturnValue({
      startStream,
      stopStream: vi.fn(),
      claimStream: vi.fn(() => Symbol("stream-claim")),
      claimChat: vi.fn(async () => true),
      releaseStreamClaim: vi.fn(),
      followStream: vi.fn(() => false),
      unfollowStream: vi.fn()
    })

    vi.mocked(useSelectedTabs).mockReturnValue({
      selectedTabIds: ["1"],
      setSelectedTabIds: vi.fn(),
      errors: {},
      setErrors: vi.fn()
    })
    vi.mocked(useTabContent).mockReturnValue({
      builtContent: "Page content",
      documents: [{ id: "1", title: "Tab 1", content: "Page content" }]
    })

    const { result } = renderHook(() => useChat())

    await act(async () => {
      await result.current.sendMessage("Use this custom prompt")
    })

    expect(startStream).toHaveBeenCalledWith(
      expect.objectContaining({
        durableTurn: expect.objectContaining({
          submission: expect.objectContaining({
            request: expect.objectContaining({
              context: expect.objectContaining({
                rawInput: "Use this custom prompt",
                contextText: "Page content"
              })
            })
          })
        })
      }),
      expect.any(Symbol)
    )
  })

  it("should handle error during message embedding", async () => {
    const { useAutoEmbedMessages } =
      await import("@/features/chat/hooks/use-auto-embed-messages")
    const { useChatStream } =
      await import("@/features/chat/hooks/use-chat-stream")
    const { useChatSessions } =
      await import("@/features/sessions/stores/chat-session-store")

    const indexQueuedMessages = vi
      .fn()
      .mockRejectedValue(new Error("Embedding failed"))

    vi.mocked(useAutoEmbedMessages).mockReturnValue({
      indexQueuedMessages,
      embedMessages: vi.fn(),
      embedMessage: vi.fn(),
      isEnabled: true
    })

    // Capture the setMessages callback
    let setMessagesCallback: ((messages: any[]) => Promise<void>) | null = null
    vi.mocked(useChatStream).mockImplementation((config: any) => {
      setMessagesCallback = config.setMessages
      return {
        startStream: vi.fn(() => true),
        stopStream: vi.fn(),
        claimStream: vi.fn(() => Symbol("stream-claim")),
        claimChat: vi.fn(async () => true),
        releaseStreamClaim: vi.fn(),
        followStream: vi.fn(() => false),
        unfollowStream: vi.fn()
      }
    })

    // Ensure we have a valid session and addMessage returns an ID
    vi.mocked(useChatSessions).mockReturnValue({
      currentSessionId: "session-1",
      sessions: [
        {
          id: "session-1",
          title: "New Chat",
          messages: [],
          createdAt: 0,
          updatedAt: 0
        }
      ],
      renameSessionTitle: vi.fn().mockResolvedValue(undefined),
      setSessionTitle: vi.fn().mockResolvedValue(true),
      setSessionDisabledConnectors: vi.fn().mockResolvedValue(undefined),
      setSessionContextSwitch: vi.fn(),
      createSession: vi.fn().mockResolvedValue("session-1"),
      setCurrentSessionId: vi.fn(),
      hasSession: true,
      deleteSession: vi.fn().mockResolvedValue(undefined),
      loadSessions: vi.fn().mockResolvedValue(undefined),
      refreshSessions: vi.fn().mockResolvedValue(undefined),
      loadSessionMessages: vi.fn().mockResolvedValue(undefined),
      highlightedMessage: null,
      setHighlightedMessage: vi.fn(),
      addMessage: vi.fn().mockResolvedValue(123), // Return number as ID
      updateMessage: vi.fn().mockResolvedValue(undefined),
      deleteMessage: vi.fn().mockResolvedValue(undefined),
      ensureMessageLoaded: vi.fn().mockResolvedValue(undefined),
      loadMoreMessages: vi.fn().mockResolvedValue(undefined),
      hasMoreMessages: false,
      forkMessage: vi.fn().mockResolvedValue(undefined),
      togglePinSession: vi.fn().mockResolvedValue(undefined),
      setSessionSystemPrompt: vi.fn().mockResolvedValue(undefined),
      navigateToNode: vi.fn().mockResolvedValue(undefined)
    })

    const { result } = renderHook(() => useChat())
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {})

    await act(async () => {
      await result.current.sendMessage("Hello")
    })

    // Manually trigger the callback with a 'done' message to trigger embedding
    await act(async () => {
      if (setMessagesCallback) {
        await (setMessagesCallback as any)([
          { role: "assistant", content: "Response", done: true }
        ])
      }
    })

    // Should catch error and log it with structured logger format
    expect(consoleSpy).toHaveBeenCalledWith(
      expect.stringContaining("Failed to index messages"),
      expect.objectContaining({
        error: expect.objectContaining({
          name: "Error",
          message: "Embedding failed"
        })
      })
    )
    consoleSpy.mockRestore()
  })

  describe("File attachments", () => {
    it("should send message with files only (no text)", async () => {
      const { useChatStream } =
        await import("@/features/chat/hooks/use-chat-stream")
      const startStream = vi.fn(() => true)
      vi.mocked(useChatStream).mockReturnValue({
        startStream,
        stopStream: vi.fn(),
        claimStream: vi.fn(() => Symbol("stream-claim")),
        claimChat: vi.fn(async () => true),
        releaseStreamClaim: vi.fn(),
        followStream: vi.fn(() => false),
        unfollowStream: vi.fn()
      })

      const { result } = renderHook(() => useChat())

      const file = {
        text: "File content",
        metadata: {
          fileName: "test.txt",
          fileType: "text/plain",
          fileSize: 100,
          fileId: "file-1",
          processedAt: Date.now()
        }
      }

      await act(async () => {
        await result.current.sendMessage("", undefined, [file])
      })

      expect(startStream).toHaveBeenCalled()
    })

    it("should use RAG when enabled", async () => {
      const { retrieveContext } =
        await import("@/application/context/rag/rag-retriever")
      const { useChatStream } =
        await import("@/features/chat/hooks/use-chat-stream")
      const startStream = vi.fn(() => true)
      vi.mocked(useChatStream).mockReturnValue({
        startStream,
        stopStream: vi.fn(),
        claimStream: vi.fn(() => Symbol("stream-claim")),
        claimChat: vi.fn(async () => true),
        releaseStreamClaim: vi.fn(),
        followStream: vi.fn(() => false),
        unfollowStream: vi.fn()
      })

      vi.mocked(plasmoSyncStorage.get).mockResolvedValue(true) // RAG enabled
      vi.mocked(retrieveContext).mockResolvedValue({
        documents: [
          {
            content: "Relevant chunk",
            embedding: [0.1, 0.2, 0.3],
            metadata: {
              source: "test.txt",
              title: "test.txt",
              type: "file",
              timestamp: Date.now()
            }
          }
        ],
        formattedContext:
          '<doc id="1" source="test.txt" score="0.900">\nRelevant chunk\n</doc>',
        sources: [
          {
            title: "test.txt",
            type: "file",
            fileId: "file-1",
            id: "",
            content: "",
            score: 0
          }
        ]
      })

      const { result } = renderHook(() => useChat())

      const file = {
        text: "Full file content",
        metadata: {
          fileName: "test.txt",
          fileType: "text/plain",
          fileSize: 100,
          fileId: "file-1",
          processedAt: Date.now()
        }
      }

      await act(async () => {
        await result.current.sendMessage("Summarize", undefined, [file])
      })

      expect(retrieveContext).not.toHaveBeenCalled()
      expect(startStream).toHaveBeenCalledWith(
        expect.objectContaining({
          durableTurn: expect.objectContaining({
            submission: expect.objectContaining({
              request: expect.objectContaining({
                context: expect.objectContaining({
                  files: [
                    expect.objectContaining({
                      text: "Full file content",
                      metadata: expect.objectContaining({ fileId: "file-1" })
                    })
                  ]
                })
              })
            })
          })
        }),
        expect.any(Symbol)
      )
    })

    it("should fallback to full text when RAG fails", async () => {
      const { retrieveContext } =
        await import("@/application/context/rag/rag-retriever")
      const { useSelectedTabs } =
        await import("@/features/tabs/stores/selected-tabs-store")
      const { useTabContent } =
        await import("@/features/tabs/stores/tab-content-store")
      const { useChatStream } =
        await import("@/features/chat/hooks/use-chat-stream")
      const startStream = vi.fn(() => true)
      vi.mocked(useChatStream).mockReturnValue({
        startStream,
        stopStream: vi.fn(),
        claimStream: vi.fn(() => Symbol("stream-claim")),
        claimChat: vi.fn(async () => true),
        releaseStreamClaim: vi.fn(),
        followStream: vi.fn(() => false),
        unfollowStream: vi.fn()
      })

      vi.mocked(plasmoSyncStorage.get).mockResolvedValue(true)
      vi.mocked(retrieveContext).mockRejectedValue(new Error("RAG Error"))
      vi.mocked(useSelectedTabs).mockReturnValue({
        selectedTabIds: [],
        setSelectedTabIds: vi.fn(),
        errors: {},
        setErrors: vi.fn()
      })
      vi.mocked(useTabContent).mockReturnValue({
        builtContent: "",
        documents: []
      })

      const { result } = renderHook(() => useChat())

      const file = {
        text: "Full file content",
        metadata: {
          fileName: "test.txt",
          fileType: "text/plain",
          fileSize: 100,
          fileId: "file-1",
          processedAt: Date.now()
        }
      }

      await act(async () => {
        await result.current.sendMessage("Summarize", undefined, [file])
      })

      // Should not throw, should use fallback
      expect(startStream).toHaveBeenCalledWith(
        expect.objectContaining({
          durableTurn: expect.objectContaining({
            submission: expect.objectContaining({
              request: expect.objectContaining({
                context: expect.objectContaining({
                  files: [
                    expect.objectContaining({ text: "Full file content" })
                  ]
                })
              })
            })
          })
        }),
        expect.any(Symbol)
      )
    })

    it("should fallback to full text when RAG finds no results", async () => {
      const { retrieveContext } =
        await import("@/application/context/rag/rag-retriever")
      const { useSelectedTabs } =
        await import("@/features/tabs/stores/selected-tabs-store")
      const { useTabContent } =
        await import("@/features/tabs/stores/tab-content-store")
      const { useChatStream } =
        await import("@/features/chat/hooks/use-chat-stream")
      const startStream = vi.fn(() => true)
      vi.mocked(useChatStream).mockReturnValue({
        startStream,
        stopStream: vi.fn(),
        claimStream: vi.fn(() => Symbol("stream-claim")),
        claimChat: vi.fn(async () => true),
        releaseStreamClaim: vi.fn(),
        followStream: vi.fn(() => false),
        unfollowStream: vi.fn()
      })

      vi.mocked(plasmoSyncStorage.get).mockResolvedValue(true)
      vi.mocked(retrieveContext).mockResolvedValue({
        documents: [],
        formattedContext: "",
        sources: []
      })
      vi.mocked(useSelectedTabs).mockReturnValue({
        selectedTabIds: [],
        setSelectedTabIds: vi.fn(),
        errors: {},
        setErrors: vi.fn()
      })
      vi.mocked(useTabContent).mockReturnValue({
        builtContent: "",
        documents: []
      })

      const { result } = renderHook(() => useChat())

      const file = {
        text: "Full file content",
        metadata: {
          fileName: "test.txt",
          fileType: "text/plain",
          fileSize: 100,
          fileId: "file-1",
          processedAt: Date.now()
        }
      }

      await act(async () => {
        await result.current.sendMessage("Summarize", undefined, [file])
      })

      expect(startStream).toHaveBeenCalledWith(
        expect.objectContaining({
          durableTurn: expect.objectContaining({
            submission: expect.objectContaining({
              request: expect.objectContaining({
                context: expect.objectContaining({
                  files: [
                    expect.objectContaining({ text: "Full file content" })
                  ]
                })
              })
            })
          })
        }),
        expect.any(Symbol)
      )
    })
  })
})
