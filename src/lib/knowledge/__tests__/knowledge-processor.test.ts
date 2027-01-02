import { describe, expect, it, vi } from "vitest"
import * as chunker from "@/lib/embeddings/chunker"
import { getEmbeddingConfig } from "@/lib/embeddings/config"
import * as vectorStore from "@/lib/embeddings/vector-store"
import { processKnowledge, processKnowledgeBatch } from "../knowledge-processor"

// Mock dependencies
vi.mock("@/lib/embeddings/vector-store")
vi.mock("@/lib/embeddings/chunker")
vi.mock("@/lib/embeddings/config", () => ({
  getEmbeddingConfig: vi.fn().mockResolvedValue({
    chunkSize: 500,
    chunkOverlap: 50,
    chunkingStrategy: "markdown"
  })
}))

describe("processKnowledge", () => {
  it("processes document successfully", async () => {
    vi.mocked(chunker.chunkDocuments).mockImplementation(async (docs: any[]) =>
      docs.map((doc) => ({
        pageContent: "chunk1",
        metadata: doc.metadata
      }))
    )
    vi.mocked(vectorStore.fromDocuments).mockResolvedValue([1, 2])

    const onProgress = vi.fn()
    const result = await processKnowledge({
      fileId: "file1",
      fileName: "test.txt",
      content: "content",
      pages: [{ pageNumber: 2, text: "page content" }],
      contentType: "text/plain",
      onProgress
    })

    expect(result.success).toBe(true)
    expect(result.chunkCount).toBe(1)
    expect(chunker.chunkDocuments).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          metadata: expect.objectContaining({ page: 2 })
        })
      ],
      expect.objectContaining({ strategy: "markdown" })
    )
    expect(vectorStore.fromDocuments).toHaveBeenCalled()
    expect(onProgress).toHaveBeenCalledWith(
      expect.objectContaining({ status: "processing" })
    )
    expect(onProgress).toHaveBeenCalledWith(
      expect.objectContaining({ status: "completed" })
    )
  })

  it("refuses a file over the limit before embedding any of it", async () => {
    vi.mocked(vectorStore.fromDocuments).mockClear()
    vi.mocked(getEmbeddingConfig).mockResolvedValueOnce({
      chunkSize: 500,
      chunkOverlap: 50,
      chunkingStrategy: "markdown",
      maxEmbeddingsPerFile: 2
    } as Awaited<ReturnType<typeof getEmbeddingConfig>>)
    vi.mocked(chunker.chunkDocuments).mockResolvedValueOnce(
      ["a", "b", "c"].map((pageContent) => ({ pageContent, metadata: {} }))
    )

    const result = await processKnowledge({
      fileId: "big",
      fileName: "big.txt",
      content: "content",
      contentType: "text/plain"
    })

    expect(result.success).toBe(false)
    expect(result.error).toContain("Maximum embeddings per file (2)")
    expect(vectorStore.fromDocuments).not.toHaveBeenCalled()
  })

  it("handles errors gracefully", async () => {
    vi.mocked(chunker.chunkDocuments).mockRejectedValue(
      new Error("Split error")
    )

    const onProgress = vi.fn()
    const result = await processKnowledge({
      fileId: "file1",
      fileName: "test.txt",
      content: "content",
      contentType: "text/plain",
      onProgress
    })

    expect(result.success).toBe(false)
    expect(result.error).toBe("Split error")
    expect(onProgress).toHaveBeenCalledWith(
      expect.objectContaining({ status: "error" })
    )
  })
})

describe("processKnowledgeBatch", () => {
  it("processes multiple files", async () => {
    // Mock successful processing for both files
    // We can't easily mock processKnowledge directly since it's in the same module
    // But we can rely on the mocked dependencies behaving correctly
    vi.mocked(chunker.chunkDocuments).mockResolvedValue([
      { pageContent: "chunk", metadata: {} }
    ])
    vi.mocked(vectorStore.fromDocuments).mockResolvedValue([1])

    const files = [
      { fileId: "f1", fileName: "1.txt", content: "c1", contentType: "txt" },
      { fileId: "f2", fileName: "2.txt", content: "c2", contentType: "txt" }
    ]

    const onProgress = vi.fn()
    const results = await processKnowledgeBatch(files, onProgress)

    expect(results.size).toBe(2)
    expect(results.get("f1")?.success).toBe(true)
    expect(results.get("f2")?.success).toBe(true)
    expect(chunker.chunkDocuments).toHaveBeenCalledTimes(2)
  })

  it("propagates cancellation between files", async () => {
    vi.mocked(chunker.chunkDocuments).mockResolvedValue([
      { pageContent: "chunk", metadata: {} }
    ])
    vi.mocked(vectorStore.fromDocuments).mockResolvedValue([1])
    const controller = new AbortController()
    const onProgress = vi.fn((_fileId, progress) => {
      if (progress.status === "completed") controller.abort()
    })

    await expect(
      processKnowledgeBatch(
        [
          {
            fileId: "f1",
            fileName: "1.txt",
            content: "c1",
            contentType: "txt"
          },
          { fileId: "f2", fileName: "2.txt", content: "c2", contentType: "txt" }
        ],
        onProgress,
        controller.signal
      )
    ).rejects.toMatchObject({ name: "AbortError" })
  })
})
