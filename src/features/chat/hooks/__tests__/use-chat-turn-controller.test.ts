import { act, renderHook } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { buildRagContext } from "@/application/context/build-context"
import { chatInputStore } from "@/features/chat/stores/chat-input-store"
import { loadStreamStore } from "@/features/chat/stores/load-stream-store"
import { selectionContextStore } from "@/features/chat/stores/selection-context-store"
import { chatSessionStore } from "@/features/sessions/stores/chat-session-store"
import * as browserApi from "@/lib/browser-api"
import { identifyPage } from "@/lib/page-identity"
import * as profiles from "@/lib/per-site-profiles"
import type { ChatMessage } from "@/types"
import { useChatTurnController } from "../use-chat-turn-controller"

const permissionMocks = vi.hoisted(() => ({
  findOptionalPermissionNotice: vi.fn(),
  summaryPageIssue: vi.fn()
}))

vi.mock("@/features/chat/lib/optional-permission-notice", () => ({
  findOptionalPermissionNotice: permissionMocks.findOptionalPermissionNotice
}))

const { readShownMessages } = vi.hoisted(() => ({ readShownMessages: vi.fn() }))
vi.mock("@/features/chat/lib/shown-messages", () => ({ readShownMessages }))

vi.mock("@/features/chat/lib/summary-page", () => ({
  summaryPageIssue: permissionMocks.summaryPageIssue
}))

const baseConfig = {
  selectedModel: "llama3",
  selectedModelRef: { providerId: "ollama", modelId: "llama3" },
  selectionConflictModel: null,
  memoryEnabled: true,
  maxTabContextChars: 4000,
  maxRagContextChars: 4000,
  groundedOnlyMode: false
}

describe("useChatTurnController", () => {
  const claimResponseStream = vi.fn(() => Symbol("stream-claim"))
  const claimChat = vi.fn(async () => true)
  const releaseResponseStreamClaim = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    readShownMessages.mockReset().mockResolvedValue([])
    permissionMocks.findOptionalPermissionNotice.mockResolvedValue(undefined)
    loadStreamStore.setState({ isLoading: false, isStreaming: false })
    selectionContextStore.getState().clear()
    chatInputStore.setState({
      draftSessionId: null,
      stagedSummaryPage: undefined,
      pageReadRequest: undefined
    })
    permissionMocks.summaryPageIssue.mockReset().mockResolvedValue(undefined)
  })

  describe("passages added from a page", () => {
    const send = async (
      input: string,
      overrides: {
        messages?: ChatMessage[]
        addMessage?: any
        selectedTabIds?: string[]
        contextText?: string
        tabDocuments?: Array<{ id: string; title: string; content: string }>
      } = {},
      customInput?: string
    ) => {
      const addMessage = overrides.addMessage ?? vi.fn().mockResolvedValue(1)
      const generateResponse = vi.fn().mockResolvedValue(true)
      const autoRenameSession = vi.fn().mockResolvedValue(undefined)
      const clearSentDraft = vi.fn()
      const toast = vi.fn()
      chatInputStore.setState({ input })
      const { result } = renderHook(() =>
        useChatTurnController({
          config: baseConfig as any,
          clearSentDraft,
          selectedTabIds: overrides.selectedTabIds ?? [],
          contextText: overrides.contextText ?? "",
          tabDocuments: overrides.tabDocuments ?? [],
          messages: overrides.messages ?? [],
          setIsLoading: vi.fn(),
          setIsStreaming: vi.fn(),
          ensureSessionId: vi.fn().mockResolvedValue("session-1"),
          autoRenameSession,
          addMessage,
          generateResponse,
          claimResponseStream,
          claimChat,
          releaseResponseStreamClaim,
          toast
        })
      )
      let accepted = false
      await act(async () => {
        accepted = await result.current.sendMessage(customInput)
      })
      return {
        accepted,
        addMessage,
        generateResponse,
        autoRenameSession,
        clearSentDraft,
        toast
      }
    }

    it("includes the staged page in a tool-less turn and clears its chip after send", async () => {
      const stagedSummaryPage = {
        id: "9",
        title: "Report",
        url: "https://example.com/report",
        content: "The number of registrations doubled."
      }
      chatInputStore.setState({ stagedSummaryPage })

      const { accepted, generateResponse, addMessage, clearSentDraft } =
        await send("Which metric changed?")

      expect(accepted).toBe(true)
      expect(permissionMocks.summaryPageIssue).toHaveBeenCalledWith(
        null,
        stagedSummaryPage.url
      )
      const context =
        generateResponse.mock.calls[0][3].durableTurn.submission.request.context
      expect(context).toMatchObject({
        hasTabContext: true,
        tabDocuments: [
          { id: "9", title: "Report", content: stagedSummaryPage.content }
        ]
      })
      const result = await buildRagContext({
        ...context,
        groundedOnlyMode: true,
        retrievalToolsActive: false,
        retrievalPolicy: {
          groundedOnlyMode: true,
          fileIds: [],
          memoryEnabled: false,
          ragEnabled: false
        }
      })
      expect(result.contentWithRAG).toContain(stagedSummaryPage.content)
      expect(result.contentWithRAG).toContain("Which metric changed?")
      expect(addMessage.mock.calls[0][1].content).toBe("Which metric changed?")
      expect(clearSentDraft).toHaveBeenCalledWith(
        "session-1",
        "Which metric changed?",
        stagedSummaryPage
      )
    })

    it("marks the page the text came from, without its address", async () => {
      const url = "https://example.com/report"
      chatInputStore.setState({
        stagedSummaryPage: { id: "9", title: "Report", url, content: "text" }
      })
      const host = browserApi.browser as any
      const previous = host.tabs
      const sendWith = async (tab: object) => {
        host.tabs = { get: vi.fn(async () => tab) }
        const { generateResponse } = await send("Which metric changed?")
        chatInputStore.setState({
          stagedSummaryPage: { id: "9", title: "Report", url, content: "text" }
        })
        return generateResponse.mock.calls[0][3].durableTurn.submission.request
          .context.tabDocuments[0].page
      }
      try {
        const page = await sendWith({ url, title: "Report" })
        expect(page).toEqual(
          await identifyPage("session-1", { url, title: "Report" })
        )
        expect(JSON.stringify(page)).not.toContain("example.com")
        /** The tab moved on before the send; its new title is not this page's. */
        expect(
          await sendWith({ url: "https://example.com/next", title: "Next" })
        ).toEqual({ address: page.address })
        expect(
          await sendWith({ url, title: "Report", incognito: true })
        ).toBeUndefined()
      } finally {
        host.tabs = previous
      }
    })

    it("sends a summarized page that is also a selected tab only once", async () => {
      const stagedSummaryPage = {
        id: "9",
        title: "Report",
        url: "https://example.com/report",
        content: "The number of registrations doubled."
      }
      chatInputStore.setState({ stagedSummaryPage })
      const tabs = [
        { id: "9", title: "Report", content: stagedSummaryPage.content },
        { id: "4", title: "Notes", content: "Signups came from search." }
      ]

      const { generateResponse } = await send("Compare them", {
        selectedTabIds: ["9", "4"],
        contextText: tabs
          .map(
            (tab, index) =>
              `Context-${index + 1}\nTitle: ${tab.title}\nContent:\n${tab.content}`
          )
          .join("\n\n---\n\n"),
        tabDocuments: tabs
      })

      const context =
        generateResponse.mock.calls[0][3].durableTurn.submission.request.context
      expect(context.tabDocuments.map((tab: { id: string }) => tab.id)).toEqual(
        ["9", "4"]
      )
      expect(context.contextText.split(stagedSummaryPage.content)).toHaveLength(
        2
      )
      expect(context.contextText).toContain("Signups came from search.")
    })

    it("keeps the draft if the staged page's access was revoked", async () => {
      const stagedSummaryPage = {
        id: "9",
        title: "Report",
        url: "https://example.com/report",
        content: "Private report"
      }
      chatInputStore.setState({ stagedSummaryPage })
      permissionMocks.summaryPageIssue.mockResolvedValue(
        "welcome.prompts.summarize.chat_off"
      )

      const { accepted, generateResponse, addMessage, clearSentDraft } =
        await send("Which metric changed?")

      expect(accepted).toBe(false)
      expect(addMessage).not.toHaveBeenCalled()
      expect(generateResponse).not.toHaveBeenCalled()
      expect(clearSentDraft).not.toHaveBeenCalled()
      expect(chatInputStore.getState().stagedSummaryPage).toBe(
        stagedSummaryPage
      )
    })

    const stage = () =>
      selectionContextStore.getState().add({
        id: "a",
        text: "Line one\nLine two",
        title: "Report",
        url: "https://example.com/r"
      })

    it("blocks a quote when its site became local only after staging", async () => {
      stage()
      const rules = vi
        .spyOn(profiles, "getPerSiteProfileSettings")
        .mockResolvedValue({
          profiles: [
            profiles.createPerSiteProfile({
              pattern: "example.com",
              localOnly: true
            })
          ]
        })
      try {
        const { accepted, addMessage, generateResponse } =
          await send("question")
        expect(accepted).toBe(false)
        expect(addMessage).not.toHaveBeenCalled()
        expect(generateResponse).not.toHaveBeenCalled()
        expect(selectionContextStore.getState().items).toHaveLength(1)
      } finally {
        rules.mockRestore()
      }
    })

    describe("local-only tab recheck", () => {
      const localRule = () =>
        vi.spyOn(profiles, "getPerSiteProfileSettings").mockResolvedValue({
          profiles: [
            profiles.createPerSiteProfile({
              pattern: "bank.com",
              localOnly: true
            })
          ]
        })
      const tabsGet = (impl: (id: number) => Promise<{ url?: string }>) => {
        const host = browserApi.browser as any
        const previous = host.tabs
        host.tabs = { get: vi.fn(impl) }
        return {
          mockRestore: () => {
            host.tabs = previous
          }
        }
      }
      const tabsOf = (id: string, title: string) => ({
        selectedTabIds: [id],
        tabDocuments: [{ id, title, content: "text" }],
        contextText: "text"
      })

      it("skips a closed tab that was not restricted", async () => {
        const rules = localRule()
        const get = tabsGet(async () => {
          throw new Error("No tab")
        })
        try {
          const { accepted } = await send("hi", {
            selectedTabIds: ["7"]
          })
          expect(accepted).toBe(true)
        } finally {
          rules.mockRestore()
          get.mockRestore()
        }
      })

      it("does not block an uncaptured tab on an unrelated site", async () => {
        const rules = localRule()
        const get = tabsGet(async () => ({ url: "https://example.com/" }))
        try {
          const { accepted } = await send("hi", { selectedTabIds: ["7"] })
          expect(accepted).toBe(true)
        } finally {
          rules.mockRestore()
          get.mockRestore()
        }
      })

      it("names the restricted tab in the toast", async () => {
        const rules = localRule()
        const get = tabsGet(async () => ({ url: "https://bank.com/acct" }))
        try {
          const { accepted, toast, generateResponse } = await send(
            "hi",
            tabsOf("7", "My Bank")
          )
          expect(accepted).toBe(false)
          expect(generateResponse).not.toHaveBeenCalled()
          expect(toast).toHaveBeenCalledWith(
            expect.objectContaining({
              title: expect.stringContaining("smart.localBlocked")
            })
          )
        } finally {
          rules.mockRestore()
          get.mockRestore()
        }
      })
    })

    it("omits a prior image for one send without editing the stored message", async () => {
      const messages: ChatMessage[] = [
        {
          role: "user",
          content: "earlier turn",
          images: [
            {
              imageId: "omit",
              fileName: "old.png",
              mimeType: "image/png",
              size: 3,
              base64: "YWJj"
            }
          ]
        }
      ]
      chatInputStore.setState({ omittedImages: ["omit"] })
      const { accepted, generateResponse } = await send("continue", {
        messages
      })
      expect(accepted).toBe(true)
      expect(generateResponse.mock.calls[0][2][0].images).toEqual([])
      expect(messages[0].images).toHaveLength(1)
      expect(chatInputStore.getState().omittedImages).toBeUndefined()
    })

    it("quotes them, with their source, ahead of what the user typed", async () => {
      stage()

      const { addMessage } = await send("what does it mean?")

      expect(addMessage).toHaveBeenCalledWith(
        "session-1",
        expect.objectContaining({
          role: "user",
          content:
            "> Line one\n> Line two\n> — Source: Report (https://example.com/r)\n\nwhat does it mean?"
        })
      )
    })

    it("sends a quote on its own when nothing was typed", async () => {
      stage()

      const { accepted, addMessage } = await send("")

      expect(accepted).toBe(true)
      expect(addMessage.mock.calls[0][1].content).toContain("> Line one")
    })

    it("empties the chips once the message is stored", async () => {
      stage()
      await send("question")
      expect(selectionContextStore.getState().items).toEqual([])
    })

    it("keeps the chips when the message could not be stored", async () => {
      stage()
      const addMessage = vi.fn().mockRejectedValue(new Error("disk full"))

      const { accepted } = await send("question", { addMessage })

      expect(accepted).toBe(false)
      expect(selectionContextStore.getState().items).toHaveLength(1)
    })

    it("names the chat from what was typed, not from the quote", async () => {
      stage()
      const { autoRenameSession } = await send("Explain the clause")
      const titled = autoRenameSession.mock.calls.map((call) => call.join(" "))
      expect(titled.join("\n")).not.toContain("> Line one")
    })

    it("does not attach them to a resend that carries its own text", async () => {
      stage()

      const { addMessage } = await send("ignored", {}, "retry this text")

      expect(addMessage.mock.calls[0][1].content).toBe("retry this text")
      expect(selectionContextStore.getState().items).toHaveLength(1)
    })
  })

  describe("composer attachments", () => {
    const render = (config: any = baseConfig, addMessage?: any) => {
      chatInputStore.setState({ input: "summarise this" })
      return renderHook(() =>
        useChatTurnController({
          config,
          clearSentDraft: vi.fn(),
          selectedTabIds: [],
          contextText: "",
          tabDocuments: [],
          messages: [] as ChatMessage[],
          setIsLoading: vi.fn(),
          setIsStreaming: vi.fn(),
          ensureSessionId: vi.fn().mockResolvedValue("session-1"),
          autoRenameSession: vi.fn().mockResolvedValue(undefined),
          addMessage: addMessage ?? vi.fn().mockResolvedValue(1),
          generateResponse: vi.fn().mockResolvedValue(true),
          claimResponseStream,
          claimChat,
          releaseResponseStreamClaim,
          toast: vi.fn()
        })
      )
    }

    it("releases them once the user message is stored", async () => {
      const persisted = vi.fn()
      const { result } = render()
      await act(async () => {
        await result.current.sendMessage(
          undefined,
          undefined,
          undefined,
          undefined,
          persisted
        )
      })
      expect(persisted).toHaveBeenCalledTimes(1)
    })

    it("keeps them when no model is selected", async () => {
      const persisted = vi.fn()
      const { result } = render({
        ...baseConfig,
        selectedModel: "",
        selectedModelRef: null
      })
      let accepted = true
      await act(async () => {
        accepted = await result.current.sendMessage(
          undefined,
          undefined,
          undefined,
          undefined,
          persisted
        )
      })
      expect(accepted).toBe(false)
      expect(persisted).not.toHaveBeenCalled()
    })

    it("keeps them when the message could not be stored", async () => {
      const persisted = vi.fn()
      const { result } = render(
        baseConfig,
        vi.fn().mockRejectedValue(new Error("disk full"))
      )
      await act(async () => {
        await result.current.sendMessage(
          undefined,
          undefined,
          undefined,
          undefined,
          persisted
        )
      })
      expect(persisted).not.toHaveBeenCalled()
    })
  })

  it("persists an inline notice instead of submitting a doomed turn", async () => {
    permissionMocks.findOptionalPermissionNotice.mockResolvedValue({
      capabilityId: "bookmarks",
      focusId: "permission-bookmarks",
      labelKey: "settings.permissions.items.bookmarks.label",
      missingPermissions: ["bookmarks"]
    })
    const addMessage = vi.fn().mockResolvedValueOnce(1).mockResolvedValueOnce(2)
    const generateResponse = vi.fn()
    const toast = vi.fn()
    const clearSentDraft = vi.fn()
    chatInputStore.setState({ input: "Search my bookmarks" })
    const { result } = renderHook(() =>
      useChatTurnController({
        config: baseConfig as any,
        clearSentDraft,
        selectedTabIds: ["tab-1"],
        contextText: "selected page body",
        tabDocuments: [
          { id: "tab-1", title: "Selected page", content: "page body" }
        ],
        messages: [],
        setIsLoading: vi.fn(),
        setIsStreaming: vi.fn(),
        ensureSessionId: vi.fn().mockResolvedValue("session-1"),
        autoRenameSession: vi.fn().mockResolvedValue(undefined),
        addMessage,
        generateResponse,
        claimResponseStream,
        claimChat,
        releaseResponseStreamClaim,
        toast
      })
    )

    let accepted = true
    await act(async () => {
      accepted = await result.current.sendMessage(undefined, undefined, [
        {
          text: "file body",
          metadata: {
            fileName: "notes.txt",
            fileType: "text/plain",
            fileSize: 9,
            processedAt: 1,
            fileId: "file-1"
          }
        }
      ])
    })

    expect(accepted).toBe(true)
    expect(claimResponseStream).toHaveBeenCalledOnce()
    expect(addMessage).toHaveBeenNthCalledWith(
      1,
      "session-1",
      expect.objectContaining({ role: "user", content: "Search my bookmarks" })
    )
    expect(addMessage).toHaveBeenNthCalledWith(
      2,
      "session-1",
      expect.objectContaining({
        role: "assistant",
        done: true,
        metrics: {
          permissionNotice: expect.objectContaining({
            capabilityId: "bookmarks",
            missingPermissions: ["bookmarks"],
            resume: expect.objectContaining({
              version: 1,
              model: "llama3",
              providerId: "ollama",
              context: expect.objectContaining({
                files: [
                  {
                    text: "file body",
                    metadata: { fileName: "notes.txt", fileId: "file-1" }
                  }
                ],
                hasTabContext: true,
                contextText: "selected page body",
                tabDocuments: [
                  {
                    id: "tab-1",
                    title: "Selected page",
                    content: "page body"
                  }
                ]
              })
            })
          })
        }
      })
    )
    expect(generateResponse).not.toHaveBeenCalled()
    expect(releaseResponseStreamClaim).toHaveBeenCalledWith(expect.any(Symbol))
    expect(clearSentDraft).toHaveBeenCalledWith(
      "session-1",
      "Search my bookmarks",
      undefined
    )
    expect(toast).not.toHaveBeenCalled()
  })

  it("persists the user message and submits one background-owned turn", async () => {
    const addMessage = vi.fn().mockResolvedValue(1)
    const autoRenameSession = vi.fn().mockResolvedValue(undefined)
    const generateResponse = vi.fn().mockResolvedValue(true)

    chatInputStore.setState({ input: "question" })
    const { result } = renderHook(() =>
      useChatTurnController({
        config: baseConfig as any,
        clearSentDraft: vi.fn(),
        selectedTabIds: [],
        contextText: "",
        tabDocuments: [],
        messages: [] as ChatMessage[],
        setIsLoading: vi.fn(),
        setIsStreaming: vi.fn(),
        ensureSessionId: vi.fn().mockResolvedValue("session-1"),
        autoRenameSession,
        addMessage,
        generateResponse,
        claimResponseStream,
        claimChat,
        releaseResponseStreamClaim,
        toast: vi.fn()
      })
    )

    let accepted = false
    await act(async () => {
      accepted = await result.current.sendMessage()
    })

    expect(accepted).toBe(true)
    expect(addMessage).toHaveBeenCalledWith(
      "session-1",
      expect.objectContaining({ role: "user", content: "question" })
    )
    expect(generateResponse).toHaveBeenCalledWith(
      undefined,
      "session-1",
      [
        expect.objectContaining({
          role: "user",
          content: "question"
        })
      ],
      expect.objectContaining({
        durableTurn: {
          submission: expect.objectContaining({
            id: expect.any(String),
            sessionId: "session-1",
            request: expect.objectContaining({
              context: expect.objectContaining({ rawInput: "question" }),
              userMessage: expect.objectContaining({ content: "question" })
            })
          }),
          userMessageId: 1
        },
        streamClaim: expect.any(Symbol)
      })
    )
  })

  it("continues the turn when automatic title rename fails", async () => {
    const generateResponse = vi.fn().mockResolvedValue(true)
    const toast = vi.fn()
    chatInputStore.setState({ input: "question" })
    const { result } = renderHook(() =>
      useChatTurnController({
        config: baseConfig as any,
        clearSentDraft: vi.fn(),
        selectedTabIds: [],
        contextText: "",
        tabDocuments: [],
        messages: [],
        setIsLoading: vi.fn(),
        setIsStreaming: vi.fn(),
        ensureSessionId: vi.fn().mockResolvedValue("session-1"),
        autoRenameSession: vi
          .fn()
          .mockRejectedValue(new Error("rename failed")),
        addMessage: vi.fn().mockResolvedValue(1),
        generateResponse,
        claimResponseStream,
        claimChat,
        releaseResponseStreamClaim,
        toast
      })
    )

    await act(async () => {
      await result.current.sendMessage()
    })

    expect(generateResponse).toHaveBeenCalledOnce()
    expect(toast).not.toHaveBeenCalledWith(
      expect.objectContaining({ title: "Couldn't send message" })
    )
  })

  it("reports session creation failures without attempting a write", async () => {
    const addMessage = vi.fn()
    const toast = vi.fn()
    chatInputStore.setState({ input: "question" })
    const { result } = renderHook(() =>
      useChatTurnController({
        config: baseConfig as any,
        clearSentDraft: vi.fn(),
        selectedTabIds: [],
        contextText: "",
        tabDocuments: [],
        messages: [],
        setIsLoading: vi.fn(),
        setIsStreaming: vi.fn(),
        ensureSessionId: vi.fn().mockRejectedValue(new Error("session failed")),
        autoRenameSession: vi.fn(),
        addMessage,
        generateResponse: vi.fn(),
        claimResponseStream,
        claimChat,
        releaseResponseStreamClaim,
        toast
      })
    )

    let accepted = true
    await act(async () => {
      accepted = await result.current.sendMessage()
    })

    expect(accepted).toBe(false)
    expect(addMessage).not.toHaveBeenCalled()
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "chat.errors.chat_create_failed_title" })
    )
  })

  it("does not accept a queued turn while another turn is active", async () => {
    loadStreamStore.setState({ isLoading: true, isStreaming: false })
    const addMessage = vi.fn()
    chatInputStore.setState({ input: "question" })
    const { result } = renderHook(() =>
      useChatTurnController({
        config: baseConfig as any,
        clearSentDraft: vi.fn(),
        selectedTabIds: [],
        contextText: "",
        tabDocuments: [],
        messages: [],
        setIsLoading: vi.fn(),
        setIsStreaming: vi.fn(),
        ensureSessionId: vi.fn().mockResolvedValue("session-1"),
        autoRenameSession: vi.fn(),
        addMessage,
        generateResponse: vi.fn(),
        claimResponseStream,
        claimChat,
        releaseResponseStreamClaim,
        toast: vi.fn()
      })
    )

    let accepted = true
    await act(async () => {
      accepted = await result.current.sendMessage()
    })

    expect(accepted).toBe(false)
    expect(addMessage).not.toHaveBeenCalled()
  })

  it("claims the response stream before persisting the user message", async () => {
    let activeClaim: symbol | null = null
    const claim = vi.fn(() => {
      if (activeClaim) return null
      activeClaim = Symbol("stream-claim")
      return activeClaim
    })
    let resolveMessage!: (id: number) => void
    const addMessage = vi.fn(
      () => new Promise<number>((resolve) => (resolveMessage = resolve))
    )
    const generateResponse = vi.fn().mockResolvedValue(true)
    chatInputStore.setState({ input: "question" })
    const { result } = renderHook(() =>
      useChatTurnController({
        config: baseConfig as any,
        clearSentDraft: vi.fn(),
        selectedTabIds: [],
        contextText: "",
        tabDocuments: [],
        messages: [],
        setIsLoading: vi.fn(),
        setIsStreaming: vi.fn(),
        ensureSessionId: vi.fn().mockResolvedValue("session-1"),
        autoRenameSession: vi.fn().mockResolvedValue(undefined),
        addMessage,
        generateResponse,
        claimResponseStream: claim,
        claimChat,
        releaseResponseStreamClaim: vi.fn((ownedClaim) => {
          if (activeClaim === ownedClaim) activeClaim = null
        }),
        toast: vi.fn()
      })
    )

    let sendPromise!: Promise<boolean>
    await act(async () => {
      sendPromise = result.current.sendMessage()
      await vi.waitFor(() => expect(addMessage).toHaveBeenCalledOnce())
    })

    expect(claim()).toBeNull()

    await act(async () => {
      resolveMessage(1)
      expect(await sendPromise).toBe(true)
    })
    expect(generateResponse).toHaveBeenCalledWith(
      undefined,
      "session-1",
      expect.any(Array),
      expect.objectContaining({ streamClaim: activeClaim })
    )
  })

  it("saves nothing and keeps the draft when another surface holds the chat", async () => {
    const messages: ChatMessage[] = [
      { id: 7, role: "assistant", content: "Earlier" }
    ]
    const addMessage = vi.fn().mockResolvedValue(1)
    const clearSentDraft = vi.fn()
    const setIsLoading = vi.fn()
    chatSessionStore.setState({ currentSessionId: "session-1" })
    claimChat.mockResolvedValueOnce(false)
    chatInputStore.setState({ input: "question" })
    const { result } = renderHook(() =>
      useChatTurnController({
        config: baseConfig as any,
        clearSentDraft,
        selectedTabIds: [],
        contextText: "",
        tabDocuments: [],
        messages,
        setIsLoading,
        setIsStreaming: vi.fn(),
        ensureSessionId: vi.fn().mockResolvedValue("session-1"),
        autoRenameSession: vi.fn().mockResolvedValue(undefined),
        addMessage,
        generateResponse: vi.fn().mockResolvedValue(true),
        claimResponseStream,
        claimChat,
        releaseResponseStreamClaim,
        toast: vi.fn()
      })
    )

    let accepted = true
    await act(async () => {
      accepted = await result.current.sendMessage()
    })

    expect(accepted).toBe(false)
    expect(claimChat).toHaveBeenCalledExactlyOnceWith(
      expect.any(Symbol),
      "session-1",
      messages
    )
    expect(addMessage).not.toHaveBeenCalled()
    expect(clearSentDraft).not.toHaveBeenCalled()
    /** A pending send retries whenever the panel stops being busy. */
    expect(setIsLoading).not.toHaveBeenCalled()
    expect(releaseResponseStreamClaim).toHaveBeenCalledOnce()
    chatSessionStore.setState({ currentSessionId: null })
  })

  describe("a chat opened before its messages arrived", () => {
    const earlier: ChatMessage[] = [
      { id: 1, role: "user", content: "Earlier question" },
      { id: 2, role: "assistant", content: "Earlier answer" }
    ]
    const send = async () => {
      const addMessage = vi.fn().mockResolvedValue(3)
      const clearSentDraft = vi.fn()
      const generateResponse = vi.fn().mockResolvedValue(true)
      const toast = vi.fn()
      chatInputStore.setState({ input: "Follow-up" })
      const { result } = renderHook(() =>
        useChatTurnController({
          config: baseConfig as any,
          clearSentDraft,
          selectedTabIds: [],
          contextText: "",
          tabDocuments: [],
          messages: [],
          setIsLoading: vi.fn(),
          setIsStreaming: vi.fn(),
          ensureSessionId: vi.fn().mockResolvedValue("session-1"),
          autoRenameSession: vi.fn().mockResolvedValue(undefined),
          addMessage,
          generateResponse,
          claimResponseStream,
          claimChat,
          releaseResponseStreamClaim,
          toast
        })
      )
      let accepted = false
      await act(async () => {
        accepted = await result.current.sendMessage()
      })
      return { accepted, addMessage, clearSentDraft, generateResponse, toast }
    }
    beforeEach(() => {
      chatSessionStore.setState({ currentSessionId: "session-1" })
    })
    afterEach(() => {
      chatSessionStore.setState({ currentSessionId: null })
    })

    it("sends the earlier messages with the question", async () => {
      readShownMessages.mockResolvedValueOnce(earlier)
      const { accepted, generateResponse } = await send()

      expect(accepted).toBe(true)
      expect(claimChat).toHaveBeenCalledExactlyOnceWith(
        expect.any(Symbol),
        "session-1",
        earlier
      )
      expect(
        generateResponse.mock.calls[0][2].map(
          ({ content }: ChatMessage) => content
        )
      ).toEqual(["Earlier question", "Earlier answer", "Follow-up"])
    })

    it("saves nothing and keeps the draft when they cannot be read", async () => {
      readShownMessages.mockRejectedValueOnce(new Error("did not load"))
      const { accepted, addMessage, clearSentDraft, toast } = await send()

      expect(accepted).toBe(false)
      expect(addMessage).not.toHaveBeenCalled()
      expect(clearSentDraft).not.toHaveBeenCalled()
      expect(toast).toHaveBeenCalledOnce()
    })
  })

  it("does not report success when response submission is rejected", async () => {
    const releaseClaim = vi.fn()
    chatInputStore.setState({ input: "question" })
    const { result } = renderHook(() =>
      useChatTurnController({
        config: baseConfig as any,
        clearSentDraft: vi.fn(),
        selectedTabIds: [],
        contextText: "",
        tabDocuments: [],
        messages: [],
        setIsLoading: vi.fn(),
        setIsStreaming: vi.fn(),
        ensureSessionId: vi.fn().mockResolvedValue("session-1"),
        autoRenameSession: vi.fn().mockResolvedValue(undefined),
        addMessage: vi.fn().mockResolvedValue(1),
        generateResponse: vi.fn().mockResolvedValue(false),
        claimResponseStream,
        claimChat,
        releaseResponseStreamClaim: releaseClaim,
        toast: vi.fn()
      })
    )

    let accepted = true
    await act(async () => {
      accepted = await result.current.sendMessage()
    })

    expect(accepted).toBe(false)
    expect(releaseClaim).toHaveBeenCalledWith(expect.any(Symbol))
  })
})
