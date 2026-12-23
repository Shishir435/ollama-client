import { beforeEach, describe, expect, it, vi } from "vitest"
import { browser } from "@/lib/browser-api"
import { vectorDb } from "@/lib/embeddings/db"
import {
  getContextOverrides,
  getFileMetadataByMessageIds,
  getMessage
} from "@/lib/repositories/chat-history"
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
vi.mock("@/lib/repositories/turn-runs", () => ({
  getContextReceiptForMessage: vi.fn()
}))
vi.mock("@/lib/browser-api", () => ({ browser: { tabs: { get: vi.fn() } } }))
vi.mock("@/lib/tools/internal/tab-utils", () => ({
  readTabContent: vi.fn(),
  requestPageContentWithRecovery: vi.fn()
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
  fileIds: []
}
describe("replaying recorded evidence", () => {
  beforeEach(() => {
    vi.clearAllMocks()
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
  it("restores a page a follow-up quoted, without claiming it was added", async () => {
    const page = { address: "hash-a", view: "hash-v" }
    const followUp = { ...options, hasTabContext: false, tabDocuments: [] }
    const selection = await captureContextSelection(followUp, policy, [
      { id: "7", title: "Page", content: "page", page }
    ])
    vi.mocked(getContextReceiptForMessage).mockResolvedValue({
      selection,
      sources: []
    } as never)
    const replay = { ...followUp, replayOfUserMessageId: 1 }
    const read = vi.mocked(requestPageContentWithRecovery)
    read.mockResolvedValue({ html: "page" } as never)
    expect(await restoreReplayContext(replay)).toMatchObject({
      hasTabContext: false,
      tabDocuments: [{ id: "7", content: "page", page }]
    })
    expect(read.mock.lastCall?.[2]).toMatchObject({ alreadyScrolled: true })
    read.mockResolvedValue({ html: "changed" } as never)
    await expect(restoreReplayContext(replay)).rejects.toThrow()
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
