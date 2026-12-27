import { beforeEach, describe, expect, it, vi } from "vitest"
import type { VectorDocument } from "@/lib/embeddings/types"
import { formatEnhancedResults, retrieveContextEnhanced } from "../rag-pipeline"

// ─── Mocks for retrieveContextEnhanced tests ─────────────────────────────────
vi.mock("@/application/embeddings/embedding-service", () => ({
  generateEmbedding: vi.fn(),
  cosineSimilarity: (a: number[], b: number[]) =>
    a.reduce((sum, value, i) => sum + value * b[i], 0) /
    (Math.hypot(...a) * Math.hypot(...b))
}))

vi.mock("@/lib/embeddings/search", () => ({
  searchHybrid: vi.fn()
}))

vi.mock("@/lib/embeddings/config", () => ({
  getEmbeddingConfig: vi.fn(async () => ({
    useReranking: false,
    feedbackEnabled: false
  }))
}))

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), error: vi.fn(), verbose: vi.fn(), warn: vi.fn() }
}))

const { rank } = vi.hoisted(() => ({ rank: vi.fn() }))
vi.mock("@/lib/embeddings/native/client", () => ({
  rankWithBundledModel: rank
}))

vi.mock("@/lib/embeddings/feedback-service", () => ({
  feedbackService: { getFeedbackScore: vi.fn(async () => null) }
}))

import { generateEmbedding } from "@/application/embeddings/embedding-service"
import { getEmbeddingConfig } from "@/lib/embeddings/config"
import { feedbackService } from "@/lib/embeddings/feedback-service"
import { searchHybrid } from "@/lib/embeddings/search"

beforeEach(() => {
  vi.resetAllMocks()
  /** No scores: the order search gave stays. */
  rank.mockResolvedValue([])
})

const makeDoc = (id: number, content: string): VectorDocument => ({
  id,
  content,
  embedding: [0.1, 0.2],
  metadata: {
    source: "doc.pdf",
    title: "Doc",
    type: "file",
    timestamp: Date.now()
  }
})

// ─── formatEnhancedResults ───────────────────────────────────────────────────
describe("formatEnhancedResults", () => {
  it("formats context with doc attributes and includes page metadata in sources", () => {
    const document: VectorDocument = {
      id: 7,
      content: "Hello from page 3",
      embedding: [0.1, 0.2],
      metadata: {
        source: "doc.pdf",
        title: "Doc",
        type: "file",
        timestamp: Date.now(),
        page: 3,
        chunkIndex: 1,
        totalChunks: 5
      }
    }

    const { formattedContext, sources } = formatEnhancedResults(
      [{ document, score: 0.876 }],
      1000
    )

    expect(formattedContext).toBe(
      '<doc id="1" source="Doc" page="3" chunk="2/5" score="0.876">\nHello from page 3\n</doc>'
    )
    expect(sources[0].page).toBe(3)
  })
})

// ─── retrieveContextEnhanced — full mode (BUG-02) ────────────────────────────
describe("retrieveContextEnhanced — full mode", () => {
  it("returns search results without re-ranking when mode is 'full'", async () => {
    const fakeEmbedding = [0.5, 0.5]
    vi.mocked(generateEmbedding).mockResolvedValue({
      embedding: fakeEmbedding,
      model: "test-model",
      providerId: "ollama"
    })

    const doc1 = makeDoc(1, "First result")
    const doc2 = makeDoc(2, "Second result")
    vi.mocked(searchHybrid).mockResolvedValue([
      { document: doc1, similarity: 0.92 },
      { document: doc2, similarity: 0.85 }
    ] as any)

    const results = await retrieveContextEnhanced("test query", {
      mode: "full",
      topK: 10,
      minSimilarity: 0.3
    })

    expect(results).toHaveLength(2)
    expect(results[0].score).toBe(0.92)
    expect(results[1].score).toBe(0.85)
    expect(results[0].document.content).toBe("First result")
    // searchHybrid should have been called exactly once (no reranking pass)
    expect(searchHybrid).toHaveBeenCalledTimes(1)
  })

  it("returns empty array when embedding generation fails in full mode", async () => {
    vi.mocked(generateEmbedding).mockResolvedValue({
      error: "Embedding failed"
    } as any)

    const results = await retrieveContextEnhanced("test query", {
      mode: "full"
    })

    expect(results).toEqual([])
    expect(searchHybrid).not.toHaveBeenCalled()
  })
})

// ─── retrieveContextEnhanced — similarity mode ───────────────────────────────
describe("retrieveContextEnhanced — similarity mode", () => {
  it("returns up to topK results in search order", async () => {
    const fakeEmbedding = [0.1, 0.2]
    vi.mocked(generateEmbedding).mockResolvedValue({
      embedding: fakeEmbedding,
      model: "test-model",
      providerId: "ollama"
    })

    const doc1 = makeDoc(1, "Result one")
    const doc2 = makeDoc(2, "Result two")
    const doc3 = makeDoc(3, "Result three")
    vi.mocked(searchHybrid).mockResolvedValue([
      { document: doc1, similarity: 0.9 },
      { document: doc2, similarity: 0.8 },
      { document: doc3, similarity: 0.7 }
    ] as any)

    const results = await retrieveContextEnhanced("query", {
      mode: "similarity",
      topK: 2,
      minSimilarity: 0.3,
      diversityEnabled: false
    })

    // Should return at most topK results
    expect(results.length).toBeLessThanOrEqual(2)
    expect(results[0].document.content).toBe("Result one")
  })

  it("reports retrieval unavailable when generateEmbedding fails in similarity mode", async () => {
    vi.mocked(generateEmbedding).mockResolvedValue({
      error: "Embedding service unavailable"
    } as any)

    await expect(
      retrieveContextEnhanced("query", {
        mode: "similarity"
      })
    ).rejects.toThrow("Context retrieval is unavailable")
    expect(searchHybrid).not.toHaveBeenCalled()
  })

  it("returns empty array when searchHybrid returns empty array", async () => {
    vi.mocked(generateEmbedding).mockResolvedValue({
      embedding: [0.5, 0.5],
      model: "test-model",
      providerId: "ollama"
    })
    vi.mocked(searchHybrid).mockResolvedValue([])

    const results = await retrieveContextEnhanced("query", {
      mode: "similarity",
      diversityEnabled: false
    })

    expect(results).toEqual([])
  })
})

// ─── retrieveContextEnhanced — with memory search ────────────────────────────
describe("retrieveContextEnhanced — includeMemory: true", () => {
  it("calls searchHybrid twice — once for file type, once for chat type", async () => {
    vi.mocked(generateEmbedding).mockResolvedValue({
      embedding: [0.3, 0.7],
      model: "test-model",
      providerId: "ollama"
    })

    const fileDoc = makeDoc(10, "File result")
    const memoryDoc: VectorDocument = {
      id: 20,
      content: "Memory result",
      embedding: [0.4, 0.6],
      metadata: {
        source: "chat",
        title: "Chat",
        type: "chat",
        timestamp: Date.now()
      }
    }

    // First call → file candidates, second call → chat/memory candidates
    vi.mocked(searchHybrid)
      .mockResolvedValueOnce([{ document: fileDoc, similarity: 0.85 }] as any)
      .mockResolvedValueOnce([{ document: memoryDoc, similarity: 0.75 }] as any)

    await retrieveContextEnhanced("query", {
      mode: "similarity",
      includeMemory: true,
      memoryTopK: 2,
      diversityEnabled: false
    })

    expect(searchHybrid).toHaveBeenCalledTimes(2)

    const calls = vi.mocked(searchHybrid).mock.calls
    // First call should be for file type
    expect(calls[0][2]).toMatchObject({ type: "file" })
    // Second call should be for chat type
    expect(calls[1][2]).toMatchObject({ type: "chat" })
  })

  it("memory results have isMemory: true and score multiplied by 0.9", async () => {
    vi.mocked(generateEmbedding).mockResolvedValue({
      embedding: [0.3, 0.7],
      model: "test-model",
      providerId: "ollama"
    })

    const fileDoc = makeDoc(10, "File result")
    const memoryDoc: VectorDocument = {
      id: 20,
      content: "Memory result",
      embedding: [0.4, 0.6],
      metadata: {
        source: "chat",
        title: "Chat",
        type: "chat",
        timestamp: Date.now()
      }
    }
    const memorySimilarity = 0.8

    vi.mocked(searchHybrid)
      .mockResolvedValueOnce([{ document: fileDoc, similarity: 0.9 }] as any)
      .mockResolvedValueOnce([
        { document: memoryDoc, similarity: memorySimilarity }
      ] as any)

    const results = await retrieveContextEnhanced("query", {
      mode: "similarity",
      includeMemory: true,
      memoryTopK: 1,
      diversityEnabled: false
    })

    const memResult = results.find((r) => r.isMemory === true)
    expect(memResult).toBeDefined()
    expect(memResult?.isMemory).toBe(true)
    // Score should be the original similarity * 0.9
    expect(memResult?.score).toBeCloseTo(memorySimilarity * 0.9, 5)
  })
})

// ─── formatEnhancedResults — token budget ────────────────────────────────────
describe("formatEnhancedResults — token budget", () => {
  it("includes at least one result even when it exceeds maxTokens", () => {
    const bigDoc: VectorDocument = {
      id: 1,
      content: "X".repeat(10000), // ~2500 tokens — far exceeds any small budget
      embedding: [0.1, 0.2],
      metadata: {
        source: "big.pdf",
        title: "Big",
        type: "file",
        timestamp: Date.now()
      }
    }

    const { documents, formattedContext } = formatEnhancedResults(
      [{ document: bigDoc, score: 0.99 }],
      1 // maxTokens = 1, impossibly small
    )

    // At-least-one guarantee
    expect(documents).toHaveLength(1)
    expect(formattedContext).toContain("X")
  })

  it("includes all results when no maxTokens is provided", () => {
    const docs = [
      makeDoc(1, "First"),
      makeDoc(2, "Second"),
      makeDoc(3, "Third")
    ]
    const results = docs.map((d, i) => ({ document: d, score: 0.9 - i * 0.1 }))

    const { documents } = formatEnhancedResults(results)

    expect(documents).toHaveLength(3)
  })

  it("sources for a memory result has type 'memory' and isMemory: true", () => {
    const memDoc: VectorDocument = {
      id: 5,
      content: "From a previous chat.",
      embedding: [0.1, 0.2],
      metadata: {
        source: "chat",
        title: "Chat",
        type: "chat",
        timestamp: Date.now()
      }
    }

    const { sources } = formatEnhancedResults(
      [{ document: memDoc, score: 0.7, isMemory: true }],
      1000
    )

    expect(sources).toHaveLength(1)
    expect(sources[0].type).toBe("memory")
    expect((sources[0] as any).isMemory).toBe(true)
  })
})

// ─── Stage 2 — relevance filter ──────────────────────────────────────────────
describe("retrieveContextEnhanced — relevance filter", () => {
  /** A passage whose embedding points `degrees` away from the question's. */
  const passage = (id: number, degrees: number, similarity: number) => {
    const angle = (degrees * Math.PI) / 180
    return {
      document: {
        ...makeDoc(id, `Passage ${id}`),
        embedding: [Math.cos(angle), Math.sin(angle)]
      },
      similarity
    }
  }
  const search = (options = {}) =>
    retrieveContextEnhanced("test query", { topK: 5, ...options })

  beforeEach(() => {
    vi.mocked(getEmbeddingConfig).mockResolvedValue({
      useReranking: true,
      minRerankScore: 0.6,
      feedbackEnabled: false
    } as any)
    vi.mocked(generateEmbedding).mockResolvedValue({
      embedding: [1, 0],
      model: "test-model",
      providerId: "ollama"
    })
  })

  it("drops distant passages without reordering the rest", async () => {
    vi.mocked(searchHybrid).mockResolvedValue([
      passage(1, 60, 1),
      passage(2, 90, 0.9),
      passage(3, 5, 0.8)
    ])

    const results = await search()

    expect(results.map((r) => r.document.id)).toEqual([1, 3])
    expect(results[0]).toMatchObject({ score: 1, relevance: 0.75 })
  })

  it("shows how close a passage is, not where it ranked", async () => {
    vi.mocked(searchHybrid).mockResolvedValue([passage(1, 60, 1)])

    const { sources, formattedContext } = formatEnhancedResults(await search())

    expect(sources[0].score).toBeCloseTo(0.75)
    expect(formattedContext).toContain('score="0.750"')
  })

  it("keeps a passage that has no comparable embedding", async () => {
    const { document } = passage(1, 90, 1)
    vi.mocked(searchHybrid).mockResolvedValue([
      { document: { ...document, embedding: [] }, similarity: 1 }
    ])

    await expect(search()).resolves.toHaveLength(1)
  })

  it("returns nothing when every passage is distant", async () => {
    vi.mocked(searchHybrid).mockResolvedValue([passage(1, 90, 1)])

    await expect(search()).resolves.toEqual([])
  })

  it("returns the best passages, marked, when asked to keep them", async () => {
    vi.mocked(searchHybrid).mockResolvedValue([
      passage(1, 90, 1),
      passage(2, 120, 0.9)
    ])

    const results = await search({ keepBest: true })

    expect(results.map((r) => r.document.id)).toEqual([1, 2])
    expect(results.every((r) => r.lowConfidence)).toBe(true)
  })

  it("filters memory by itself, so a file miss does not hide it", async () => {
    const memory = passage(2, 0, 1)
    memory.document.metadata.type = "chat"
    vi.mocked(searchHybrid)
      .mockResolvedValueOnce([passage(1, 90, 1)])
      .mockResolvedValueOnce([memory])

    const results = await search({ includeMemory: true })

    expect(results.map((r) => r.document.id)).toEqual([2])
  })

  it("searches without a similarity floor and leaves out the given chat", async () => {
    vi.mocked(searchHybrid).mockResolvedValue([])

    await search({ type: "chat", excludeSessionId: "this-chat" })

    expect(searchHybrid).toHaveBeenCalledWith(
      "test query",
      [1, 0],
      expect.objectContaining({
        minSimilarity: 0,
        excludeSessionId: "this-chat"
      })
    )
  })
})

// ─── Stage 2.5 — feedback blending ───────────────────────────────────────────
describe("retrieveContextEnhanced — feedback blending", () => {
  beforeEach(() => {
    vi.mocked(getEmbeddingConfig).mockResolvedValue({
      useReranking: false,
      feedbackEnabled: true,
      feedbackBlendWeight: 0.2
    } as any)

    vi.mocked(generateEmbedding).mockResolvedValue({
      embedding: [0.5, 0.5],
      model: "test-model",
      providerId: "ollama"
    })
  })

  it("blends feedback score into result score when feedbackScore is non-null", async () => {
    const doc = makeDoc(42, "Feedback content")
    const originalSimilarity = 0.6

    vi.mocked(searchHybrid).mockResolvedValue([
      { document: doc, similarity: originalSimilarity }
    ] as any)

    const feedbackScore = 0.9
    vi.mocked(feedbackService.getFeedbackScore).mockResolvedValue(feedbackScore)

    const results = await retrieveContextEnhanced("query", {
      mode: "similarity",
      topK: 5,
      diversityEnabled: false
    })

    expect(results).toHaveLength(1)
    // blend formula: (1 - 0.2) * originalSimilarity + 0.2 * feedbackScore
    const expected = (1 - 0.2) * originalSimilarity + 0.2 * feedbackScore
    expect(results[0].score).toBeCloseTo(expected, 5)
  })

  it("leaves score unchanged when feedbackScore is null", async () => {
    const doc = makeDoc(43, "No feedback content")
    const originalSimilarity = 0.7

    vi.mocked(searchHybrid).mockResolvedValue([
      { document: doc, similarity: originalSimilarity }
    ] as any)

    vi.mocked(feedbackService.getFeedbackScore).mockResolvedValue(null)

    const results = await retrieveContextEnhanced("query", {
      mode: "similarity",
      topK: 5,
      diversityEnabled: false
    })

    expect(results).toHaveLength(1)
    expect(results[0].score).toBeCloseTo(originalSimilarity, 5)
  })
})

it("preserves cancellation rather than using file fallback after an aborted embedding", async () => {
  const controller = new AbortController()
  vi.mocked(generateEmbedding).mockImplementationOnce(async () => {
    controller.abort()
    return { error: "cancelled" }
  })
  await expect(
    retrieveContextEnhanced("query", {
      fileId: "saved-file",
      signal: controller.signal
    })
  ).rejects.toMatchObject({ name: "AbortError" })
})
it("does not query embeddings or the corpus for an empty allowed scope", async () => {
  vi.mocked(generateEmbedding).mockResolvedValueOnce({ error: "offline" })
  await expect(
    retrieveContextEnhanced("query", { fileId: [] })
  ).resolves.toEqual([])
  expect(generateEmbedding).not.toHaveBeenCalled()
})

describe("retrieveContextEnhanced — reading the best passages again", () => {
  it("sends what the reranker prefers, even from outside the first places", async () => {
    vi.mocked(getEmbeddingConfig).mockResolvedValue({
      useReranking: false,
      feedbackEnabled: false
    } as never)
    vi.mocked(generateEmbedding).mockResolvedValue({
      embedding: [0.5, 0.5],
      model: "test-model",
      providerId: "ollama"
    })
    vi.mocked(searchHybrid).mockResolvedValue(
      Array.from({ length: 6 }, (_, id) => ({
        document: makeDoc(id, `Passage ${id}`),
        similarity: 1 - id / 10
      })) as never
    )
    rank.mockResolvedValue([-9, 3, 2, 1, 9, 0])
    const results = await retrieveContextEnhanced("Who won?", {
      topK: 2,
      diversityEnabled: false
    })
    expect(results.map(({ document }) => document.id)).toEqual([4, 1])
  })
})
