import { beforeEach, describe, expect, it, vi } from "vitest"
import {
  keywordIndexManager,
  matchByWording,
  rankByKeyword,
  tokenizeForSearch
} from "../keyword-index"
import type { VectorDocument } from "../vector-store"

describe("Keyword Index Manager", () => {
  beforeEach(() => {
    // Clear index before each test
    keywordIndexManager.clear()
  })

  describe("addDocument", () => {
    it("should add document to keyword index", () => {
      const document: VectorDocument = {
        id: 1,
        content: "The quick brown fox jumps over the lazy dog",
        embedding: [0.1, 0.2, 0.3],
        metadata: {
          source: "",
          type: "chat",
          sessionId: "test-session",
          timestamp: Date.now()
        }
      }

      keywordIndexManager.addDocument(1, document.content, document)

      const stats = keywordIndexManager.getStats()
      expect(stats.documentCount).toBe(1)
    })

    it("should update existing document", () => {
      const doc1: VectorDocument = {
        id: 1,
        content: "First version",
        embedding: [0.1, 0.2, 0.3],
        metadata: {
          source: "",
          type: "chat",
          sessionId: "test",
          timestamp: Date.now()
        }
      }
      const doc2: VectorDocument = {
        id: 1,
        content: "Second version",
        embedding: [0.1, 0.2, 0.3],
        metadata: {
          source: "",
          type: "chat",
          sessionId: "test",
          timestamp: Date.now()
        }
      }

      keywordIndexManager.addDocument(1, doc1.content, doc1)
      keywordIndexManager.addDocument(1, doc2.content, doc2)

      const stats = keywordIndexManager.getStats()
      expect(stats.documentCount).toBe(1) // Should replace, not add new
    })

    it("should handle multiple documents", () => {
      for (let i = 1; i <= 5; i++) {
        const doc: VectorDocument = {
          id: i,
          content: `Document ${i}`,
          embedding: [0.1, 0.2, 0.3],
          metadata: {
            source: "",
            type: "chat",
            sessionId: "test",
            timestamp: Date.now()
          }
        }
        keywordIndexManager.addDocument(i, doc.content, doc)
      }

      const stats = keywordIndexManager.getStats()
      expect(stats.documentCount).toBe(5)
    })
  })

  describe("search", () => {
    const documents = [
      { id: 1, content: "JavaScript programming language" },
      { id: 2, content: "Python programming tutorial" },
      { id: 3, content: "Web development with React" },
      { id: 4, content: "Machine learning in Python" },
      { id: 5, content: "TypeScript advanced features" }
    ]
    /** The index keeps no text, so a hit's words are looked up by its id. */
    const contentOf = (result: { id: number }) =>
      documents.find((doc) => doc.id === result.id)?.content ?? ""

    beforeEach(() => {
      // Add test documents
      documents.forEach(({ id, content }) => {
        const doc: VectorDocument = {
          id,
          content,
          embedding: [0.1, 0.2, 0.3],
          metadata: {
            source: "",
            type: "chat",
            sessionId: "test",
            timestamp: Date.now()
          }
        }
        keywordIndexManager.addDocument(id, content, doc)
      })
    })

    it("should find exact keyword matches", () => {
      const results = keywordIndexManager.search("Python")

      expect(results.length).toBeGreaterThan(0)
      expect(results.some((r) => contentOf(r).includes("Python"))).toBe(true)
    })

    it("matches words inside unspaced Chinese and Japanese text", () => {
      const texts = [
        "昨夜、強い磁気嵐が発生した。",
        "今天天气很好，适合散步。",
        "The weather is fine."
      ]
      expect(rankByKeyword("磁気嵐はいつ？", texts)).toEqual([0])
      expect(rankByKeyword("天气怎么样", texts)).toEqual([1])
      expect(tokenizeForSearch("GPT模型测试 v2")).toEqual([
        "GPT",
        "模型",
        "型测",
        "测试",
        "v2"
      ])
    })

    it("ignores filler words unless they are all there is", () => {
      const texts = ["What is the way to do it?", "Turbine maintenance"]
      expect(rankByKeyword("What is the turbine?", texts)).toEqual([1])
      expect(rankByKeyword("what is it", texts)).toEqual([0])
      expect(rankByKeyword("WHO", ["WHO guidance", "other"])).toEqual([0])
    })

    it("tolerates typos in long words only", () => {
      expect(rankByKeyword("maintenence", ["maintenance"])).toEqual([0])
      expect(rankByKeyword("cat", ["car"])).toEqual([])
    })

    it("should find documents by hyphenated filename", () => {
      const document: VectorDocument = {
        id: 6,
        content: "Notes about long-term memory",
        embedding: [0.1, 0.2, 0.3],
        metadata: {
          source: "ChatGPT-Memory.txt",
          title: "ChatGPT-Memory.txt",
          type: "file",
          timestamp: Date.now()
        }
      }

      keywordIndexManager.addDocument(6, document.content, document)

      const results = keywordIndexManager.search("ChatGPT-Memory.txt", {
        combineWith: "AND"
      })

      expect(results.some((result) => result.id === 6)).toBe(true)
    })

    it("should be case-insensitive", () => {
      const results1 = keywordIndexManager.search("python")
      const results2 = keywordIndexManager.search("PYTHON")
      const results3 = keywordIndexManager.search("Python")

      expect(results1.length).toBe(results2.length)
      expect(results2.length).toBe(results3.length)
    })

    it("should find multiple documents for common terms", () => {
      const results = keywordIndexManager.search("programming")

      expect(results.length).toBeGreaterThanOrEqual(2)
      expect(
        results.every((r) => contentOf(r).toLowerCase().includes("programming"))
      ).toBe(true)
    })

    it("should support fuzzy search for typos", () => {
      const results = keywordIndexManager.search("Pythn", { fuzzy: 0.3 })

      expect(results.length).toBeGreaterThan(0)
      expect(results.some((r) => contentOf(r).includes("Python"))).toBe(true)
    })

    it("should support prefix matching", () => {
      const results = keywordIndexManager.search("prog", { prefix: true })

      expect(results.length).toBeGreaterThan(0)
      expect(
        results.some((r) => contentOf(r).toLowerCase().includes("programming"))
      ).toBe(true)
    })

    it("should respect limit option", () => {
      const results = keywordIndexManager.search("programming", { limit: 1 })

      expect(results.length).toBeLessThanOrEqual(1)
    })

    it("should return results with scores", () => {
      const results = keywordIndexManager.search("Python")

      expect(results.length).toBeGreaterThan(0)
      results.forEach((result) => {
        expect(result).toHaveProperty("score")
        expect(result.score).toBeGreaterThan(0)
      })
    })

    it("should return matched terms", () => {
      const results = keywordIndexManager.search("Python programming")

      expect(results.length).toBeGreaterThan(0)
      results.forEach((result) => {
        expect(result).toHaveProperty("terms")
        expect(Array.isArray(result.terms)).toBe(true)
      })
    })

    it("should handle empty query", () => {
      const results = keywordIndexManager.search("")

      expect(results).toEqual([])
    })

    it("should handle query with no matches", () => {
      const results = keywordIndexManager.search("nonexistent_term_12345")

      expect(results).toEqual([])
    })

    it("should support AND combination", () => {
      const results = keywordIndexManager.search("Python programming", {
        combineWith: "AND"
      })

      results.forEach((result) => {
        const content = contentOf(result).toLowerCase()
        expect(
          content.includes("python") && content.includes("programming")
        ).toBe(true)
      })
    })

    it("should support OR combination", () => {
      const results = keywordIndexManager.search("Python JavaScript", {
        combineWith: "OR"
      })

      expect(results.length).toBeGreaterThan(0)
      results.forEach((result) => {
        const content = contentOf(result).toLowerCase()
        expect(
          content.includes("python") || content.includes("javascript")
        ).toBe(true)
      })
    })

    it("filters scope before applying the result limit", () => {
      const scopedDoc: VectorDocument = {
        id: 6,
        content: "Python programming tutorial",
        embedding: [0.1, 0.2, 0.3],
        metadata: {
          source: "",
          type: "chat",
          sessionId: "wanted",
          timestamp: Date.now()
        }
      }
      keywordIndexManager.addDocument(6, scopedDoc.content, scopedDoc)

      const results = keywordIndexManager.search("Python", {
        limit: 1,
        filter: (document) => document.metadata.sessionId === "wanted"
      })

      expect(results).toHaveLength(1)
      expect(results[0].id).toBe(6)
    })
  })

  describe("removeDocument", () => {
    it("should remove document from index", () => {
      const doc: VectorDocument = {
        id: 1,
        content: "Test document",
        embedding: [0.1, 0.2, 0.3],
        metadata: {
          source: "",
          type: "chat",
          sessionId: "test",
          timestamp: Date.now()
        }
      }

      keywordIndexManager.addDocument(1, doc.content, doc)
      expect(keywordIndexManager.getStats().documentCount).toBe(1)

      keywordIndexManager.removeDocument(1)
      expect(keywordIndexManager.getStats().documentCount).toBe(0)
    })

    it("should handle removing non-existent document", () => {
      keywordIndexManager.removeDocument(999)
      expect(keywordIndexManager.getStats().documentCount).toBe(0)
    })

    it("should allow re-adding after removal", () => {
      const doc: VectorDocument = {
        id: 1,
        content: "Test document",
        embedding: [0.1, 0.2, 0.3],
        metadata: {
          source: "",
          type: "chat",
          sessionId: "test",
          timestamp: Date.now()
        }
      }

      keywordIndexManager.addDocument(1, doc.content, doc)
      keywordIndexManager.removeDocument(1)
      keywordIndexManager.addDocument(1, doc.content, doc)

      expect(keywordIndexManager.getStats().documentCount).toBe(1)
    })
  })

  describe("clear", () => {
    it("should clear all documents", () => {
      for (let i = 1; i <= 5; i++) {
        const doc: VectorDocument = {
          id: i,
          content: `Document ${i}`,
          embedding: [0.1, 0.2, 0.3],
          metadata: {
            source: "",
            type: "chat",
            sessionId: "test",
            timestamp: Date.now()
          }
        }
        keywordIndexManager.addDocument(i, doc.content, doc)
      }

      keywordIndexManager.clear()

      const stats = keywordIndexManager.getStats()
      expect(stats.documentCount).toBe(0)
    })
  })

  describe("getStats", () => {
    it("should return correct statistics", () => {
      const stats = keywordIndexManager.getStats()

      expect(stats).toHaveProperty("documentCount")
      expect(stats).toHaveProperty("termCount")
      expect(stats).toHaveProperty("memorySizeMB")
      expect(stats.documentCount).toBe(0)
    })

    it("should update stats when documents are added", () => {
      const doc: VectorDocument = {
        id: 1,
        content: "Test document",
        embedding: [0.1, 0.2, 0.3],
        metadata: {
          source: "",
          type: "chat",
          sessionId: "test",
          timestamp: Date.now()
        }
      }

      keywordIndexManager.addDocument(1, doc.content, doc)

      const stats = keywordIndexManager.getStats()
      expect(stats.documentCount).toBe(1)
      expect(stats.termCount).toBe(1)
    })
  })

  describe("buildFromDocuments", () => {
    it("should build index from document array", async () => {
      const documents: VectorDocument[] = []
      for (let i = 1; i <= 10; i++) {
        documents.push({
          id: i,
          content: `Document ${i} content`,
          embedding: [0.1, 0.2, 0.3],
          metadata: {
            source: "",
            type: "chat",
            sessionId: "test",
            timestamp: Date.now()
          }
        })
      }

      await keywordIndexManager.buildFromDocuments(documents)

      const stats = keywordIndexManager.getStats()
      expect(stats.documentCount).toBe(10)
    })

    it("should track build progress", async () => {
      const documents: VectorDocument[] = []
      for (let i = 1; i <= 20; i++) {
        documents.push({
          id: i,
          content: `Document ${i}`,
          embedding: [0.1, 0.2, 0.3],
          metadata: {
            source: "",
            type: "chat",
            sessionId: "test",
            timestamp: Date.now()
          }
        })
      }

      const progressUpdates: number[] = []
      await keywordIndexManager.buildFromDocuments(
        documents,
        (current, total) => {
          progressUpdates.push(current / total)
        }
      )

      expect(progressUpdates.length).toBeGreaterThan(0)
      expect(progressUpdates[progressUpdates.length - 1]).toBe(1) // Final progress should be 100%
    })

    it("should clear existing index before building", async () => {
      // Add initial documents
      const doc1: VectorDocument = {
        id: 1,
        content: "Initial document",
        embedding: [0.1, 0.2, 0.3],
        metadata: {
          source: "",
          type: "chat",
          sessionId: "test",
          timestamp: Date.now()
        }
      }
      keywordIndexManager.addDocument(1, doc1.content, doc1)

      // Build from new documents
      const newDocuments: VectorDocument[] = [
        {
          id: 2,
          content: "New document",
          embedding: [0.1, 0.2, 0.3],
          metadata: {
            source: "",
            type: "chat",
            sessionId: "test",
            timestamp: Date.now()
          }
        }
      ]

      await keywordIndexManager.buildFromDocuments(newDocuments)

      const stats = keywordIndexManager.getStats()
      expect(stats.documentCount).toBe(1) // Should only have new document
    })

    it("should handle empty document array", async () => {
      await keywordIndexManager.buildFromDocuments([])

      const stats = keywordIndexManager.getStats()
      expect(stats.documentCount).toBe(0)
    })
  })

  describe("build and prefix limits", () => {
    const row = (id: number, content: string): VectorDocument => ({
      id,
      content,
      embedding: [0.1, 0.2],
      metadata: { source: "", type: "chat", timestamp: 1 }
    })

    it("builds from id-ordered batches until one comes back empty", async () => {
      const pages = [
        [row(1, "alpha beta"), row(2, "alpha gamma")],
        [row(3, "alpha delta")],
        []
      ]
      const readBatch = vi.fn(async () => pages.shift() ?? [])

      await keywordIndexManager.buildFromBatches(readBatch)

      expect(readBatch).toHaveBeenNthCalledWith(1, undefined)
      expect(readBatch).toHaveBeenNthCalledWith(2, 2)
      expect(readBatch).toHaveBeenNthCalledWith(3, 3)
      expect(keywordIndexManager.getStats().documentCount).toBe(3)
    })

    it("stops filling an index that was cleared mid-build", async () => {
      let calls = 0
      await keywordIndexManager.buildFromBatches(async () => {
        calls += 1
        if (calls === 1) return [row(1, "alpha")]
        keywordIndexManager.clear()
        return [row(2, "beta")]
      })

      expect(keywordIndexManager.getStats().documentCount).toBe(0)
    })

    it("does not expand one- or two-letter terms as prefixes", () => {
      keywordIndexManager.addDocument(1, "programming", row(1, "programming"))

      expect(keywordIndexManager.search("pr", { fuzzy: 0 })).toHaveLength(0)
      expect(keywordIndexManager.search("pro", { fuzzy: 0 })).toHaveLength(1)
    })
  })

  describe("retention", () => {
    const withVectors = (id: number, content: string): VectorDocument => ({
      id,
      content,
      embedding: [0.1, 0.2, 0.3, 0.4],
      normalizedEmbedding: [0.1, 0.2, 0.3, 0.4],
      norm: 1,
      metadata: {
        source: "",
        type: "chat",
        timestamp: Date.now()
      }
    })

    it("retains no embedding arrays", () => {
      const document = withVectors(1, "retention check")
      keywordIndexManager.addDocument(1, document.content, document)

      const [result] = keywordIndexManager.search("retention")

      expect(result).toBeDefined()
      expect(result.id).toBe(1)
      expect(result.document).not.toHaveProperty("embedding")
      expect(result.document).not.toHaveProperty("normalizedEmbedding")
      expect(result.document).not.toHaveProperty("norm")
    })

    it("keeps no copy of the indexed content", () => {
      const content = "unique content retained outside MiniSearch"
      const document = withVectors(8, content)
      keywordIndexManager.addDocument(8, content, document)
      const index = (
        keywordIndexManager as unknown as { index: { toJSON: () => unknown } }
      ).index

      expect(JSON.stringify(index.toJSON())).not.toContain(content)
      expect(
        keywordIndexManager.search("unique")[0].document
      ).not.toHaveProperty("content")
    })

    it("captures the embedding dimension so filtering stays synchronous", () => {
      const document = withVectors(2, "dimension check")
      keywordIndexManager.addDocument(2, document.content, document)

      const [result] = keywordIndexManager.search("dimension")

      expect(result.document.embeddingDim).toBe(4)
    })

    it("prefers a recorded metadata dimension over the array length", () => {
      const document = withVectors(3, "recorded dimension")
      document.metadata.embeddingDim = 768
      keywordIndexManager.addDocument(3, document.content, document)

      const [result] = keywordIndexManager.search("recorded")

      expect(result.document.embeddingDim).toBe(768)
    })

    it("estimates size without serializing the corpus", () => {
      keywordIndexManager.addDocument(4, "a".repeat(1000), {
        ...withVectors(4, "a".repeat(1000))
      })
      const grown = keywordIndexManager.getStats().memorySizeMB

      keywordIndexManager.removeDocument(4)
      const shrunk = keywordIndexManager.getStats().memorySizeMB

      expect(grown).toBeGreaterThan(shrunk)
      expect(shrunk).toBe(0)
    })

    it("keeps the size estimate correct when a document is replaced", () => {
      keywordIndexManager.addDocument(5, "short", withVectors(5, "short"))
      const afterShort = keywordIndexManager.getStats().memorySizeMB

      keywordIndexManager.addDocument(
        5,
        "a".repeat(5000),
        withVectors(5, "a".repeat(5000))
      )
      const afterLong = keywordIndexManager.getStats().memorySizeMB

      keywordIndexManager.addDocument(5, "short", withVectors(5, "short"))
      const backToShort = keywordIndexManager.getStats().memorySizeMB

      expect(afterLong).toBeGreaterThan(afterShort)
      expect(backToShort).toBeCloseTo(afterShort, 10)
    })
  })
})

describe("matchByWording", () => {
  const page = [
    "Krill live in the Southern Ocean and swarm near the ice.",
    "The population was estimated at 379 million tonnes in 2009.",
    "Whales and penguins feed on krill in the summer.",
    "Fishing boats take the catch for oil and feed."
  ]

  it.each([
    ["population estimated in 2009", [1]],
    ["which animals feed on krill in summer?", [2]],
    ["penguin", [2]]
  ])("finds the passage that %s is about", (query, expected) => {
    const matched = matchByWording(query, page)
    for (const index of expected) expect(matched[index]).toBe(true)
  })

  it.each([
    "translate your last answer to Spanish",
    "write a poem about a rainy city",
    "schreib mir bitte eine kurze E-Mail",
    ""
  ])("matches nothing for %j", (query) => {
    expect(matchByWording(query, page)).toEqual([false, false, false, false])
  })

  it("works without spaces between words", () => {
    expect(
      matchByWording("磷虾的数量", ["磷虾的数量约为三亿吨。", "企鹅住在冰上。"])
    ).toEqual([true, false])
  })
})
