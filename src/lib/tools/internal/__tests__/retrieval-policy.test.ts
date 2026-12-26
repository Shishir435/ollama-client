import type { RetrievalPolicy } from "@ollama-client/contracts/context"
import { beforeEach, describe, expect, it, vi } from "vitest"
import {
  retrieveContextEnhanced,
  formatEnhancedResults
} from "@/application/context/rag/rag-pipeline"
import {
  currentRetrievalPolicy,
  resolveRetrievalPolicy
} from "@/application/context/retrieval-policy"
import {
  getActiveKnowledgeSet,
  getKnowledgeSetFileIds
} from "@/lib/knowledge/knowledge-sets"
import {
  getAttachedFileIds,
  getContextOverrides
} from "@/lib/repositories/chat-history"
import { readSetting } from "@/lib/storage/setting-access"
import { SETTINGS } from "@/lib/storage/settings"
import { runFileSearch } from "../file-search-tool"
import { runRagSearch } from "../rag-search-tool"

const passages = vi.hoisted(() => new Map<string, number>())
const indexing = vi.hoisted(() => ({ fileIds: [] as string[] }))
vi.mock("@/lib/embeddings/db", () => ({
  vectorDb: {
    vectors: {
      where: () => ({
        equals: (fileId: string) => ({
          count: async () => passages.get(fileId) ?? 0
        })
      })
    }
  }
}))
vi.mock("@/lib/repositories/ingestion-runs", () => ({
  listIncompleteIngestionRuns: async () =>
    indexing.fileIds.map((fileId) => ({ fileId }))
}))
vi.mock("@/lib/storage/setting-access", () => ({ readSetting: vi.fn() }))
vi.mock("@/lib/repositories/chat-history", () => ({
  getContextOverrides: vi.fn(async () => ({})),
  getAttachedFileIds: vi.fn(async () => [])
}))
vi.mock("@/lib/knowledge/knowledge-sets", () => ({
  DEFAULT_KNOWLEDGE_SET_ID: "default",
  getActiveKnowledgeSet: vi.fn(),
  getKnowledgeSetFileIds: vi.fn(async () => ["allowed-file"])
}))
vi.mock("@/application/context/rag/rag-pipeline", () => ({
  retrieveContextEnhanced: vi.fn(),
  formatEnhancedResults: vi.fn(() => ({
    formattedContext: "allowed",
    sources: []
  }))
}))

const policy: RetrievalPolicy = {
  memoryEnabled: true,
  ragEnabled: true,
  groundedOnlyMode: false,
  fileIds: ["allowed-file"]
}
describe("turn-scoped retrieval tools", () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(readSetting).mockResolvedValue(true)
    vi.mocked(retrieveContextEnhanced).mockResolvedValue([])
  })
  it("keeps the default set out of the automatic corpus", async () => {
    vi.mocked(getActiveKnowledgeSet).mockResolvedValueOnce({
      id: "default"
    } as never)
    const resolved = await resolveRetrievalPolicy({
      memoryEnabled: true,
      groundedOnlyMode: false
    })
    expect(resolved.fileIds).toEqual([])
    expect(resolved.knowledgeSetId).toBeUndefined()
    expect(getKnowledgeSetFileIds).not.toHaveBeenCalled()
  })

  describe("a follow-up that attaches nothing", () => {
    const messages = [
      { attachments: [{ fileId: "report" }, { fileId: "deleted" }] },
      {},
      { attachments: [{ fileId: "new" }, { fileId: "report" }] }
    ] as never
    const followUp = {
      messages,
      memoryEnabled: true,
      groundedOnlyMode: false
    }
    beforeEach(() => {
      passages.clear()
      passages.set("report", 12)
      indexing.fileIds = ["new"]
      vi.mocked(getActiveKnowledgeSet).mockResolvedValue({
        id: "default"
      } as never)
    })

    it("keeps the chat's files that can still be searched", async () => {
      const resolved = await resolveRetrievalPolicy(followUp)
      expect(resolved.fileIds).toEqual(["report", "new"])
      expect(resolved.knowledgeSetId).toBeUndefined()
    })

    it("finds a file older than the messages the panel has loaded", async () => {
      passages.set("old", 3)
      vi.mocked(getAttachedFileIds).mockResolvedValueOnce(["old", "report"])
      const resolved = await resolveRetrievalPolicy({
        ...followUp,
        sessionId: "chat-1",
        messages: [
          { id: 60, attachments: [{ fileId: "report" }] },
          { id: 61 }
        ] as never
      })
      expect(getAttachedFileIds).toHaveBeenCalledWith("chat-1", 61)
      expect(resolved.fileIds).toEqual(["old", "report"])
    })

    it("uses only the new file once one is attached", async () => {
      passages.set("other", 1)
      const resolved = await resolveRetrievalPolicy({
        ...followUp,
        files: [{ text: "", metadata: { fileName: "b", fileId: "other" } }]
      })
      expect(resolved.fileIds).toEqual(["other"])
    })

    it("searches nothing for an attached file that was never embedded", async () => {
      const resolved = await resolveRetrievalPolicy({
        ...followUp,
        files: [{ text: "", metadata: { fileName: "b", fileId: "other" } }]
      })
      expect(resolved.fileIds).toEqual([])
    })

    it("leaves the scope to a chosen knowledge set", async () => {
      vi.mocked(getActiveKnowledgeSet).mockResolvedValue({
        id: "set-1"
      } as never)
      const resolved = await resolveRetrievalPolicy(followUp)
      expect(resolved.fileIds).toEqual(["allowed-file"])
      expect(resolved.knowledgeSetId).toBe("set-1")
    })

    it("searches nothing while knowledge is off", async () => {
      vi.mocked(readSetting).mockImplementation(async (setting) =>
        setting === SETTINGS.USE_RAG ? false : (true as never)
      )
      expect((await resolveRetrievalPolicy(followUp)).fileIds).toEqual([])
    })
  })

  it("follows the chat's own knowledge switch over the device default", async () => {
    vi.mocked(getActiveKnowledgeSet).mockResolvedValue({
      id: "default"
    } as never)
    vi.mocked(readSetting).mockImplementation(async (setting) =>
      setting === SETTINGS.USE_RAG ? false : (true as never)
    )
    vi.mocked(getContextOverrides).mockResolvedValue({ knowledge: true })
    const resolved = await resolveRetrievalPolicy({
      sessionId: "chat-1",
      memoryEnabled: true,
      groundedOnlyMode: false
    })
    expect(resolved).toMatchObject({ ragEnabled: true, sessionId: "chat-1" })

    vi.mocked(getContextOverrides).mockResolvedValue({ knowledge: false })
    expect(
      (await currentRetrievalPolicy(resolved))?.ragEnabled,
      "a chat that switches knowledge off mid-turn stops retrieval"
    ).toBe(false)

    const { sessionId: _unbound, ...legacy } = resolved
    expect(
      (await currentRetrievalPolicy(legacy, undefined, "chat-1"))?.ragEnabled,
      "a policy stored before it named its chat answers to the chat given"
    ).toBe(false)
  })

  it("refuses memory when disabled while allowing scoped file search", async () => {
    vi.mocked(readSetting).mockImplementation(async (setting) =>
      setting === SETTINGS.MEMORY_ENABLED ? false : (true as never)
    )
    expect(
      (await runRagSearch({ query: "canary" }, { retrievalPolicy: policy }))
        .isError
    ).toBe(true)
    expect(retrieveContextEnhanced).not.toHaveBeenCalled()
    await runFileSearch({ query: "document" }, { retrievalPolicy: policy })
    expect(retrieveContextEnhanced).toHaveBeenCalledWith(
      "document",
      expect.objectContaining({
        fileId: ["allowed-file"],
        includeMemory: false
      })
    )
  })
  it.each([
    undefined,
    { ...policy, fileIds: [] },
    { ...policy, groundedOnlyMode: true }
  ])(
    "never turns an absent or forbidden file scope into the whole corpus",
    async (retrievalPolicy) => {
      expect(
        (await runFileSearch({ query: "canary" }, { retrievalPolicy })).isError
      ).toBe(true)
      expect(retrieveContextEnhanced).not.toHaveBeenCalled()
    }
  )
  it("rejects an already aborted turn before any retrieval", async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(
      runFileSearch(
        { query: "canary" },
        { retrievalPolicy: policy, signal: controller.signal }
      )
    ).rejects.toThrow()
    expect(retrieveContextEnhanced).not.toHaveBeenCalled()
  })
  it("withholds a result if memory was disabled while retrieval ran", async () => {
    vi.mocked(retrieveContextEnhanced).mockImplementation(async () => {
      vi.mocked(readSetting).mockResolvedValue(false)
      return [
        {
          document: {
            id: 1,
            content: "SECRET-CANARY",
            embedding: [1],
            metadata: { source: "chat", type: "chat", timestamp: 1 }
          },
          score: 1
        }
      ]
    })
    const result = await runRagSearch(
      { query: "canary" },
      { retrievalPolicy: policy }
    )
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result)).not.toContain("SECRET-CANARY")
    expect(formatEnhancedResults).not.toHaveBeenCalled()
  })
})
