import { describe, expect, it, vi } from "vitest"
import {
  generateEmbedding,
  generateEmbeddingsBatch
} from "@/application/embeddings/embedding-service"
import * as vectorStore from "@/lib/embeddings/vector-store"
import {
  reformulateQuestion,
  retrieveContext,
  retrieveContextFromSources
} from "../rag-retriever"

// Mock dependencies
vi.mock("@/lib/embeddings/vector-store")
vi.mock("@/lib/config/knowledge-config", () => ({
  knowledgeConfig: {
    getRetrievalTopK: vi.fn().mockResolvedValue(4),
    getMinSimilarity: vi.fn().mockResolvedValue(0.5),
    getMaxContextSize: vi.fn().mockResolvedValue(1000),
    getQuestionPrompt: vi
      .fn()
      .mockResolvedValue("Context: {chat_history}\nQuestion: {question}")
  }
}))

vi.mock("@/application/embeddings/embedding-service", () => ({
  generateEmbedding: vi
    .fn()
    .mockResolvedValue({ embedding: [0.1, 0.2, 0.3], model: "test-model" }),
  generateEmbeddingsBatch: vi
    .fn()
    .mockResolvedValue([{ embedding: [0.1, 0.2] }]),
  cosineSimilarity: vi.fn().mockReturnValue(0.85)
}))

vi.mock("@/lib/embeddings/config", () => ({
  getEmbeddingConfig: vi.fn().mockResolvedValue({
    chunkSize: 500,
    chunkOverlap: 50,
    chunkingStrategy: "markdown"
  })
}))

const strategy = vi.hoisted(() => ({ own: [] as unknown[] }))
vi.mock("@/lib/embeddings/embedding-strategy", () => ({
  resolveEmbeddingPlan: vi.fn(async () => ({ attempts: ["remote"] })),
  onOwnNetwork: vi.fn(() => ({ attempts: strategy.own }))
}))

vi.mock("@/lib/embeddings/chunker", () => ({
  estimateTokens: (text: string) => Math.ceil(text.length / 4),
  chunkDocuments: vi.fn().mockResolvedValue([
    {
      pageContent: "chunk content",
      metadata: {
        source: "Test Title",
        title: "Test Title",
        fileId: "src-1",
        chunkIndex: 0,
        totalChunks: 1
      }
    }
  ])
}))

vi.mock("../rag-pipeline", () => ({
  retrieveContextEnhanced: vi.fn().mockResolvedValue([
    {
      document: {
        content: "Chunk 1 content",
        metadata: {
          title: "Doc 1",
          source: "test.txt",
          type: "file",
          chunkIndex: 0,
          fileId: "file1"
        }
      },
      score: 0.9
    },
    {
      document: {
        content: "Chunk 2 content",
        metadata: {
          title: "Doc 1",
          source: "test.txt",
          type: "file",
          chunkIndex: 1,
          fileId: "file1"
        }
      },
      score: 0.8
    }
  ]),
  formatEnhancedResults: vi.fn().mockImplementation((results) => ({
    documents: results.map((r: any) => r.document),
    formattedContext: "Chunk 1 content\n\nChunk 2 content",
    sources: results.map(() => ({ title: "Doc 1" }))
  }))
}))

describe("retrieveContext", () => {
  const mockDocuments: vectorStore.VectorDocument[] = [
    {
      content: "Chunk 1 content",
      embedding: [0.1, 0.2, 0.3],
      metadata: {
        source: "test.txt",
        title: "Doc 1",
        chunkIndex: 0,
        fileId: "file1",
        type: "file",
        timestamp: Date.now()
      }
    },
    {
      content: "Chunk 2 content",
      embedding: [0.4, 0.5, 0.6],
      metadata: {
        source: "test.txt",
        title: "Doc 1",
        chunkIndex: 1,
        fileId: "file1",
        type: "file",
        timestamp: Date.now()
      }
    }
  ]

  it("retrieves context using enhanced pipeline by default", async () => {
    const { retrieveContextEnhanced } = await import("../rag-pipeline")

    const result = await retrieveContext("query", "file1")

    expect(retrieveContextEnhanced).toHaveBeenCalledWith(
      "query",
      expect.objectContaining({
        topK: 4,
        fileId: "file1",
        minSimilarity: undefined,
        keepBest: true
      })
    )
    expect(result.formattedContext).toContain("Chunk 1 content")
  })

  it("retrieves full context when mode is full", async () => {
    vi.mocked(vectorStore.getAllDocuments).mockResolvedValue({
      documents: mockDocuments,
      tokenCount: 100
    })

    const result = await retrieveContext("query", "file1", { mode: "full" })

    expect(vectorStore.getAllDocuments).toHaveBeenCalledWith(
      expect.objectContaining({ fileId: "file1" })
    )
    expect(result.documents).toHaveLength(2)
  })

  it("handles multiple files in full mode", async () => {
    vi.mocked(vectorStore.getAllDocuments).mockResolvedValue({
      documents: [mockDocuments[0]],
      tokenCount: 50
    })

    const result = await retrieveContext("query", ["file1", "file2"], {
      mode: "full"
    })

    expect(vectorStore.getAllDocuments).toHaveBeenCalledTimes(2)
    expect(result.documents).toHaveLength(2) // 1 from each call
  })

  /** Whole passages come back, as from storage, and the real budget applies. */
  const readWithin = async (
    files: Record<string, number[]>,
    maxTokens: number
  ) => {
    const { formatEnhancedResults } =
      await vi.importActual<typeof import("../rag-pipeline")>("../rag-pipeline")
    const pipeline = await import("../rag-pipeline")
    vi.mocked(pipeline.formatEnhancedResults).mockImplementationOnce(
      formatEnhancedResults
    )
    vi.mocked(vectorStore.getAllDocuments).mockImplementation(
      async ({ fileId = "", maxTokens: limit = Infinity }) => {
        const documents: vectorStore.VectorDocument[] = []
        let tokenCount = 0
        for (const tokens of files[fileId]) {
          if (tokenCount >= limit) break
          documents.push({
            content: "a".repeat(tokens * 4),
            embedding: [],
            metadata: { ...mockDocuments[0].metadata, fileId }
          })
          tokenCount += tokens
        }
        return { documents, tokenCount }
      }
    )
    const { documents } = await retrieveContext("query", Object.keys(files), {
      mode: "full",
      maxTokens
    })
    return documents.map(({ metadata }) => metadata.fileId)
  }

  it("gives every file a share when the first alone would fill the prompt", async () => {
    /** What the short file leaves over goes to the long ones. */
    expect(
      await readWithin(
        { long: Array(50).fill(100), short: [100], other: Array(50).fill(100) },
        1000
      )
    ).toEqual(["long", "long", "long", "short", "other", "other", "other"])
  })

  it("cuts an opening passage that is longer than its file's share", async () => {
    expect(
      await readWithin({ a: [500, 500], b: [500], c: [500, 500] }, 1000)
    ).toEqual(["a", "b", "c"])
  })

  it("falls back to full context when enhanced retrieval returns no results", async () => {
    const { retrieveContextEnhanced } = await import("../rag-pipeline")

    vi.mocked(retrieveContextEnhanced).mockResolvedValueOnce([])
    vi.mocked(vectorStore.getAllDocuments).mockResolvedValue({
      documents: mockDocuments,
      tokenCount: 100
    })

    const result = await retrieveContext("query", "file1")

    expect(vectorStore.getAllDocuments).toHaveBeenCalledWith(
      expect.objectContaining({ fileId: "file1", type: "file" })
    )
    expect(result.documents).toHaveLength(2)
  })

  it("adds file openings to passages that only came close", async () => {
    const { retrieveContextEnhanced } = await import("../rag-pipeline")
    const [opening, near] = mockDocuments.map((doc, id) => ({ ...doc, id }))
    vi.mocked(retrieveContextEnhanced).mockResolvedValueOnce([
      { document: near, score: 1, lowConfidence: true }
    ])
    vi.mocked(vectorStore.getAllDocuments).mockClear()
    vi.mocked(vectorStore.getAllDocuments).mockResolvedValueOnce({
      documents: [opening, near],
      tokenCount: 100
    })

    const result = await retrieveContext("what is this about?", "file1")

    expect(vectorStore.getAllDocuments).toHaveBeenCalledExactlyOnceWith({
      fileId: "file1",
      type: "file",
      limit: 2
    })
    expect(result.documents.map((doc) => doc.id)).toEqual([0, 1])
  })

  it("counts file openings towards the chosen number of passages", async () => {
    const { retrieveContextEnhanced } = await import("../rag-pipeline")
    const documents = [0, 1, 2, 3].map((id) => ({ ...mockDocuments[0], id }))
    const near = documents
      .slice(1)
      .map((document) => ({ document, score: 1, lowConfidence: true }))
    vi.mocked(retrieveContextEnhanced)
      .mockResolvedValueOnce(near)
      .mockResolvedValueOnce(near.slice(0, 1))
    vi.mocked(vectorStore.getAllDocuments).mockClear()
    vi.mocked(vectorStore.getAllDocuments).mockResolvedValueOnce({
      documents: [documents[0]],
      tokenCount: 4
    })

    const three = await retrieveContext("about?", "file1", { topK: 3 })
    expect(three.documents.map((doc) => doc.id)).toEqual([0, 1, 2])

    const one = await retrieveContext("about?", "file1", { topK: 1 })
    expect(one.documents.map((doc) => doc.id)).toEqual([1])
    expect(vectorStore.getAllDocuments).toHaveBeenCalledTimes(1)
  })

  it("searches a short file when the prompt would cut its end off", async () => {
    const { retrieveContextEnhanced } = await import("../rag-pipeline")
    vi.mocked(retrieveContextEnhanced).mockClear()
    vi.mocked(vectorStore.getAllDocuments).mockResolvedValue({
      documents: mockDocuments,
      tokenCount: 8
    })
    const fits = vi.fn(() => false)

    await retrieveContext("query", "file1", { passageTokens: 100, fits })

    expect(fits).toHaveBeenCalledOnce()
    expect(retrieveContextEnhanced).toHaveBeenCalledTimes(1)
  })

  it("sends short files whole without searching them", async () => {
    const { retrieveContextEnhanced } = await import("../rag-pipeline")
    vi.mocked(retrieveContextEnhanced).mockClear()
    vi.mocked(vectorStore.getAllDocuments).mockResolvedValue({
      documents: mockDocuments,
      tokenCount: 8
    })

    const fits = await retrieveContext("query", "file1", { passageTokens: 100 })
    expect(retrieveContextEnhanced).not.toHaveBeenCalled()
    expect(fits.documents).toEqual(mockDocuments)

    await retrieveContext("query", "file1", { passageTokens: 5 })
    expect(retrieveContextEnhanced).toHaveBeenCalledTimes(1)
  })

  it("never treats an empty file selection as every file", async () => {
    vi.mocked(vectorStore.getAllDocuments).mockClear()

    const result = await retrieveContext("summarize", [], { mode: "full" })

    expect(vectorStore.getAllDocuments).not.toHaveBeenCalled()
    expect(result.documents).toEqual([])
  })

  it("reads no more of each file than its share", async () => {
    vi.mocked(vectorStore.getAllDocuments).mockClear()
    vi.mocked(vectorStore.getAllDocuments).mockResolvedValue({
      documents: [mockDocuments[0]],
      tokenCount: 100
    })

    await retrieveContext("summarize", ["file1", "file2"], {
      mode: "full",
      maxTokens: 100
    })

    expect(
      vi
        .mocked(vectorStore.getAllDocuments)
        .mock.calls.map(([{ fileId, maxTokens }]) => [fileId, maxTokens])
    ).toEqual([
      ["file1", 50],
      ["file2", 50]
    ])
  })
})

it("uses bounded saved-file fallback when the real query-embedding pipeline fails", async () => {
  const actual =
    await vi.importActual<typeof import("../rag-pipeline")>("../rag-pipeline")
  const { retrieveContextEnhanced } = await import("../rag-pipeline")
  const { generateEmbedding } =
    await import("@/application/embeddings/embedding-service")
  vi.mocked(retrieveContextEnhanced).mockImplementationOnce(
    actual.retrieveContextEnhanced
  )
  vi.mocked(generateEmbedding).mockResolvedValueOnce({
    error: "provider offline"
  })
  const doc = {
    content: "Saved file content remains available",
    embedding: [1, 0],
    metadata: {
      source: "report.txt",
      type: "file" as const,
      fileId: "saved-file",
      timestamp: 1
    }
  }
  vi.mocked(vectorStore.getAllDocuments).mockResolvedValueOnce({
    documents: [doc],
    tokenCount: 8
  })
  const result = await retrieveContext("summarize", "saved-file", {
    maxTokens: 200
  })
  expect(vectorStore.getAllDocuments).toHaveBeenLastCalledWith({
    fileId: "saved-file",
    type: "file",
    maxTokens: 200
  })
  expect(result.documents).toEqual([doc])
})

describe("retrieveContextFromSources", () => {
  const twoChunks = ["unrelated", "keyword content"].map((pageContent) => ({
    pageContent,
    metadata: { fileId: "src-1" }
  }))

  it("returns empty context when sources array is empty", async () => {
    const result = await retrieveContextFromSources("query", [])

    expect(result).toEqual({ documents: [], formattedContext: "", sources: [] })
  })

  it("returns formatted results when embedding succeeds", async () => {
    const { formatEnhancedResults } = await import("../rag-pipeline")

    const sources = [
      {
        id: "src-1",
        title: "Test Title",
        content: "Some content about the topic"
      }
    ]
    const result = await retrieveContextFromSources("test query", sources)

    expect(formatEnhancedResults).toHaveBeenCalled()
    expect(result).toHaveProperty("formattedContext")
    expect(result).toHaveProperty("documents")
    expect(result).toHaveProperty("sources")
    expect(result.formattedContext).not.toBe("")
  })

  it("sends a short page whole, in reading order, without embedding it", async () => {
    const { generateEmbedding, generateEmbeddingsBatch } =
      await import("@/application/embeddings/embedding-service")
    const { chunkDocuments } = await import("@/lib/embeddings/chunker")
    vi.mocked(generateEmbedding).mockClear()
    vi.mocked(generateEmbeddingsBatch).mockClear()
    vi.mocked(chunkDocuments).mockResolvedValueOnce(
      ["opening", "the answer"].map((pageContent) => ({
        pageContent,
        metadata: { fileId: "1" }
      }))
    )

    const result = await retrieveContextFromSources(
      "answer",
      [{ id: "1", title: "A", content: "opening the answer" }],
      { topK: 2 }
    )

    expect(result.documents.map((doc) => doc.content)).toEqual([
      "opening",
      "the answer"
    ])
    expect(generateEmbedding).not.toHaveBeenCalled()
    expect(generateEmbeddingsBatch).not.toHaveBeenCalled()
  })

  describe("a page of more passages than are read by meaning at once", () => {
    const embeddedFor = async (
      question: string,
      { matchesOnly = false, aboutShips = 50 } = {}
    ) => {
      const { chunkDocuments } = await import("@/lib/embeddings/chunker")
      vi.mocked(chunkDocuments).mockResolvedValueOnce(
        Array.from({ length: 60 }, (_, index) => ({
          pageContent:
            index === 57
              ? "The ferry leaves at noon."
              : index < aboutShips
                ? `The ferry, part ${index}.`
                : `Passage ${index}.`,
          metadata: { fileId: "1" }
        }))
      )
      vi.mocked(generateEmbeddingsBatch).mockClear()
      vi.mocked(generateEmbeddingsBatch).mockImplementationOnce(
        async (texts) =>
          texts.map(() => ({
            embedding: [0.1, 0.2],
            model: "m",
            providerId: "p"
          })) as never
      )
      const result = await retrieveContextFromSources(
        question,
        [{ id: "1", title: "A", content: "a long page" }],
        { topK: 4, matchesOnly }
      )
      const [texts] = vi.mocked(generateEmbeddingsBatch).mock.calls[0]
      return { texts, result }
    }

    it("reads the best worded ones", async () => {
      const { texts, result } = await embeddedFor("When does the ferry leave?")
      expect(texts).toHaveLength(40)
      expect(texts).toContain("The ferry leaves at noon.")
      expect(result.documents.map(({ content }) => content)).toContain(
        "The ferry leaves at noon."
      )
    })

    it("reads all of them when the wording points at only a few", async () => {
      const { texts } = await embeddedFor("When does the ferry leave?", {
        aboutShips: 5
      })
      expect(texts).toHaveLength(60)
    })

    it("reads all of them when no wording matches", async () => {
      const { texts } = await embeddedFor("Wann fährt das Schiff ab?")
      expect(texts).toHaveLength(60)
    })

    it("reads all of them for Find on this page", async () => {
      const { texts } = await embeddedFor("When does the ferry leave?", {
        matchesOnly: true
      })
      expect(texts).toHaveLength(60)
    })
  })

  it("ranks a short page when the prompt would cut its end off", async () => {
    const { generateEmbeddingsBatch } =
      await import("@/application/embeddings/embedding-service")
    const { chunkDocuments } = await import("@/lib/embeddings/chunker")
    vi.mocked(chunkDocuments).mockResolvedValueOnce(
      ["Shipping takes a week.", "Order code XK-42 ships today."].map(
        (pageContent) => ({ pageContent, metadata: { fileId: "1" } })
      )
    )
    vi.mocked(generateEmbeddingsBatch).mockResolvedValueOnce([
      { embedding: [1, 0], model: "m", providerId: "p" },
      { embedding: [0, 1], model: "m", providerId: "p" }
    ])

    const result = await retrieveContextFromSources(
      "what about XK-42",
      [{ id: "1", title: "A", content: "page" }],
      { topK: 2, fits: () => false }
    )

    expect(result.documents[0].content).toContain("XK-42")
  })

  it("ranks the passage that uses the question's words above a closer vector", async () => {
    const { cosineSimilarity, generateEmbeddingsBatch } =
      await import("@/application/embeddings/embedding-service")
    const { chunkDocuments } = await import("@/lib/embeddings/chunker")
    vi.mocked(chunkDocuments).mockResolvedValueOnce(
      ["Shipping takes a week.", "Order code XK-42 ships today."].map(
        (pageContent) => ({ pageContent, metadata: { fileId: "1" } })
      )
    )
    vi.mocked(generateEmbeddingsBatch).mockResolvedValueOnce([
      { embedding: [1, 0], model: "m", providerId: "p" },
      { embedding: [0, 1], model: "m", providerId: "p" }
    ])
    vi.mocked(cosineSimilarity)
      .mockReturnValueOnce(0.6)
      .mockReturnValueOnce(0.5)

    const result = await retrieveContextFromSources(
      "what about XK-42",
      [{ id: "1", title: "A", content: "page" }],
      { topK: 1 }
    )

    expect(result.documents.map((doc) => doc.content)).toEqual([
      "Order code XK-42 ships today."
    ])
  })

  it("keeps both selected pages when the first has all the keyword matches", async () => {
    const { generateEmbedding } =
      await import("@/application/embeddings/embedding-service")
    const { chunkDocuments } = await import("@/lib/embeddings/chunker")
    vi.mocked(generateEmbedding).mockResolvedValueOnce({ error: "offline" })
    vi.mocked(chunkDocuments).mockResolvedValueOnce(
      ["route one", "route two", "alternative"].map((pageContent, index) => ({
        pageContent,
        metadata: { fileId: index < 2 ? "1" : "2" }
      }))
    )
    const result = await retrieveContextFromSources(
      "route",
      [
        { id: "1", title: "A", content: "route one route two" },
        { id: "2", title: "B", content: "alternative" }
      ],
      { topK: 2 }
    )
    expect(result.documents.map((doc) => doc.content)).toEqual([
      "route one",
      "alternative"
    ])
  })

  it("falls back to keyword context when embedding fails", async () => {
    const { generateEmbedding } =
      await import("@/application/embeddings/embedding-service")

    const { chunkDocuments } = await import("@/lib/embeddings/chunker")
    vi.mocked(generateEmbedding).mockResolvedValueOnce({ error: "failed" })

    const sources = [
      {
        id: "src-1",
        title: "Test Title",
        content: "keyword content for fallback"
      }
    ]
    vi.mocked(chunkDocuments).mockResolvedValueOnce(twoChunks)
    const result = await retrieveContextFromSources("keyword", sources, {
      topK: 1
    })

    expect(result).toHaveProperty("documents")
    expect(result).toHaveProperty("formattedContext")
    expect(result).toHaveProperty("sources")
  })

  it.each([
    ["磁気嵐はいつ発生した？", "昨夜、強い磁気嵐が発生した。", 1],
    ["Ollama's", "Ollama runs locally.", 1],
    ["Ollama’s", "Ollama runs locally.", 1],
    ["Где РФ?", "В докладе упоминается РФ.", 1],
    [
      "Where were pelicans seen?",
      "The pelican and pelicans were spotted near the river.",
      1
    ],
    ["", "The last passage must stay last for an empty query.", 0]
  ])(
    "ranks late keyword evidence for %j when embeddings fail",
    async (query, late, expectedIndex) => {
      const { generateEmbedding } =
        await import("@/application/embeddings/embedding-service")
      const { chunkDocuments } = await import("@/lib/embeddings/chunker")
      const early = "The first passage lists dates and names."
      vi.mocked(generateEmbedding).mockResolvedValueOnce({ error: "offline" })
      vi.mocked(chunkDocuments).mockResolvedValueOnce(
        [early, late].map((pageContent, chunkIndex) => ({
          pageContent,
          metadata: { chunkIndex }
        }))
      )

      const result = await retrieveContextFromSources(
        query,
        [{ id: "tab", title: "Notes", content: `${early}\n\n${late}` }],
        { topK: 1 }
      )
      expect(result.documents).toMatchObject([
        { content: [early, late][expectedIndex], embedding: [] }
      ])
    }
  )

  it("falls back to keyword context when a source embedding is rate-limited", async () => {
    const { generateEmbeddingsBatch } =
      await import("@/application/embeddings/embedding-service")

    const { chunkDocuments } = await import("@/lib/embeddings/chunker")
    vi.mocked(chunkDocuments).mockResolvedValueOnce(twoChunks)
    vi.mocked(generateEmbeddingsBatch).mockResolvedValueOnce([
      { error: "rate limited", failure: { status: 429 } },
      { error: "rate limited", failure: { status: 429 } }
    ] as any)
    const sources = [
      {
        id: "src-1",
        title: "Test Title",
        content: "keyword content for rate limit fallback"
      }
    ]
    const result = await retrieveContextFromSources("keyword", sources, {
      topK: 1
    })

    expect(result.documents).toMatchObject([
      { content: "keyword content", embedding: [] }
    ])
  })

  it("ranks a passage by its words when only its embedding failed", async () => {
    const { generateEmbeddingsBatch } =
      await import("@/application/embeddings/embedding-service")
    const { chunkDocuments } = await import("@/lib/embeddings/chunker")
    vi.mocked(chunkDocuments).mockResolvedValueOnce([
      ...twoChunks,
      { pageContent: "also unrelated", metadata: { fileId: "src-1" } }
    ])
    vi.mocked(generateEmbeddingsBatch).mockResolvedValueOnce([
      { embedding: [0.1, 0.2], model: "test-model", providerId: "ollama" },
      { error: "rate limited", failure: { status: 429 } },
      { error: "rate limited", failure: { status: 429 } }
    ] as any)

    const result = await retrieveContextFromSources(
      "keyword",
      [{ id: "src-1", title: "Test Title", content: "page" }],
      { topK: 2 }
    )

    expect(result.documents).toMatchObject([
      { content: "keyword content", embedding: [] },
      { content: "unrelated", embedding: [0.1, 0.2] }
    ])
  })

  it("applies a similarity floor only when a knowledge set sets one", async () => {
    const { cosineSimilarity, generateEmbeddingsBatch } =
      await import("@/application/embeddings/embedding-service")
    const { chunkDocuments } = await import("@/lib/embeddings/chunker")
    vi.mocked(chunkDocuments).mockResolvedValueOnce(twoChunks)
    vi.mocked(generateEmbeddingsBatch).mockResolvedValueOnce([
      { embedding: [1, 0], model: "m", providerId: "p" },
      { embedding: [0, 1], model: "m", providerId: "p" }
    ])
    vi.mocked(cosineSimilarity)
      .mockReturnValueOnce(0.2)
      .mockReturnValueOnce(0.7)

    const result = await retrieveContextFromSources(
      "question",
      [{ id: "src-1", title: "Test Title", content: "page" }],
      { minSimilarity: 0.6 }
    )

    expect(result.documents.map((doc) => doc.content)).toEqual([
      "keyword content"
    ])
  })
})

describe("reformulateQuestion", () => {
  const chatHistory = [
    { role: "user" as const, content: "Tell me about modules." },
    {
      role: "assistant" as const,
      content: "Modules are reusable units of code."
    }
  ]

  it("returns the reformulated question from modelInvokeFn", async () => {
    const modelInvokeFn = vi
      .fn()
      .mockResolvedValue("What is the purpose of this module?")

    const result = await reformulateQuestion(
      "What does it do?",
      chatHistory,
      modelInvokeFn
    )

    expect(result).toBe("What is the purpose of this module?")
    expect(modelInvokeFn).toHaveBeenCalledOnce()
  })

  it("returns original question when modelInvokeFn returns empty string", async () => {
    const modelInvokeFn = vi.fn().mockResolvedValue("")

    const result = await reformulateQuestion(
      "What does it do?",
      chatHistory,
      modelInvokeFn
    )

    expect(result).toBe("What does it do?")
  })

  it.each([
    "Here are a few ways to rephrase the follow-up question:",
    "**Standalone question:**"
  ])(
    "keeps the question when the model only announces one: %s",
    async (reply) => {
      expect(
        await reformulateQuestion(
          "What does it do?",
          chatHistory,
          async () => reply
        )
      ).toBe("What does it do?")
    }
  )

  it("puts the question in as it was typed", async () => {
    const invoke = vi.fn().mockResolvedValue("")
    await reformulateQuestion("Why $& and $1?", chatHistory, invoke)
    expect(invoke.mock.calls[0][0]).toContain("Question: Why $& and $1?")
  })

  it("uses questionPromptOverride instead of config when provided", async () => {
    const { knowledgeConfig } = await import("@/lib/config/knowledge-config")
    const modelInvokeFn = vi.fn().mockResolvedValue("Reformulated question")
    const overrideTemplate =
      "Custom history: {chat_history}\nCustom question: {question}"

    const result = await reformulateQuestion(
      "What does it do?",
      chatHistory,
      modelInvokeFn,
      overrideTemplate
    )

    expect(knowledgeConfig.getQuestionPrompt).not.toHaveBeenCalled()
    expect(modelInvokeFn).toHaveBeenCalledWith(
      expect.stringContaining("Custom history:")
    )
    expect(result).toBe("Reformulated question")
  })
})

describe("retrieveContextFromSources with matchesOnly", () => {
  const PAGE = [
    "Krill live in the Southern Ocean.",
    "The population weighs 379 million tonnes.",
    "Whales feed on them in the summer."
  ]
  /** Closeness per passage, in cosine, as the model named reports it. */
  const search = async (
    query: string,
    closeness: number[] | "offline",
    {
      page = PAGE,
      model = "bge-m3",
      passageTokens
    }: { page?: string[]; model?: string; passageTokens?: number } = {}
  ) => {
    const { cosineSimilarity, generateEmbedding, generateEmbeddingsBatch } =
      await import("@/application/embeddings/embedding-service")
    const { chunkDocuments } = await import("@/lib/embeddings/chunker")
    const { getEmbeddingConfig } = await import("@/lib/embeddings/config")
    vi.mocked(getEmbeddingConfig).mockResolvedValueOnce({
      chunkSize: 500,
      minRerankScore: 0.6
    } as never)
    vi.mocked(chunkDocuments).mockResolvedValueOnce(
      page.map((pageContent) => ({ pageContent, metadata: { fileId: "7" } }))
    )
    vi.mocked(generateEmbedding).mockResolvedValueOnce(
      closeness === "offline"
        ? { error: "offline" }
        : { embedding: [1, 0], model, providerId: "p" }
    )
    if (closeness !== "offline") {
      vi.mocked(generateEmbeddingsBatch).mockResolvedValueOnce(
        page.map(() => ({ embedding: [0, 1], model: "m", providerId: "p" }))
      )
      for (const value of closeness)
        vi.mocked(cosineSimilarity).mockReturnValueOnce(value)
    }
    const result = await retrieveContextFromSources(
      query,
      [{ id: "7", title: "Krill", content: page.join("\n") }],
      { topK: 8, matchesOnly: true, passageTokens }
    )
    return result.documents.map((doc) => doc.content)
  }

  it("keeps the passages close to the question, not the whole short page", async () => {
    expect(await search("how much do they weigh?", [0.1, 0.5, 0.15])).toEqual([
      PAGE[1]
    ])
  })

  it("returns nothing when nothing is close", async () => {
    expect(await search("write a poem", [0.1, 0.12, 0.05])).toEqual([])
  })

  it("asks the wording too when the model cannot read the question", async () => {
    const german = {
      model: "all-minilm-l6-v2",
      page: [
        "Krill lebt im Südpolarmeer.",
        "Die Population wiegt 379 Millionen Tonnen.",
        "Wale fressen ihn im Sommer."
      ]
    }
    const close = [0.6, 0.6, 0.6]
    expect(await search("Übersetze deine Antwort", close, german)).toEqual([])
    expect(
      await search("Wie viele Tonnen wiegt die Population?", close, german)
    ).toEqual([german.page[1]])
  })

  it("matches by wording alone when nothing can be embedded", async () => {
    expect(await search("population", "offline")).toEqual([PAGE[1]])
    expect(await search("write a poem", "offline")).toEqual([])
  })

  it("stays within the space for passages", async () => {
    const { formatEnhancedResults } = await import("../rag-pipeline")
    await search("krill", [0.5, 0.5, 0.5], { passageTokens: 120 })
    expect(vi.mocked(formatEnhancedResults).mock.lastCall?.[1]).toBe(120)
  })
})

describe("a page nobody chose to send", () => {
  const search = () =>
    retrieveContextFromSources(
      "chunk?",
      [{ id: "src-1", title: "Test Title", content: "chunk content" }],
      { matchesOnly: true, ownNetworkOnly: true }
    )

  it("is searched by its words when the search model is a remote one", async () => {
    vi.mocked(generateEmbedding).mockClear()
    vi.mocked(generateEmbeddingsBatch).mockClear()
    strategy.own = []
    expect((await search()).sources).toHaveLength(1)
    expect(generateEmbedding).not.toHaveBeenCalled()
    expect(generateEmbeddingsBatch).not.toHaveBeenCalled()
  })

  it("is searched with a model on the user's own machines and no other", async () => {
    strategy.own = ["local"]
    await search()
    const plan = { attempts: ["local"] }
    expect(vi.mocked(generateEmbedding).mock.lastCall?.[3]).toEqual({ plan })
    expect(vi.mocked(generateEmbeddingsBatch).mock.lastCall?.[4]).toEqual(plan)
  })
})
