import { beforeEach, describe, expect, it, vi } from "vitest"
import { vectorDb } from "@/lib/embeddings/db"
import { generateEmbedding } from "@/protocol/embedding-client"
import {
  documentChunkCount,
  documentChunkCounts,
  outdatedDocuments,
  documentPreview,
  findDocuments,
  reindexDocument,
  removeDocument
} from "../document-library"
import { knowledgeDb } from "../knowledge-sets"

vi.mock("@/lib/repositories/ingestion-runs", () => ({
  listIncompleteIngestionRuns: async () => [{ fileId: "busy" }]
}))
vi.mock("@/protocol/embedding-client", () => ({ generateEmbedding: vi.fn() }))
vi.mock("@/lib/embeddings/config", () => ({
  getEmbeddingConfig: async () => ({ maxStorageSize: 100 })
}))

const embed = vi.mocked(generateEmbedding)
describe("document library", () => {
  beforeEach(async () => {
    embed.mockReset().mockResolvedValue({
      model: "new",
      providerId: "local",
      embedding: [0, 1]
    })
    await vectorDb.vectors.clear()
    await vectorDb.embeddingState.clear()
    await knowledgeDb.knowledgeFiles.clear()
    await knowledgeDb.knowledgeFiles.put({
      id: "a",
      fileName: "notes.txt",
      fileSize: 78,
      fileType: "text/plain",
      knowledgeSetId: "default",
      createdAt: 1
    })
    await vectorDb.vectors.bulkAdd(
      ["First passage", "Second passage", "Other file", "Private chat"].map(
        (content, i) => ({
          id: i + 1,
          content,
          embedding: [1, 0],
          metadata: {
            fileId: i === 2 ? "b" : "a",
            type: i === 3 ? ("chat" as const) : ("file" as const),
            source: "fixture",
            timestamp: 1,
            embeddingModel: "old",
            page: i + 1
          }
        })
      )
    )
  })
  it("counts only saved, nonempty file passages for library rows", async () => {
    expect(await documentChunkCount("a")).toBe(2)
    await vectorDb.vectors.update(1, { content: "  " })
    await vectorDb.vectors.delete(2)
    expect(await documentChunkCount("a")).toBe(0)
    await vectorDb.vectors.clear()
    expect(await knowledgeDb.knowledgeFiles.get("a")).toBeDefined()
    expect(await documentChunkCount("a")).toBe(0)
  })
  it("counts passages per file from keys and flags files from an older model", async () => {
    const counts = await documentChunkCounts()
    expect(counts.get("b")).toBe(1)
    expect(counts.get("a")).toBeGreaterThanOrEqual(2)
    await vectorDb.vectors.update(3, {
      "metadata.embeddingModel": "new",
      "metadata.timestamp": 9
    })
    expect(await outdatedDocuments(["a", "b"])).toEqual(new Set(["a"]))
  })
  it("compares files with the active embedding model when it is known", async () => {
    expect(await outdatedDocuments(["a", "b"])).toEqual(new Set())
    expect(
      await outdatedDocuments(["a", "b"], { embeddingModel: "new" })
    ).toEqual(new Set(["a", "b"]))
  })
  it("searches file passages locally and excludes chat rows", async () => {
    const controller = new AbortController()
    expect(await documentPreview("a")).toBe("First passage\n\nSecond passage")
    expect(await findDocuments("SECOND", controller.signal)).toEqual({
      matches: new Map([["a", "Second passage"]]),
      complete: true
    })
    expect(
      (await findDocuments("private", controller.signal)).matches.size
    ).toBe(0)
    controller.abort()
    expect(
      (await findDocuments("passage", controller.signal)).matches.size
    ).toBe(0)
    expect(embed).not.toHaveBeenCalled()
  })
  it("reports a search that stopped at the match cap", async () => {
    await vectorDb.vectors.bulkAdd(
      Array.from({ length: 101 }, (_, i) => ({
        id: 100 + i,
        content: "shared term",
        embedding: [1, 0],
        metadata: {
          fileId: `many-${i}`,
          type: "file" as const,
          source: "fixture",
          timestamp: 1
        }
      }))
    )
    const result = await findDocuments("shared", new AbortController().signal)
    expect(result.matches.size).toBe(100)
    expect(result.complete).toBe(false)
  })
  it("preserves the entire old index on failure and retries with stable citation ids", async () => {
    embed
      .mockResolvedValueOnce({
        model: "new",
        providerId: "local",
        embedding: [0, 1]
      })
      .mockResolvedValueOnce({ error: "offline" })
    const progress = vi.fn()
    await expect(reindexDocument("a", progress)).rejects.toThrow("offline")
    expect((await vectorDb.vectors.get(1))?.metadata.embeddingModel).toBe("old")
    await reindexDocument("a", progress)
    expect(progress).toHaveBeenLastCalledWith(2, 2)
    expect(await vectorDb.vectors.get(2)).toMatchObject({
      content: "Second passage",
      metadata: { embeddingModel: "new", page: 2 }
    })
    expect((await vectorDb.vectors.get(3))?.metadata.embeddingModel).toBe("old")
    expect(
      (await knowledgeDb.knowledgeFiles.get("a"))?.lastEmbeddedAt
    ).toBeGreaterThan(0)
  })
  it("rejects concurrent ingestion and removes just one document", async () => {
    await expect(removeDocument("busy")).rejects.toThrow("Indexing")
    await removeDocument("a")
    expect(await knowledgeDb.knowledgeFiles.get("a")).toBeUndefined()
    expect(await vectorDb.vectors.toCollection().primaryKeys()).toEqual([3, 4])
  })
  it("re-embeds passages whose library entry is gone", async () => {
    await reindexDocument("b", vi.fn())
    expect((await vectorDb.vectors.get(3))?.metadata.embeddingModel).toBe("new")
  })
})
