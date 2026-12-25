import { beforeEach, describe, expect, it, vi } from "vitest"
import type { KeywordIndexDocument } from "@/lib/embeddings/keyword-index"
import { keywordIndexManager } from "@/lib/embeddings/keyword-index"
import { invalidateKeywordIndex } from "@/lib/embeddings/keyword-index-loader"
import type { VectorDocument } from "@/lib/embeddings/vector-store"
import { getPlasmoStoredValue } from "@/lib/plasmo-global-storage"
import { readCatalog } from "@/lib/workspaces/catalog"
import {
  getAllDocuments,
  searchHybrid,
  searchSimilarVectors,
  vectorDb
} from "../vector-store"

vi.mock("@/lib/embeddings/keyword-index", () => ({
  keywordIndexManager: {
    clear: vi.fn(),
    buildFromBatches: vi.fn(async () => undefined),
    search: vi.fn(() => []),
    addDocument: vi.fn(),
    removeDocument: vi.fn()
  }
}))

vi.mock("@/lib/plasmo-global-storage", () => ({
  getPlasmoStoredValue: vi.fn()
}))

vi.mock("@/lib/workspaces/catalog", () => ({
  readCatalog: vi.fn(async () => ({ items: [], membership: {} }))
}))

// Disable search cache so each test sees the current DB state
vi.mock("../cache", async (importOriginal) => {
  const mod = await importOriginal<typeof import("../cache")>()
  return {
    ...mod,
    searchCache: { get: () => null, set: vi.fn(), clear: vi.fn() },
    cleanSearchCache: vi.fn().mockResolvedValue(undefined),
    getCacheConfig: vi.fn().mockResolvedValue({ ttl: 0 })
  }
})

// Docs with 2-d embeddings. [1,0] and [0,1] are orthogonal; similarity to [1,0] query:
// docA: 1.0  docB: 0.0  docC: ~0.7
const docA = {
  id: 1,
  content: "TypeScript generics and type inference",
  embedding: [1, 0],
  metadata: {
    source: "ts-docs",
    title: "TypeScript Handbook",
    type: "file" as const,
    timestamp: 1
  }
}
const docB = {
  id: 2,
  content: "Python list comprehension examples",
  embedding: [0, 1],
  metadata: {
    source: "py-docs",
    title: "Python Tutorial",
    type: "file" as const,
    timestamp: 2
  }
}
const docC = {
  id: 3,
  content: "JavaScript async await patterns",
  embedding: [Math.SQRT1_2, Math.SQRT1_2],
  metadata: {
    source: "js-docs",
    title: "JavaScript Guide",
    type: "file" as const,
    timestamp: 3
  }
}

const noKeywordResults = () =>
  vi.mocked(keywordIndexManager.search).mockReturnValue([])

beforeEach(async () => {
  await vectorDb.vectors.clear()
  await vectorDb.embeddingState.clear()
  invalidateKeywordIndex()
  vi.mocked(getPlasmoStoredValue).mockReset()
  vi.mocked(readCatalog).mockReset()
  for (const mock of Object.values(keywordIndexManager)) {
    vi.mocked(mock as () => unknown).mockReset()
  }
  vi.mocked(getPlasmoStoredValue).mockResolvedValue({})
})

it("uses indexed file scopes, reads candidate rows once, and retains only top results", async () => {
  const rows = Array.from({ length: 30 }, (_, index) => ({
    id: index + 1,
    content: `document ${index + 1}`,
    embedding: index === 0 ? [1, 0] : index === 1 ? [0.8, 0.6] : [1, 0],
    metadata: {
      source: "test",
      type: "file" as const,
      fileId: index < 2 ? "wanted" : "other",
      timestamp: index,
      embeddingModel: "model-a",
      embeddingProviderId: "provider-a",
      embeddingDim: 2
    }
  }))
  await vectorDb.vectors.bulkAdd(rows as never)

  const collectionPrototype = Object.getPrototypeOf(
    vectorDb.vectors.toCollection()
  )
  const toArray = vi.spyOn(collectionPrototype, "toArray")
  const count = vi.spyOn(collectionPrototype, "count")
  const where = vi.spyOn(vectorDb.vectors, "where")

  try {
    const results = await searchSimilarVectors([1, 0], {
      limit: 2,
      fileId: ["wanted"],
      embeddingModel: "model-a",
      embeddingProviderId: "provider-a",
      embeddingDimension: 2
    })

    expect(where).toHaveBeenCalledWith("metadata.fileId")
    expect(toArray).not.toHaveBeenCalled()
    expect(count).not.toHaveBeenCalled()
    expect(results.map((result) => result.document.id)).toEqual([1, 2])
    expect(results.map((result) => result.similarity)).toEqual([1, 0.8])
  } finally {
    toArray.mockRestore()
    count.mockRestore()
    where.mockRestore()
  }
})

/**
 * Mirrors the projection the real index retains: metadata + the
 * dimension captured at add time, and deliberately no vectors. Keeping the
 * fixture in this shape is what makes these mocks exercise the rehydration
 * path instead of handing `searchHybrid` a row it no longer receives.
 */
const keywordDoc = (doc: VectorDocument): KeywordIndexDocument => ({
  id: doc.id,
  embeddingDim: doc.metadata.embeddingDim ?? doc.embedding.length,
  metadata: doc.metadata
})

it("finds shared chats when workspace chats fill the semantic top results", async () => {
  const chat = (id: number, sessionId: string, embedding: number[]) => ({
    id,
    content: `chat ${id}`,
    embedding,
    metadata: {
      source: "chat",
      type: "chat" as const,
      sessionId,
      timestamp: id
    }
  })
  await vectorDb.vectors.bulkAdd([
    ...Array.from({ length: 6 }, (_, index) =>
      chat(index + 1, `moved-${index}`, [1, 0])
    ),
    chat(7, "shared", [0.8, 0.6])
  ] as never)
  vi.mocked(readCatalog).mockResolvedValueOnce({
    items: [],
    membership: Object.fromEntries(
      Array.from({ length: 6 }, (_, index) => [`moved-${index}`, "work"])
    )
  } as never)
  noKeywordResults()

  const results = await searchHybrid("chat", [1, 0], { type: "chat", limit: 2 })

  expect(results.map((result) => result.document.metadata.sessionId)).toEqual([
    "shared"
  ])
})

it("leaves the current chat out of recall, by meaning and by keyword", async () => {
  const chat = (id: number, sessionId: string): VectorDocument => ({
    id,
    content: `chat ${id}`,
    embedding: [1, 0],
    metadata: { source: "chat", type: "chat", sessionId, timestamp: id }
  })
  const [current, other] = [chat(1, "current"), chat(2, "other")]
  await vectorDb.vectors.bulkAdd([current, other] as never)
  vi.mocked(keywordIndexManager.search).mockImplementation((_query, options) =>
    [current, other]
      .map(keywordDoc)
      .filter((doc) => options?.filter?.(doc) ?? true)
      .map((document) => ({
        id: document.id!,
        score: 1,
        document,
        terms: []
      }))
  )

  const results = await searchHybrid("chat", [1, 0], {
    type: "chat",
    excludeSessionId: "current"
  })

  expect(results.map((result) => result.document.id)).toEqual([2])
})

it("reads a file through its index and stops at the limit it was given", async () => {
  const passage = (id: number, fileId: string) => ({
    id,
    content: "x".repeat(400),
    embedding: [1, 0],
    metadata: { source: "f", type: "file" as const, fileId, timestamp: 1 }
  })
  await vectorDb.vectors.bulkAdd([
    passage(1, "other"),
    ...[2, 3, 4, 5].map((id) => passage(id, "wanted"))
  ] as never)
  const orderBy = vi.spyOn(vectorDb.vectors, "orderBy")
  const read = async (options: { maxTokens?: number; limit?: number }) =>
    (
      await getAllDocuments({ fileId: "wanted", type: "file", ...options })
    ).documents.map((doc) => doc.id)

  try {
    expect(await read({})).toEqual([2, 3, 4, 5])
    expect(await read({ maxTokens: 150 })).toEqual([2, 3])
    expect(await read({ limit: 1 })).toEqual([2])
    expect(orderBy).not.toHaveBeenCalled()
  } finally {
    orderBy.mockRestore()
  }
})

describe("searchHybrid — RRF fusion", () => {
  it("doc in both lists scores higher than doc in only one list", async () => {
    await vectorDb.vectors.bulkAdd([docA, docB] as any)

    // keyword: only docA (rank 0)
    vi.mocked(keywordIndexManager.search).mockReturnValue([
      {
        id: 1,
        score: 10,
        document: keywordDoc(docA as never),
        terms: ["typescript"]
      }
    ])

    // semantic: docA rank 0 (similarity 1.0), docB rank 1 (similarity 0.0)
    const results = await searchHybrid("typescript generics", [1, 0], {
      limit: 5,
      keywordWeight: 0.5,
      semanticWeight: 0.5
    })

    expect(results.length).toBeGreaterThan(0)
    // docA appears in both lists → highest RRF score
    expect(results[0].document.id).toBe(1)
  })

  it("doc appearing in both lists outranks doc in single list even with lower individual rank", async () => {
    await vectorDb.vectors.bulkAdd([docA, docB, docC] as any)

    // keyword: docB rank 0, docC rank 1 — docA absent
    vi.mocked(keywordIndexManager.search).mockReturnValue([
      {
        id: 2,
        score: 20,
        document: keywordDoc(docB as never),
        terms: ["python"]
      },
      {
        id: 3,
        score: 10,
        document: keywordDoc(docC as never),
        terms: ["script"]
      }
    ])

    // semantic: query [1,0] → docA rank 0, docC rank 1, docB rank 2 (approx)
    // docC appears in both keyword (rank 1) and semantic (rank 1) → beats docB (keyword only)
    const results = await searchHybrid("script patterns", [1, 0], {
      limit: 5,
      keywordWeight: 0.5,
      semanticWeight: 0.5
    })

    const cIdx = results.findIndex((r) => r.document.id === 3)
    const bIdx = results.findIndex((r) => r.document.id === 2)
    // docC (both lists) should beat docB (keyword-only)
    expect(cIdx).toBeLessThan(bIdx)
  })

  it("scores are normalized to [0, 1]", async () => {
    await vectorDb.vectors.bulkAdd([docA, docB, docC] as any)

    vi.mocked(keywordIndexManager.search).mockReturnValue([
      {
        id: 1,
        score: 100,
        document: keywordDoc(docA as never),
        terms: ["typescript"]
      },
      {
        id: 2,
        score: 50,
        document: keywordDoc(docB as never),
        terms: ["python"]
      }
    ])

    const results = await searchHybrid("typescript", [1, 0], {
      limit: 10
    })

    for (const r of results) {
      expect(r.similarity).toBeGreaterThanOrEqual(0)
      expect(r.similarity).toBeLessThanOrEqual(1)
    }
  })

  it("top result has similarity === 1.0 (batch-normalized)", async () => {
    await vectorDb.vectors.bulkAdd([docA, docB] as any)

    vi.mocked(keywordIndexManager.search).mockReturnValue([
      {
        id: 1,
        score: 10,
        document: keywordDoc(docA as never),
        terms: ["typescript"]
      }
    ])

    const results = await searchHybrid("typescript", [1, 0], {
      limit: 5
    })

    expect(results[0].similarity).toBeCloseTo(1.0, 5)
  })

  it("respects limit option", async () => {
    await vectorDb.vectors.bulkAdd([docA, docB, docC] as any)

    vi.mocked(keywordIndexManager.search).mockReturnValue([
      { id: 1, score: 30, document: keywordDoc(docA as never), terms: ["a"] },
      { id: 2, score: 20, document: keywordDoc(docB as never), terms: ["b"] },
      { id: 3, score: 10, document: keywordDoc(docC as never), terms: ["c"] }
    ])

    const results = await searchHybrid("query", [1, 0], {
      limit: 2
    })

    expect(results.length).toBeLessThanOrEqual(2)
  })
})

describe("searchHybrid — title boost", () => {
  it("doc with query term in title scores higher than same-ranked doc without", async () => {
    // docA has "TypeScript" in title; docB does not. Both at same semantic rank.
    // Use identical embeddings so semantic rank is effectively tied.
    const docAMirror = { ...docA, id: 10, embedding: [1, 0] }
    const docBNoTitle = {
      id: 20,
      content: "Generics and inference concepts",
      embedding: [1, 0],
      metadata: {
        source: "other",
        title: "General Reference",
        type: "file" as const,
        timestamp: 4
      }
    }

    await vectorDb.vectors.bulkAdd([docAMirror, docBNoTitle] as any)

    // No keyword results so ranking is purely semantic + title boost
    noKeywordResults()

    const results = await searchHybrid("typescript generics", [1, 0], {
      limit: 5
    })

    const aIdx = results.findIndex((r) => r.document.id === 10)
    const bIdx = results.findIndex((r) => r.document.id === 20)

    expect(aIdx).not.toBe(-1)
    expect(bIdx).not.toBe(-1)
    // docAMirror title contains "typescript" → higher score
    expect(results[aIdx].similarity).toBeGreaterThan(results[bIdx].similarity)
  })

  it("title boost stays within [0, 1] even for many term matches", async () => {
    const docTitleHeavy = {
      id: 99,
      content: "Content here",
      embedding: [1, 0],
      metadata: {
        source: "s",
        title: "typescript generics inference patterns advanced",
        type: "file" as const,
        timestamp: 1
      }
    }
    await vectorDb.vectors.bulkAdd([docTitleHeavy] as any)
    noKeywordResults()

    const results = await searchHybrid(
      "typescript generics inference patterns advanced",
      [1, 0],
      {
        limit: 5
      }
    )

    expect(results[0].similarity).toBeLessThanOrEqual(1.0)
  })
})

describe("searchHybrid — edge cases", () => {
  it("never fuses keyword hits from another model or dimension partition", async () => {
    const partitioned = [
      {
        ...docA,
        id: 101,
        metadata: {
          ...docA.metadata,
          embeddingModel: "model-a",
          embeddingProviderId: "provider-a",
          embeddingDim: 2
        }
      },
      {
        ...docA,
        id: 102,
        metadata: {
          ...docA.metadata,
          embeddingModel: "model-b",
          embeddingProviderId: "provider-a",
          embeddingDim: 2
        }
      },
      {
        ...docA,
        id: 103,
        embedding: [1, 0, 0],
        metadata: {
          ...docA.metadata,
          embeddingModel: "model-a",
          embeddingProviderId: "provider-a",
          embeddingDim: 3
        }
      }
    ]
    await vectorDb.vectors.bulkAdd(partitioned as any)
    vi.mocked(keywordIndexManager.search).mockReturnValue(
      partitioned.map((document) => ({
        id: document.id,
        score: 10,
        document: keywordDoc(document as never),
        terms: ["typescript"]
      }))
    )

    const results = await searchHybrid("typescript", [1, 0], {
      embeddingModel: "model-a",
      embeddingProviderId: "provider-a",
      embeddingDimension: 2
    })

    expect(results.map((result) => result.document.id)).toEqual([101])
  })

  it("keeps unidentified low-level searches in the legacy partition", async () => {
    const modern = {
      ...docA,
      id: 104,
      metadata: {
        ...docA.metadata,
        embeddingModel: "modern-model",
        embeddingProviderId: "modern-provider",
        embeddingDim: 2
      }
    }
    await vectorDb.vectors.bulkAdd([docA, modern] as any)
    vi.mocked(keywordIndexManager.search).mockReturnValue([
      {
        id: 1,
        score: 10,
        document: keywordDoc(docA as never),
        terms: ["typescript"]
      },
      {
        id: 104,
        score: 20,
        document: keywordDoc(modern as never),
        terms: ["typescript"]
      }
    ])

    const results = await searchHybrid("typescript", [1, 0])

    expect(results.map((result) => result.document.id)).toEqual([1])
  })

  it("returns empty array when DB and keyword index are both empty", async () => {
    noKeywordResults()
    const results = await searchHybrid("anything", [1, 0], {})
    expect(results).toHaveLength(0)
  })

  it("handles keyword-only results (no semantic matches above threshold)", async () => {
    // Use a high minSimilarity so semantic returns nothing, keyword has results
    const lowSimDoc = {
      id: 5,
      content: "Some content",
      embedding: [0, 1], // orthogonal to query [1,0] → similarity ~0
      metadata: {
        source: "s",
        title: "Doc",
        type: "file" as const,
        timestamp: 1
      }
    }
    await vectorDb.vectors.bulkAdd([lowSimDoc] as any)

    vi.mocked(keywordIndexManager.search).mockReturnValue([
      {
        id: 5,
        score: 10,
        document: keywordDoc(lowSimDoc as never),
        terms: ["content"]
      }
    ])

    const results = await searchHybrid("content", [1, 0], {
      minSimilarity: 0.99 // blocks semantic
    })

    // keyword result should still surface via RRF
    expect(results.length).toBeGreaterThan(0)
    expect(results[0].document.id).toBe(5)
  })

  it("handles semantic-only results (empty keyword list)", async () => {
    await vectorDb.vectors.bulkAdd([docA] as any)
    noKeywordResults()

    const results = await searchHybrid("typescript", [1, 0], {})

    expect(results.length).toBeGreaterThan(0)
    expect(results[0].document.id).toBe(1)
  })

  it("results are sorted descending by similarity", async () => {
    await vectorDb.vectors.bulkAdd([docA, docB, docC] as any)

    vi.mocked(keywordIndexManager.search).mockReturnValue([
      { id: 1, score: 30, document: keywordDoc(docA as never), terms: ["a"] },
      { id: 2, score: 10, document: keywordDoc(docB as never), terms: ["b"] }
    ])

    const results = await searchHybrid("query", [1, 0], {
      limit: 10
    })

    for (let i = 1; i < results.length; i++) {
      expect(results[i - 1].similarity).toBeGreaterThanOrEqual(
        results[i].similarity
      )
    }
  })
})

describe("searchHybrid — keyword candidate rehydration", () => {
  /**
   * The keyword index retains no vectors. If a keyword-only hit reached the
   * caller straight from the index it would arrive without an embedding, and
   * the reranker scores a document with no embedding as neutral rather than
   * failing — so the regression would be silent.
   */
  it("returns keyword-only hits with their stored vectors", async () => {
    const stored = {
      id: 42,
      content: "keyword only hit",
      embedding: [0, 1],
      normalizedEmbedding: [0, 1],
      metadata: {
        source: "s",
        type: "file" as const,
        timestamp: 1
      }
    }
    await vectorDb.vectors.bulkAdd([stored] as never)

    vi.mocked(keywordIndexManager.search).mockReturnValue([
      {
        id: 42,
        score: 10,
        document: keywordDoc(stored as never),
        terms: ["keyword"]
      }
    ])

    const results = await searchHybrid("keyword", [1, 0], {
      minSimilarity: 0.99
    })

    expect(results).toHaveLength(1)
    expect(results[0].document.id).toBe(42)
    expect(results[0].document.embedding).toEqual([0, 1])
    expect(results[0].document.normalizedEmbedding).toEqual([0, 1])
  })

  it("drops a keyword hit whose row was deleted after indexing", async () => {
    const orphan = {
      id: 99,
      content: "orphaned entry",
      embedding: [0, 1],
      metadata: {
        source: "s",
        type: "file" as const,
        timestamp: 1
      }
    }
    // Deliberately not added to the store.
    vi.mocked(keywordIndexManager.search).mockReturnValue([
      {
        id: 99,
        score: 10,
        document: keywordDoc(orphan as never),
        terms: ["orphaned"]
      }
    ])

    const results = await searchHybrid("orphaned", [1, 0], {
      minSimilarity: 0.99
    })

    expect(results).toHaveLength(0)
  })

  it("reads candidates by id rather than scanning the table", async () => {
    const rows = Array.from({ length: 40 }, (_, index) => ({
      id: index + 1,
      content: `row ${index + 1}`,
      embedding: [0, 1],
      metadata: { source: "s", type: "file" as const, timestamp: index }
    }))
    await vectorDb.vectors.bulkAdd(rows as never)

    const bulkGet = vi.spyOn(vectorDb.vectors, "bulkGet")
    vi.mocked(keywordIndexManager.search).mockReturnValue([
      {
        id: 3,
        score: 10,
        document: keywordDoc(rows[2] as never),
        terms: ["row"]
      }
    ])

    await searchHybrid("row", [1, 0], { minSimilarity: 0.99 })

    expect(bulkGet).toHaveBeenCalledWith([3])
    bulkGet.mockRestore()
  })
})

it("loads the keyword index on the first hybrid search of a fresh context", async () => {
  invalidateKeywordIndex()
  vi.mocked(keywordIndexManager.buildFromBatches).mockClear()
  await searchHybrid("typescript", [1, 0])
  await searchHybrid("typescript", [1, 0])
  expect(keywordIndexManager.buildFromBatches).toHaveBeenCalledTimes(1)
  expect(keywordIndexManager.search).toHaveBeenCalledTimes(2)
})

it("a semantic-only search does not build the keyword index", async () => {
  invalidateKeywordIndex()
  vi.mocked(keywordIndexManager.buildFromBatches).mockClear()
  await searchSimilarVectors([1, 0])
  expect(keywordIndexManager.buildFromBatches).not.toHaveBeenCalled()
})

it("overlapping searches wait until the generation rebuild completes", async () => {
  await vectorDb.vectors.add(docA as never)
  await vectorDb.embeddingState.put({
    id: "active",
    mode: "bundled",
    migration: "idle",
    current: 0,
    total: 0,
    lastId: 0,
    generation: 1
  })
  vi.mocked(keywordIndexManager.buildFromBatches).mockClear()
  let finish!: () => void
  vi.mocked(keywordIndexManager.buildFromBatches).mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve
      })
  )
  const first = searchHybrid("typescript", [1, 0])
  await vi.waitFor(() =>
    expect(keywordIndexManager.buildFromBatches).toHaveBeenCalledTimes(1)
  )
  const second = searchHybrid("typescript", [1, 0])
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(keywordIndexManager.search).not.toHaveBeenCalled()
  finish()
  await Promise.all([first, second])
  expect(keywordIndexManager.buildFromBatches).toHaveBeenCalledTimes(1)
  expect(keywordIndexManager.search).toHaveBeenCalledTimes(2)
})

it("a failed keyword load degrades to semantic-only and is retried", async () => {
  await vectorDb.embeddingState.put({
    id: "active",
    mode: "bundled",
    migration: "idle",
    current: 0,
    total: 0,
    lastId: 0,
    generation: 2
  })
  vi.mocked(keywordIndexManager.buildFromBatches).mockClear()
  vi.mocked(keywordIndexManager.buildFromBatches).mockRejectedValueOnce(
    new Error("index failed")
  )
  await expect(searchHybrid("typescript", [1, 0])).resolves.toEqual([])
  expect(keywordIndexManager.search).not.toHaveBeenCalled()
  await searchHybrid("typescript", [1, 0])
  expect(keywordIndexManager.buildFromBatches).toHaveBeenCalledTimes(2)
  expect(keywordIndexManager.search).toHaveBeenCalledTimes(1)
})

it("ranks scoped canaries before top-K even when foreign files score as well", async () => {
  await vectorDb.vectors.bulkAdd([
    ...Array.from({ length: 30 }, (_, i) => ({
      ...docA,
      id: i + 10,
      metadata: { ...docA.metadata, fileId: "foreign" }
    })),
    { ...docC, id: 2, metadata: { ...docC.metadata, fileId: "wanted" } }
  ] as any)
  const results = await searchSimilarVectors([1, 0], {
    fileId: "wanted",
    limit: 1,
    minSimilarity: 0
  })
  expect(results.map((r) => r.document.id)).toEqual([2])
})

it("ignores rows from a foreign embedding partition", async () => {
  await vectorDb.vectors.bulkAdd([
    docA,
    {
      ...docC,
      id: 3,
      metadata: { ...docC.metadata, embeddingProviderId: "foreign" }
    }
  ] as any)
  const results = await searchSimilarVectors([1, 0], {
    limit: 1,
    minSimilarity: 0
  })
  expect(results.map((r) => r.document.id)).toEqual([1])
})
