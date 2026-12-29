import { beforeEach, describe, expect, it, vi } from "vitest"
import { browser } from "@/lib/browser-api"
import { vectorDb } from "@/lib/embeddings/db"
import { identifyPage } from "@/lib/page-identity"
import {
  getContextOverrides,
  getFileMetadataByMessageIds,
  getMessage
} from "@/lib/repositories/chat-history"
import { isImportedMessage } from "@/lib/repositories/imported-chats"
import { getContextReceiptForMessage } from "@/lib/repositories/turn-runs"
import {
  readTabContent,
  requestPageContentWithRecovery
} from "@/lib/tools/internal/tab-utils"
import type { BuildRagContextOptions } from "../build-context"
import {
  captureContextSelection,
  restoreReplayContext
} from "../context-replay"

vi.mock("@/lib/knowledge/knowledge-sets", () => ({
  getKnowledgeSetFileIds: vi.fn(async () => ["set-file"])
}))
vi.mock("@/lib/repositories/chat-history", () => ({
  getContextOverrides: vi.fn(async () => ({})),
  getMessage: vi.fn(),
  getFileMetadataByMessageIds: vi.fn(async () => [])
}))
vi.mock("@/lib/repositories/imported-chats", () => ({
  isImportedMessage: vi.fn(async () => false)
}))
vi.mock("@/lib/repositories/turn-runs", () => ({
  getContextReceiptForMessage: vi.fn()
}))
vi.mock("@/lib/browser-api", () => ({ browser: { tabs: { get: vi.fn() } } }))
vi.mock("@/lib/tools/internal/tab-utils", () => ({
  classifyTabAccess: vi.fn(async () => "ok"),
  readTabContent: vi.fn(),
  requestPageContentWithRecovery: vi.fn()
}))
vi.mock("@/lib/repositories/ingestion-runs", () => ({
  listIncompleteIngestionRuns: vi.fn(async () => [])
}))
vi.mock("@/lib/workspaces/catalog", async (original) => ({
  ...(await original<typeof import("@/lib/workspaces/catalog")>()),
  workspaceFor: vi.fn(async () => undefined)
}))
vi.mock("@/lib/storage/setting-access", () => ({
  readSetting: vi.fn(async () => true)
}))
const stored = vi.hoisted(() => new Map<string, unknown[]>())
vi.mock("@/lib/embeddings/db", () => ({
  vectorDb: {
    vectors: {
      get: vi.fn(),
      where: () => ({
        equals: (fileId: string) => ({
          count: async () => stored.get(fileId)?.length ?? 0,
          sortBy: async () => stored.get(fileId) ?? []
        })
      })
    }
  }
}))

const options: BuildRagContextOptions = {
  rawInput: "Question",
  messages: [],
  hasTabContext: true,
  contextText: "page",
  tabDocuments: [{ id: "7", title: "Page", content: "page" }],
  memoryEnabled: false,
  groundedOnlyMode: true,
  maxTabContextChars: 1000,
  maxRagContextChars: 2000,
  selectedModel: "test",
  selectedModelRef: null
}
const policy = {
  memoryEnabled: false,
  ragEnabled: true,
  groundedOnlyMode: true,
  fileIds: [] as string[]
}
describe("replaying recorded evidence", () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(browser.tabs.get).mockResolvedValue({
      id: 7,
      url: "https://example.com/original"
    } as never)
    vi.mocked(readTabContent).mockResolvedValue({ html: "page" } as never)
  })
  it("restores the original page-only scope and its limits", async () => {
    const selection = await captureContextSelection(options, policy)
    vi.mocked(getContextReceiptForMessage).mockResolvedValue({
      selection,
      sources: []
    } as never)
    const restored = await restoreReplayContext({
      ...options,
      replayOfUserMessageId: 1,
      hasTabContext: false,
      tabDocuments: [],
      groundedOnlyMode: false,
      maxRagContextChars: 99999
    })
    expect(restored).toMatchObject({
      hasTabContext: true,
      groundedOnlyMode: true,
      maxRagContextChars: 2000,
      tabDocuments: [{ id: "7", content: "page" }],
      retrievalPolicy: policy
    })
    expect(JSON.stringify(selection)).not.toContain("https://example.com")
  })
  it("leaves a page from an earlier message to be looked up again", async () => {
    const page = { address: "hash-a", view: "hash-v" }
    const followUp = { ...options, hasTabContext: false, tabDocuments: [] }
    const selection = await captureContextSelection(followUp, policy, [
      { id: "7", title: "Page", content: "page", page }
    ])
    vi.mocked(getContextReceiptForMessage).mockResolvedValue({
      selection,
      sources: []
    } as never)
    vi.mocked(browser.tabs.get).mockRejectedValue(new Error("closed"))
    expect(
      await restoreReplayContext(
        { ...followUp, replayOfUserMessageId: 1 },
        "chat-1"
      )
    ).toMatchObject({ hasTabContext: false, tabDocuments: [] })
    expect(readTabContent).not.toHaveBeenCalled()
  })
  it("restores an attached file, and an earlier one as search scope only", async () => {
    const chunk = (fileId: string) => ({
      content: `text of ${fileId}`,
      metadata: { fileId, title: fileId, chunkIndex: 0 }
    })
    stored.set("attached", [chunk("attached")])
    stored.set("earlier", [chunk("earlier")])
    vi.mocked(getFileMetadataByMessageIds).mockResolvedValueOnce([
      { fileId: "attached" }
    ] as never)
    const textOnly = { ...options, hasTabContext: false, tabDocuments: [] }
    const selection = await captureContextSelection(textOnly, {
      ...policy,
      groundedOnlyMode: false,
      fileIds: ["attached", "earlier"]
    })
    vi.mocked(getContextReceiptForMessage).mockResolvedValue({
      selection,
      sources: []
    } as never)
    const restored = await restoreReplayContext({
      ...textOnly,
      replayOfUserMessageId: 1
    })
    expect(restored.files?.map((file) => file.metadata.fileId)).toEqual([
      "attached"
    ])
    expect(restored.retrievalPolicy?.fileIds).toEqual(["attached", "earlier"])
    stored.clear()
  })
  it.each([
    ["Page", { tabs: false }],
    ["knowledge, on a receipt that never named its chat", { knowledge: false }]
  ])(
    "does not restore what the chat has since switched off: %s",
    async (_name, overrides) => {
      const selection = await captureContextSelection(options, policy)
      expect(selection.policy.sessionId).toBeUndefined()
      vi.mocked(getContextReceiptForMessage).mockResolvedValue({
        selection,
        sources: []
      } as never)
      vi.mocked(getContextOverrides).mockResolvedValue(overrides)
      await expect(
        restoreReplayContext({ ...options, replayOfUserMessageId: 1 }, "chat-1")
      ).rejects.toThrow()
      expect(readTabContent).not.toHaveBeenCalled()
      vi.mocked(getContextOverrides).mockResolvedValue({})
    }
  )

  const legacyReceipt = (overrides: Record<string, unknown> = {}) =>
    ({
      sources: [],
      prompt: { tabContextLength: 0, ragContextLength: 0 },
      ...overrides
    }) as never
  it("replays a legacy text-only turn without the current sources", async () => {
    vi.mocked(getContextReceiptForMessage).mockResolvedValue(legacyReceipt())
    const restored = await restoreReplayContext({
      ...options,
      replayOfUserMessageId: 1
    })
    expect(restored).toMatchObject({
      hasTabContext: false,
      tabDocuments: [],
      files: [],
      memoryEnabled: false,
      retrievalPolicy: { ragEnabled: false, fileIds: [] }
    })
  })
  it.each([
    ["no receipt", undefined],
    [
      "recorded sources",
      legacyReceipt({ sources: [{ id: 1, source: "file", excerpt: "x" }] })
    ],
    [
      "page context",
      legacyReceipt({ prompt: { tabContextLength: 5, ragContextLength: 0 } })
    ]
  ])("refuses a legacy turn with %s", async (_name, receipt) => {
    vi.mocked(getContextReceiptForMessage).mockResolvedValue(receipt)
    await expect(
      restoreReplayContext({ ...options, replayOfUserMessageId: 1 })
    ).rejects.toThrow(/current context/)
  })
  it("replays an imported message, which never had sources here, as text", async () => {
    vi.mocked(getContextReceiptForMessage).mockResolvedValue(undefined)
    vi.mocked(getFileMetadataByMessageIds).mockResolvedValue([])
    vi.mocked(isImportedMessage).mockResolvedValue(true)
    expect(
      await restoreReplayContext({ ...options, replayOfUserMessageId: 1 })
    ).toMatchObject({
      hasTabContext: false,
      tabDocuments: [],
      contextText: "",
      memoryEnabled: false,
      retrievalPolicy: { memoryEnabled: false, ragEnabled: false, fileIds: [] }
    })
    expect(isImportedMessage).toHaveBeenCalledExactlyOnceWith(1)
  })
  it("refuses a legacy turn whose message carried attachments", async () => {
    vi.mocked(getContextReceiptForMessage).mockResolvedValue(legacyReceipt())
    vi.mocked(getFileMetadataByMessageIds).mockResolvedValueOnce([
      { id: 1 } as never
    ])
    await expect(
      restoreReplayContext({ ...options, replayOfUserMessageId: 1 })
    ).rejects.toThrow(/current context/)
  })
  it("asks before using a tab that has navigated", async () => {
    const selection = await captureContextSelection(options, policy)
    vi.mocked(getContextReceiptForMessage).mockResolvedValue({
      selection,
      sources: []
    } as never)
    vi.mocked(browser.tabs.get).mockResolvedValue({
      id: 7,
      url: "https://example.com/other"
    } as never)
    await expect(
      restoreReplayContext({ ...options, replayOfUserMessageId: 1 })
    ).rejects.toThrow(/current context/)
  })
  it.each(["deleted", "edited"])(
    "refuses %s memory evidence instead of searching again",
    async (status) => {
      vi.mocked(getContextReceiptForMessage).mockResolvedValue({
        selection: {
          policy: { ...policy, memoryEnabled: true, groundedOnlyMode: false },
          hasTabContext: false,
          tabs: [],
          maxTabContextChars: 1000,
          maxRagContextChars: 2000
        },
        sources: [
          { id: 12, source: "memory", excerpt: "Remembered preference" }
        ]
      } as never)
      vi.mocked(vectorDb.vectors.get).mockResolvedValue(
        status === "deleted"
          ? undefined
          : ({
              content: "Remembered preference",
              metadata: {
                type: "chat",
                messageId: 1,
                messageRevision: "old-revision"
              }
            } as never)
      )
      vi.mocked(getMessage).mockResolvedValue({
        content: "Corrected preference",
        role: "user",
        sessionId: "chat",
        timestamp: 1
      })
      await expect(
        restoreReplayContext({ ...options, replayOfUserMessageId: 1 })
      ).rejects.toThrow(/original sources/)
    }
  )
  it("does not replace a deleted file with a global search", async () => {
    vi.mocked(getContextReceiptForMessage).mockResolvedValue({
      selection: {
        policy: {
          ...policy,
          groundedOnlyMode: false,
          fileIds: ["deleted-file"]
        },
        hasTabContext: false,
        tabs: [],
        maxTabContextChars: 1000,
        maxRagContextChars: 2000
      },
      sources: []
    } as never)
    await expect(
      restoreReplayContext({ ...options, replayOfUserMessageId: 1 })
    ).rejects.toThrow(/original sources/)
  })
  it("validates knowledge-set chunks without constructing a full-file fallback", async () => {
    const sortBy = vi.fn()
    vi.spyOn(vectorDb.vectors, "where").mockReturnValue({
      equals: () => ({ count: async () => 1, sortBy })
    } as never)
    vi.mocked(vectorDb.vectors.get).mockResolvedValue({
      content: "selected chunk",
      metadata: { fileId: "set-file", type: "file" }
    } as never)
    vi.mocked(getContextReceiptForMessage).mockResolvedValue({
      selection: {
        policy: {
          ...policy,
          groundedOnlyMode: false,
          knowledgeSetId: "selected-set",
          fileIds: ["set-file"]
        },
        hasTabContext: false,
        tabs: [],
        maxTabContextChars: 1000,
        maxRagContextChars: 2000
      },
      sources: [
        { id: 4, fileId: "set-file", source: "file", excerpt: "selected chunk" }
      ]
    } as never)
    const restored = await restoreReplayContext({
      ...options,
      replayOfUserMessageId: 1
    })
    expect(restored.files).toEqual([])
    expect(sortBy).not.toHaveBeenCalled()
  })
})

describe("sending an edited message", () => {
  const URL = "https://example.com/original"
  const chunk = (fileId: string) => ({
    content: `text of ${fileId}`,
    metadata: { fileId, title: `${fileId}.pdf`, chunkIndex: 0 }
  })
  const edited: BuildRagContextOptions = {
    ...options,
    rawInput: "Edited question",
    hasTabContext: false,
    contextText: "",
    tabDocuments: [],
    groundedOnlyMode: false,
    replayOfUserMessageId: 2,
    editedFromMessageId: 1
  }
  const identity = () => identifyPage("chat-1", { url: URL, title: "Page" })
  /** What the original message recorded, by the id it is looked up with. */
  const original = async (
    changes: Partial<BuildRagContextOptions> = {},
    policyChanges: Partial<typeof policy> = {}
  ) => {
    const selection = await captureContextSelection(
      { ...options, ...changes },
      { ...policy, groundedOnlyMode: false, ...policyChanges }
    )
    vi.mocked(getContextReceiptForMessage).mockImplementation(async (id) =>
      id === 1 ? ({ selection, sources: [] } as never) : undefined
    )
  }
  const send = () => restoreReplayContext(edited, "chat-1")

  beforeEach(() => {
    vi.resetAllMocks()
    stored.clear()
    vi.mocked(vectorDb.vectors.where).mockRestore?.()
    vi.mocked(getContextOverrides).mockResolvedValue({})
    vi.mocked(getContextReceiptForMessage).mockResolvedValue(undefined)
    vi.mocked(getFileMetadataByMessageIds).mockResolvedValue([])
    vi.mocked(browser.tabs.get).mockResolvedValue({
      id: 7,
      url: URL,
      title: "Page"
    } as never)
    vi.mocked(readTabContent).mockResolvedValue({ html: "page" } as never)
    vi.mocked(requestPageContentWithRecovery).mockResolvedValue({
      success: true,
      html: "page as it is now"
    } as never)
  })

  it("works when the original has no receipt, with the files it brought", async () => {
    stored.set("doc", [chunk("doc")])
    vi.mocked(getFileMetadataByMessageIds).mockImplementation(async (ids) =>
      ids[0] === 2
        ? ([
            { fileId: "doc", fileName: "doc.pdf", fileType: "application/pdf" },
            { fileId: "gone", fileName: "x.pdf", fileType: "application/pdf" },
            { fileId: "img", fileName: "a.png", fileType: "image/png" }
          ] as never)
        : []
    )
    const sent = await send()
    expect(sent.files).toEqual([
      {
        text: "text of doc",
        pages: undefined,
        metadata: { fileId: "doc", fileName: "doc.pdf" }
      }
    ])
    expect(sent.retrievalPolicy).toBeUndefined()
    expect(sent.rawInput).toBe("Edited question")
  })

  it("keeps the recorded scope, without files deleted since", async () => {
    stored.set("earlier", [chunk("earlier")])
    await original(
      { hasTabContext: false, tabDocuments: [] },
      { groundedOnlyMode: true, fileIds: ["earlier", "gone"] }
    )
    expect(await send()).toMatchObject({
      files: [],
      groundedOnlyMode: true,
      retrievalPolicy: { groundedOnlyMode: true, fileIds: ["earlier"] }
    })
  })

  it("drops what the chat has switched off since", async () => {
    await original()
    vi.mocked(getContextOverrides).mockResolvedValue({
      tabs: false,
      knowledge: false
    })
    expect(await send()).toMatchObject({
      hasTabContext: false,
      tabDocuments: [],
      retrievalPolicy: { ragEnabled: false }
    })
    expect(requestPageContentWithRecovery).not.toHaveBeenCalled()
    expect(readTabContent).not.toHaveBeenCalled()
  })

  it("reads the chosen page again even when its text has changed", async () => {
    const page = await identity()
    await original({ tabDocuments: [{ ...options.tabDocuments[0], page }] })
    expect(await send()).toMatchObject({
      hasTabContext: true,
      contextText: "page as it is now",
      tabDocuments: [{ id: "7", content: "page as it is now", page }]
    })
  })

  it.each([
    ["closed", undefined, []],
    ["on another page", { url: "https://bank.example/", title: "Bank" }, []],
    ["unticked", { url: URL, title: "Page" }, [identity]]
  ])("goes without a page whose tab is %s", async (_name, tab, stops) => {
    await original({
      tabDocuments: [{ ...options.tabDocuments[0], page: await identity() }]
    })
    if (tab) vi.mocked(browser.tabs.get).mockResolvedValue(tab as never)
    else vi.mocked(browser.tabs.get).mockRejectedValue(new Error("No tab"))
    vi.mocked(getContextOverrides).mockResolvedValue({
      stoppedPages: await Promise.all(stops.map((stop) => stop()))
    })
    expect(await send()).toMatchObject({
      hasTabContext: false,
      contextText: "",
      tabDocuments: []
    })
    expect(requestPageContentWithRecovery).not.toHaveBeenCalled()
  })

  it("knows a page saved before pages were marked by its text only", async () => {
    await original()
    expect(await send()).toMatchObject({
      hasTabContext: true,
      tabDocuments: [{ id: "7", content: "page", page: await identity() }]
    })
    vi.mocked(readTabContent).mockResolvedValue({ html: "changed" } as never)
    expect(await send()).toMatchObject({ hasTabContext: false })
    vi.mocked(getContextOverrides).mockResolvedValue({
      stoppedPages: [await identity()]
    })
    vi.mocked(readTabContent).mockClear()
    await send()
    expect(readTabContent).not.toHaveBeenCalled()
  })

  it.each([
    ["marked when it was used", async () => ({ page: await identity() })],
    ["saved before pages were marked", async () => ({})]
  ])(
    "does not read an unticked page to regenerate: %s",
    async (_name, mark) => {
      await original({
        tabDocuments: [{ ...options.tabDocuments[0], ...(await mark()) }]
      })
      const regenerate = () =>
        restoreReplayContext(
          {
            ...edited,
            replayOfUserMessageId: 1,
            editedFromMessageId: undefined
          },
          "chat-1"
        )
      expect(await regenerate()).toMatchObject({ hasTabContext: true })
      vi.mocked(readTabContent).mockClear()
      vi.mocked(getContextOverrides).mockResolvedValue({
        stoppedPages: [await identity()]
      })
      await expect(regenerate()).rejects.toThrow(/original sources/)
      expect(readTabContent).not.toHaveBeenCalled()
    }
  )

  it("does not loosen a regenerate of the original", async () => {
    await original({
      tabDocuments: [{ ...options.tabDocuments[0], page: await identity() }]
    })
    vi.mocked(readTabContent).mockResolvedValue({ html: "changed" } as never)
    await expect(
      restoreReplayContext(
        {
          ...edited,
          replayOfUserMessageId: 1,
          editedFromMessageId: undefined
        },
        "chat-1"
      )
    ).rejects.toThrow(/original sources/)
  })
})
