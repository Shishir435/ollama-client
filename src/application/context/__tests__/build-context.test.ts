import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

// Every external dep is mocked at the module boundary so we can drive
// the orchestration logic deterministically without booting the real
// RAG pipeline. Imports go BELOW the vi.mock calls — vitest hoists
// them, but explicit ordering helps when reading the file top to bottom.

vi.mock("@/application/context/rag", () => ({
  reformulateQuestion: vi.fn(),
  retrieveContext: vi.fn(),
  retrieveContextFromSources: vi.fn()
}))

vi.mock("@/application/context/rag/query-classifier", () => ({
  classifyQuery: vi.fn()
}))

vi.mock("@/application/context/rag/rag-pipeline", () => ({
  retrieveContextEnhanced: vi.fn(),
  formatEnhancedResults: vi.fn()
}))

vi.mock("@/lib/knowledge/knowledge-sets", () => ({
  DEFAULT_KNOWLEDGE_SET_ID: "default",
  DEFAULT_RAG_PROMPT: "Use context. If absent, say you don't know.",
  getActiveKnowledgeSet: vi.fn(),
  getKnowledgeSet: vi.fn(),
  getKnowledgeSetFileIds: vi.fn()
}))

vi.mock(
  "@/lib/repositories/model-preferences",
  () => import("@/test/model-preferences-fake")
)
vi.mock("@/lib/plasmo-global-storage", () => ({
  getPlasmoStoredValue: vi.fn(),
  plasmoSyncStorage: {
    get: vi.fn(),
    set: vi.fn(),
    remove: vi.fn(),
    clear: vi.fn(),
    watch: vi.fn()
  }
}))

vi.mock("@/lib/repositories/ingestion-runs", () => ({
  listIncompleteIngestionRuns: vi.fn(async () => [])
}))

/** Every file has passages, unless a test names it as never embedded. */
const neverEmbedded = vi.hoisted(() => new Set<string>())
vi.mock("@/lib/embeddings/db", () => ({
  vectorDb: {
    vectors: {
      where: () => ({
        equals: (fileId: string) => ({
          count: async () => (neverEmbedded.has(fileId) ? 0 : 1)
        })
      })
    }
  }
}))

vi.mock("../chat-pages", () => ({
  findChatPages: vi.fn(),
  pagesStillAllowed: vi.fn()
}))

vi.mock("@/lib/providers/factory", () => ({
  ProviderFactory: {
    getProviderForModel: vi.fn()
  }
}))

import {
  reformulateQuestion,
  retrieveContext,
  retrieveContextFromSources
} from "@/application/context/rag"
import { classifyQuery } from "@/application/context/rag/query-classifier"
import {
  formatEnhancedResults,
  retrieveContextEnhanced
} from "@/application/context/rag/rag-pipeline"
import { knowledgeConfig } from "@/lib/config/knowledge-config"
import {
  getActiveKnowledgeSet,
  getKnowledgeSet,
  getKnowledgeSetFileIds
} from "@/lib/knowledge/knowledge-sets"
import { getPlasmoStoredValue } from "@/lib/plasmo-global-storage"
import { ProviderFactory } from "@/lib/providers/factory"
import { listIncompleteIngestionRuns } from "@/lib/repositories/ingestion-runs"
import {
  resetModelPreferences,
  seedModelPreferences
} from "@/test/model-preferences-fake"
import type { ChatMessage } from "@/types"
import { type BuildRagContextOptions, buildRagContext } from "../build-context"
import { findChatPages, pagesStillAllowed } from "../chat-pages"

const mockedClassify = vi.mocked(classifyQuery)
const mockedRetrieve = vi.mocked(retrieveContext)
const mockedRetrieveFromSources = vi.mocked(retrieveContextFromSources)
const mockedReformulate = vi.mocked(reformulateQuestion)
const mockedGetActiveKnowledgeSet = vi.mocked(getActiveKnowledgeSet)
const mockedGetKnowledgeSetFileIds = vi.mocked(getKnowledgeSetFileIds)
const mockedStorageGet = vi.mocked(getPlasmoStoredValue)
const mockedGetProvider = vi.mocked(ProviderFactory.getProviderForModel)
const mockedRetrieveEnhanced = vi.mocked(retrieveContextEnhanced)
const mockedFormatEnhanced = vi.mocked(formatEnhancedResults)

const toastSpy = vi.fn()

const defaults = (
  overrides: Partial<BuildRagContextOptions> = {}
): BuildRagContextOptions => ({
  rawInput: "Hello",
  files: undefined,
  messages: [],
  hasTabContext: false,
  contextText: "",
  tabDocuments: [],
  memoryEnabled: true,
  maxTabContextChars: 4000,
  maxRagContextChars: 4000,
  groundedOnlyMode: false,
  selectedModel: "llama3",
  selectedModelRef: { providerId: "ollama", modelId: "llama3" },
  customModel: undefined,
  toast: toastSpy,
  ...overrides
})

const ragsetOn = () =>
  mockedClassify.mockReturnValue({
    intent: "knowledge_query",
    confidence: 0.9,
    shouldUseRAG: true,
    suggestedTopK: 5,
    suggestedMaxTokens: 1600,
    suggestedMode: "hybrid"
  } as never)

beforeEach(() => {
  vi.resetAllMocks()
  resetModelPreferences()
  vi.mocked(getKnowledgeSet).mockImplementation(() =>
    mockedGetActiveKnowledgeSet()
  )
  // Default to "RAG enabled" so each test only flips what it cares about.
  mockedStorageGet.mockResolvedValue(true as never)
  mockedGetActiveKnowledgeSet.mockResolvedValue(undefined)
  mockedGetKnowledgeSetFileIds.mockResolvedValue([])
  mockedRetrieve.mockResolvedValue({
    documents: [],
    formattedContext: "",
    sources: []
  } as never)
  mockedRetrieveFromSources.mockResolvedValue({
    documents: [],
    formattedContext: "",
    sources: []
  } as never)
  mockedReformulate.mockResolvedValue("")
  // Default: no memory recall unless a test opts in.
  mockedRetrieveEnhanced.mockResolvedValue([] as never)
  mockedFormatEnhanced.mockReturnValue({
    documents: [],
    formattedContext: "",
    sources: []
  } as never)
})

describe("RAG off (storage USE_RAG=false)", () => {
  it("returns the raw user content unchanged and skips classify+retrieve", async () => {
    mockedStorageGet.mockResolvedValueOnce(false as never)
    const result = await buildRagContext(defaults({ rawInput: "Hi there" }))

    expect(result.contentWithRAG).toBe("Hi there")
    expect(result.ragSources).toBeNull()
    expect(result.promptContextStats.ragContextLength).toBe(0)
    expect(result.promptContextStats.tabContextLength).toBe(0)
    expect(result.pageContextAdded).toBe(false)
    expect(mockedClassify).not.toHaveBeenCalled()
    expect(mockedRetrieve).not.toHaveBeenCalled()
  })

  it("undefined USE_RAG storage value defaults to ON", async () => {
    mockedStorageGet.mockResolvedValueOnce(undefined as never)
    ragsetOn()
    await buildRagContext(defaults())
    expect(mockedClassify).toHaveBeenCalledTimes(1)
  })
})

describe("classifier short-circuits", () => {
  it("shouldUseRAG=false skips the entire retrieval block", async () => {
    mockedClassify.mockReturnValue({
      intent: "chitchat",
      confidence: 0.95,
      shouldUseRAG: false,
      suggestedTopK: 0,
      suggestedMode: "hybrid"
    } as never)

    const result = await buildRagContext(defaults({ rawInput: "hey there" }))

    // Scope is resolved before retrieval classification.
    expect(mockedRetrieve).not.toHaveBeenCalled()
    expect(result.contentWithRAG).toBe("hey there")
    expect(result.ragSources).toBeNull()
  })
})

describe("selected page and attached files", () => {
  const files = [
    {
      text: "The archive password is agate.",
      metadata: { fileName: "archive.txt", fileId: "archive" }
    },
    {
      text: "The ledger code is cobalt.",
      metadata: { fileName: "ledger.txt", fileId: "ledger" }
    }
  ]
  const pageFact = "The museum closed at dusk."

  it.each([false, true])(
    "packs explicit inputs with retrieval off (grounded: %s)",
    async (groundedOnlyMode) => {
      mockedStorageGet.mockResolvedValue(false as never)
      const result = await buildRagContext(
        defaults({
          rawInput: "Compare these notes",
          files: [
            {
              ...files[0],
              text: files[0].text + " more archive text".repeat(80)
            },
            files[1]
          ],
          hasTabContext: true,
          contextText: pageFact + " more page text".repeat(80),
          groundedOnlyMode,
          maxRagContextChars: 380
        })
      )

      expect(mockedRetrieve).not.toHaveBeenCalled()
      expect(result.contentWithRAG).toContain(pageFact)
      expect(result.contentWithRAG).toMatch(/\n\n---\n\nCompare these notes$/)
      expect(result.promptContextStats.tabContextTruncated).toBe(true)
      expect(
        result.promptContextStats.tabContextLength +
          result.promptContextStats.ragContextLength
      ).toBeLessThanOrEqual(380)
      if (groundedOnlyMode) {
        expect(result.contentWithRAG).toContain(
          "only from the supplied selected-page context"
        )
        expect(result.contentWithRAG).not.toContain("agate")
        expect(result.ragSources).toBeNull()
      } else {
        expect(result.contentWithRAG).toContain("agate")
        expect(result.contentWithRAG).toContain("cobalt")
        expect(result.ragSources?.sources).toMatchObject([
          { fileId: "archive", partial: true },
          { fileId: "ledger", content: files[1].text }
        ])
        expect(result.promptContextStats.usedContextChunks).toMatchObject([
          { source: "tab" },
          { source: "file", fileId: "archive" },
          { source: "file", fileId: "ledger" }
        ])
      }
    }
  )

  it("uses retrieved excerpts for represented files and fallback text for the remaining attachment", async () => {
    ragsetOn()
    const retrieved = {
      id: 10,
      fileId: "archive",
      title: "archive.txt",
      content: "Retrieved archive fact",
      score: 0.9,
      type: "file"
    }
    mockedRetrieve.mockResolvedValue({
      documents: [{ id: 10 }],
      formattedContext: retrieved.content,
      sources: [retrieved]
    } as never)

    const result = await buildRagContext(
      defaults({
        rawInput: "Compare these notes",
        files,
        hasTabContext: true,
        contextText: pageFact
      })
    )

    expect(result.contentWithRAG).toContain(pageFact)
    expect(result.contentWithRAG).toContain(retrieved.content)
    expect(result.contentWithRAG).not.toContain(files[0].text)
    expect(result.contentWithRAG).toContain(files[1].text)
    expect(result.ragSources?.sources).toMatchObject([
      { fileId: "archive", id: 10 },
      { fileId: "ledger", content: files[1].text }
    ])
  })
})

describe("file/global retrieval", () => {
  it("appends retrieved context with the DEFAULT_RAG_PROMPT prefix for explicit files", async () => {
    ragsetOn()
    mockedRetrieve.mockResolvedValueOnce({
      documents: [{ id: 1, content: "About llamas", score: 0.9 }],
      formattedContext: "<doc>About llamas</doc>",
      sources: [
        {
          id: 1,
          title: "Wiki: llamas",
          fileId: "llama-file",
          content: "Llamas are South American camelids.",
          score: 0.9,
          source: "wiki",
          chunkIndex: 0
        }
      ]
    } as never)

    const result = await buildRagContext(
      defaults({
        rawInput: "Tell me about llamas",
        files: [
          {
            metadata: {
              fileId: "llama-file",
              fileName: "llamas.txt",
              fileType: "text/plain",
              fileSize: 12,
              processedAt: 0
            },
            text: "About llamas"
          } as never
        ]
      })
    )

    expect(result.contentWithRAG).toContain("Tell me about llamas")
    expect(result.contentWithRAG).toContain("Use context")
    expect(result.contentWithRAG).toContain("Llamas are South American")
    expect(result.ragSources?.sources).toHaveLength(1)
    expect(result.ragSources?.query).toBe("Tell me about llamas")
    expect(result.promptContextStats.ragContextLength).toBeGreaterThan(0)
    expect(result.promptContextStats.usedContextChunks).toHaveLength(1)
    expect(result.promptContextStats.usedContextChunks[0].excerpt).toContain(
      "Llamas are South American"
    )
  })

  it("clamps oversized retrieved context to maxRagContextChars and flags the doc-trunc note", async () => {
    ragsetOn()
    const huge = "A".repeat(10_000)
    mockedRetrieve.mockResolvedValueOnce({
      documents: [{ id: 1, content: huge, score: 0.9 }],
      formattedContext: huge,
      sources: [
        { id: 1, title: "Doc", fileId: "doc-file", content: huge, score: 0.9 }
      ]
    } as never)

    const result = await buildRagContext(
      defaults({
        rawInput: "Q",
        maxRagContextChars: 150,
        files: [
          {
            metadata: {
              fileId: "doc-file",
              fileName: "doc.txt",
              fileType: "text/plain",
              fileSize: 1,
              processedAt: 0
            },
            text: "Doc"
          } as never
        ]
      })
    )

    expect(result.ragSources?.sources[0]?.partial).toBe(true)
    expect(result.promptContextStats.ragContextLength).toBeLessThanOrEqual(150)
  })

  it("groundedOnlyMode skips the global/file RAG retrieval entirely", async () => {
    ragsetOn()
    await buildRagContext(defaults({ groundedOnlyMode: true }))
    expect(mockedRetrieve).not.toHaveBeenCalled()
  })
})

describe("page (tab) context", () => {
  it("retrieves and appends page-context when hasTabContext is true", async () => {
    ragsetOn()
    mockedRetrieveFromSources.mockResolvedValueOnce({
      documents: [{ id: "doc-1", content: "Page text", score: 0.8 }],
      formattedContext: "<page>Page text</page>",
      sources: [
        {
          id: "doc-1",
          title: "The Page",
          content: "Page text we kept",
          score: 0.8,
          source: "tab",
          chunkIndex: 0
        }
      ]
    } as never)

    const result = await buildRagContext(
      defaults({
        hasTabContext: true,
        tabDocuments: [{ id: "doc-1", title: "The Page", content: "Page text" }]
      })
    )

    expect(result.pageContextAdded).toBe(true)
    expect(result.contentWithRAG).toContain("Page text we kept")
    expect(result.ragSources?.sources).toHaveLength(1)
    expect(result.promptContextStats.tabContextLength).toBeGreaterThan(0)
    expect(mockedRetrieveFromSources.mock.calls[0]?.[2]).toMatchObject({
      maxTokens: 4000
    })
  })

  it("when hasTabContext is true but retriever returns empty, no page block is added; tab-fallback fires instead", async () => {
    ragsetOn()
    mockedRetrieveFromSources.mockResolvedValueOnce({
      documents: [],
      formattedContext: "",
      sources: []
    } as never)

    const result = await buildRagContext(
      defaults({
        hasTabContext: true,
        contextText: "Raw extracted page body that is long enough to matter",
        tabDocuments: [
          { id: "1", title: "x", content: "y" },
          { id: "2", title: "z", content: "w" }
        ]
      })
    )

    expect(result.pageContextAdded).toBe(true)
    // Tab-fallback path appended the raw context as a fallback chunk.
    expect(result.contentWithRAG).toContain("Raw extracted page body")
    expect(result.promptContextStats.tabContextLength).toBeGreaterThan(0)
    expect(result.promptContextStats.usedContextChunks[0].id).toBe(
      "tab-fallback"
    )
    // App-generated title, so it carries a key the UI translates.
    expect(result.promptContextStats.usedContextChunks[0].titleKey).toBe(
      "chat.sources.tab_context"
    )
  })

  it("labels page-context activity with a translatable key", async () => {
    ragsetOn()

    const result = await buildRagContext(
      defaults({
        hasTabContext: true,
        contextText: "Page body",
        tabDocuments: [{ id: "doc-1", title: "The Page", content: "Page text" }]
      })
    )

    const pageEvent = result.promptContextStats.activityEvents.find(
      (event) => event.id === "page-context"
    )
    expect(pageEvent?.labelKey).toBe("chat.reasoning.trace.page_context")
    expect(pageEvent?.label).toBe("Reading selected page context")
  })
})

describe("how many passages an answer may use", () => {
  const topKFor = async (chosen?: number) => {
    ragsetOn()
    mockedGetKnowledgeSetFileIds.mockResolvedValue(["f1"])
    mockedGetActiveKnowledgeSet.mockResolvedValue({ id: "ks-1" } as never)
    vi.spyOn(knowledgeConfig, "getChosenTopK").mockResolvedValue(chosen)
    mockedRetrieve.mockResolvedValueOnce({
      documents: [],
      formattedContext: "",
      sources: []
    } as never)
    await buildRagContext(defaults({ rawInput: "Q" }))
    return mockedRetrieve.mock.calls[0]?.[2]
  }

  it("follows the kind of question while the setting is untouched", async () => {
    expect(await topKFor()).toMatchObject({ topK: 5, passageTokens: 1600 })
  })

  it("uses the number the person chose, without a second limit", async () => {
    const options = await topKFor(15)
    expect(options).toMatchObject({ topK: 15 })
    expect(options).not.toHaveProperty("passageTokens")
  })
})

describe("knowledge set overrides", () => {
  it("uses the knowledge set's custom ragPrompt + retrieval overrides", async () => {
    ragsetOn()
    mockedGetKnowledgeSetFileIds.mockResolvedValue(["f1"])
    mockedGetActiveKnowledgeSet.mockResolvedValue({
      id: "ks-1",
      name: "Custom",
      ragPrompt: "Custom RAG instruction",
      questionPrompt: "Reformulate this",
      retrieval: { topK: 7, minSimilarity: 0.6, minRerankScore: 0.5 }
    } as never)
    mockedRetrieve.mockResolvedValueOnce({
      documents: [{ id: 1, content: "ctx", score: 0.9 }],
      formattedContext: "the-ctx",
      sources: [{ id: 1, title: "src", content: "ctx", score: 0.9 }]
    } as never)

    const result = await buildRagContext(
      defaults({
        rawInput: "Q"
      })
    )

    const retrieveCall = mockedRetrieve.mock.calls[0]
    expect(retrieveCall?.[2]).toMatchObject({
      topK: 7,
      minSimilarity: 0.6,
      minRerankScore: 0.5
    })
    expect(result.contentWithRAG).toContain("Custom RAG instruction")
  })

  it("reformulates the query when questionPrompt is set and history is non-trivial", async () => {
    ragsetOn()
    mockedGetKnowledgeSetFileIds.mockResolvedValue(["f1"])
    const activitySnapshots: unknown[] = []
    mockedGetActiveKnowledgeSet.mockResolvedValue({
      id: "ks-1",
      name: "Custom",
      questionPrompt: "Reformulate"
    } as never)
    mockedReformulate.mockResolvedValueOnce("REFORMULATED")

    const history: ChatMessage[] = [
      { role: "user", content: "Earlier user msg" },
      { role: "assistant", content: "Earlier reply", done: true }
    ]

    await buildRagContext(
      defaults({
        messages: history,
        onActivityEvent: (events) => activitySnapshots.push(events)
      })
    )

    expect(mockedReformulate).toHaveBeenCalledTimes(1)
    /** Both are searched: a small model's version can lose the word that mattered. */
    expect(mockedRetrieve).toHaveBeenCalled()
    expect(mockedRetrieve.mock.calls[0]?.[0]).toMatch(/^REFORMULATED\n./)
    expect(activitySnapshots).toEqual(
      expect.arrayContaining([
        expect.arrayContaining([
          expect.objectContaining({
            kind: "query_rewrite",
            label: "Rewriting query",
            status: "running"
          })
        ]),
        expect.arrayContaining([
          expect.objectContaining({
            kind: "query_rewrite",
            status: "done",
            outputPreview: "REFORMULATED"
          })
        ])
      ])
    )
  })

  it("does NOT reformulate when history is too short even with a questionPrompt", async () => {
    ragsetOn()
    mockedGetActiveKnowledgeSet.mockResolvedValue({
      id: "ks-1",
      name: "Custom",
      questionPrompt: "Reformulate"
    } as never)

    await buildRagContext(defaults({ messages: [] }))

    expect(mockedReformulate).not.toHaveBeenCalled()
  })

  it("DEFAULT_KNOWLEDGE_SET_ID with empty file ids skips global RAG scope", async () => {
    ragsetOn()
    mockedGetActiveKnowledgeSet.mockResolvedValue({
      id: "default",
      name: "Default"
    } as never)
    mockedGetKnowledgeSetFileIds.mockResolvedValueOnce([])

    await buildRagContext(defaults())

    expect(mockedRetrieve).not.toHaveBeenCalled()
  })

  it("custom active knowledge set scopes the search to that set's files", async () => {
    ragsetOn()
    mockedGetActiveKnowledgeSet.mockImplementation(
      async () =>
        ({
          id: "ks-1",
          name: "Project"
        }) as never
    )
    mockedGetKnowledgeSetFileIds.mockImplementation(
      async () => ["ks-file"] as never
    )

    await buildRagContext(defaults())

    expect(mockedRetrieve.mock.calls[0]?.[1]).toEqual(["ks-file"])
  })

  it("sends attached files whole only when each fits its share", async () => {
    ragsetOn()
    const file = (fileId: string) =>
      ({
        metadata: {
          fileId,
          fileName: `${fileId}.txt`,
          fileType: "text",
          fileSize: 1,
          processedAt: 0
        },
        text: "abc"
      }) as never
    await buildRagContext(
      defaults({ files: [file("f1"), file("f2")], maxRagContextChars: 4000 })
    )

    const fits = mockedRetrieve.mock.calls[0]?.[2]?.fits
    const source = (fileId: string, length: number) => ({
      id: fileId,
      fileId,
      title: fileId,
      content: "x".repeat(length),
      score: 0
    })
    expect(fits?.([source("f1", 1000), source("f2", 1000)])).toBe(true)
    expect(fits?.([source("f1", 100), source("f2", 2500)])).toBe(false)
    expect(fits?.([source("f1", 100), source("other", 3900)])).toBe(false)
  })

  it("explicit files in the request scope the search to those file ids", async () => {
    ragsetOn()
    await buildRagContext(
      defaults({
        files: [
          {
            metadata: {
              fileId: "f1",
              fileName: "a.txt",
              fileType: "text",
              fileSize: 1,
              processedAt: 0
            },
            text: "abc"
          } as never,
          {
            metadata: {
              fileId: "f2",
              fileName: "b.txt",
              fileType: "text",
              fileSize: 1,
              processedAt: 0
            },
            text: "xyz"
          } as never
        ]
      })
    )

    expect(mockedRetrieve.mock.calls[0]?.[1]).toEqual(["f1", "f2"])
  })
})

describe("fallbacks", () => {
  it("if RAG returned nothing and files are attached, embeds full file text as a final fallback", async () => {
    ragsetOn()
    const result = await buildRagContext(
      defaults({
        rawInput: "Question",
        files: [
          {
            metadata: {
              fileId: "f1",
              fileName: "doc.txt",
              fileType: "text",
              fileSize: 5,
              processedAt: 0
            },
            text: "FULL FILE TEXT THAT WAS NEVER CHUNKED"
          } as never
        ]
      })
    )

    expect(result.ragSources?.sources[0].title).toBe("doc.txt")
    expect(result.contentWithRAG).toContain("FULL FILE TEXT")
  })

  it("sends the text of a file that was never embedded, without a search", async () => {
    ragsetOn()
    neverEmbedded.add("private")
    try {
      const out = await buildRagContext(
        defaults({
          rawInput: "What does it say?",
          files: [
            {
              text: "PRIVATE FILE TEXT",
              metadata: { fileName: "a.txt", fileId: "private" }
            }
          ] as never
        })
      )
      expect(mockedRetrieve).not.toHaveBeenCalled()
      expect(out.contentWithRAG).toContain("PRIVATE FILE TEXT")
    } finally {
      neverEmbedded.clear()
    }
  })

  it("file fallback truncates content over 10000 chars and marks it", async () => {
    ragsetOn()
    const long = "X".repeat(11_000)
    const result = await buildRagContext(
      defaults({
        rawInput: "Q",
        files: [
          {
            metadata: {
              fileId: "f1",
              fileName: "huge.txt",
              fileType: "text",
              fileSize: long.length,
              processedAt: 0
            },
            text: long
          } as never
        ]
      })
    )

    expect(result.ragSources?.sources[0]?.partial).toBe(true)
    expect(result.promptContextStats.ragContextLength).toBeLessThanOrEqual(4000)
  })
})

describe("error path", () => {
  it("retriever throwing produces a destructive toast and falls back to attached file text", async () => {
    ragsetOn()
    mockedRetrieve.mockRejectedValueOnce(new Error("vector store down"))

    const result = await buildRagContext(
      defaults({
        rawInput: "Q",
        files: [
          {
            metadata: {
              fileId: "f1",
              fileName: "doc.txt",
              fileType: "text/plain",
              fileSize: 1,
              processedAt: 0
            },
            text: "Doc"
          } as never
        ]
      })
    )

    expect(toastSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        variant: "destructive",
        // Named by key: this runs in the background, which cannot localize it.
        titleKey: "chat.errors.context_retrieval_warning_title"
      })
    )
    expect(result.ragSources?.sources[0].title).toBe("doc.txt")
    expect(result.ragSources?.sources[0].fileId).toBe("f1")
  })
})

describe("prompt stats", () => {
  it("computes lengths against the augmented body, not just the input", async () => {
    ragsetOn()
    mockedRetrieve.mockResolvedValueOnce({
      documents: [{ id: 1, content: "ctx", score: 0.9 }],
      formattedContext: "RETRIEVED",
      sources: [{ id: 1, title: "src", content: "ctx", score: 0.9 }]
    } as never)

    const result = await buildRagContext(
      defaults({
        rawInput: "Q",
        files: [
          {
            metadata: {
              fileId: "f1",
              fileName: "doc.txt",
              fileType: "text/plain",
              fileSize: 1,
              processedAt: 0
            },
            text: "Doc"
          } as never
        ]
      })
    )

    expect(result.promptContextStats.promptInputLength).toBe(1)
    expect(result.promptContextStats.promptAugmentedLength).toBe(
      result.contentWithRAG.length
    )
    expect(result.promptContextStats.groundedOnlyMode).toBe(false)
    expect(result.promptContextStats.insufficientContext).toBe(false)
  })
})

describe("query reformulation provider call", () => {
  it("invokeModelOnce is wired with the streaming provider when reformulation runs", async () => {
    ragsetOn()
    mockedGetKnowledgeSetFileIds.mockResolvedValue(["f1"])
    seedModelPreferences("config", {
      "ollama::llama3": {
        num_ctx: 8192,
        num_thread: 8,
        num_gpu: 20,
        num_batch: 256,
        keep_alive: "15m"
      }
    })
    mockedStorageGet
      .mockResolvedValueOnce(true as never)
      .mockResolvedValueOnce(true as never)
    mockedGetActiveKnowledgeSet.mockResolvedValue({
      id: "ks-1",
      name: "K",
      questionPrompt: "QP"
    } as never)
    mockedReformulate.mockImplementationOnce(async (_q, _hist, invoke) => {
      // Call the invoke fn to assert it routes through ProviderFactory.
      return invoke("ping")
    })

    const fakeProvider = {
      id: "ollama",
      config: {
        id: "ollama",
        type: "ollama",
        enabled: true,
        baseUrl: "http://localhost:11434",
        name: "Ollama"
      },
      streamChat: vi.fn(async (_req, onChunk) => {
        onChunk({ delta: "pong" })
      })
    }
    mockedGetProvider.mockResolvedValueOnce(fakeProvider as never)

    await buildRagContext(
      defaults({
        messages: [
          { role: "user", content: "x" },
          { role: "assistant", content: "y", done: true }
        ]
      })
    )

    expect(mockedGetProvider).toHaveBeenCalledWith("llama3", "ollama")
    expect(fakeProvider.streamChat).toHaveBeenCalledWith(
      expect.objectContaining({
        model: "llama3",
        temperature: 0.2,
        num_predict: 64,
        stop: ["\n"],
        think: false,
        num_ctx: 8192,
        num_thread: 8,
        num_gpu: 20,
        num_batch: 256,
        keep_alive: "15m"
      }),
      expect.any(Function),
      expect.any(AbortSignal)
    )
    expect(mockedRetrieve.mock.calls[0]?.[0]).toMatch(/^pong\n./)
  })

  it("preserves legacy bare runtime config during query reformulation", async () => {
    ragsetOn()
    seedModelPreferences("config", {
      llama3: {
        num_ctx: 32768,
        num_thread: 4,
        num_gpu: 0,
        num_batch: 128,
        keep_alive: 0
      }
    })
    mockedStorageGet
      .mockResolvedValueOnce(true as never)
      .mockResolvedValueOnce(true as never)
    mockedGetActiveKnowledgeSet.mockResolvedValue({
      id: "ks-1",
      name: "K",
      questionPrompt: "QP"
    } as never)
    mockedReformulate.mockImplementationOnce(async (_q, _hist, invoke) =>
      invoke("ping")
    )

    const fakeProvider = {
      id: "ollama",
      config: {
        id: "ollama",
        type: "ollama",
        enabled: true,
        baseUrl: "http://localhost:11434",
        name: "Ollama"
      },
      streamChat: vi.fn(async (_req, onChunk) => {
        onChunk({ delta: "pong" })
      })
    }
    mockedGetProvider.mockResolvedValueOnce(fakeProvider as never)

    await buildRagContext(
      defaults({
        messages: [
          { role: "user", content: "x" },
          { role: "assistant", content: "y", done: true }
        ]
      })
    )

    expect(fakeProvider.streamChat).toHaveBeenCalledWith(
      expect.objectContaining({
        model: "llama3",
        num_ctx: 32768,
        num_thread: 4,
        num_gpu: 0,
        num_batch: 128,
        keep_alive: 0
      }),
      expect.any(Function),
      expect.any(AbortSignal)
    )
  })

  it("falls back to the original query when reformulation reaches its deadline", async () => {
    vi.useFakeTimers()
    try {
      ragsetOn()
      mockedStorageGet.mockResolvedValueOnce(true as never)
      mockedGetActiveKnowledgeSet.mockResolvedValue({
        id: "ks-1",
        name: "K",
        questionPrompt: "QP"
      } as never)
      mockedReformulate.mockImplementationOnce(async (_q, _hist, invoke) =>
        invoke("ping")
      )
      mockedGetProvider.mockResolvedValueOnce({
        id: "ollama",
        config: {
          id: "ollama",
          type: "ollama",
          enabled: true,
          baseUrl: "http://localhost:11434",
          name: "Ollama"
        },
        streamChat: vi.fn(
          async (_request, _onChunk, signal: AbortSignal) =>
            new Promise((_resolve, reject) => {
              signal.addEventListener("abort", () => reject(signal.reason), {
                once: true
              })
            })
        )
      } as never)

      const pending = buildRagContext(
        defaults({
          rawInput: "original query",
          messages: [
            { role: "user", content: "x" },
            { role: "assistant", content: "y", done: true }
          ],
          files: [
            { metadata: { fileId: "f1", fileName: "f.txt" }, text: "doc" }
          ] as never
        })
      )

      await vi.advanceTimersByTimeAsync(8000)
      await pending

      expect(mockedRetrieve.mock.calls[0]?.[0]).toBe("original query")
    } finally {
      vi.useRealTimers()
    }
  })

  it("gives up a stalled window lookup and rewrites with the capped window", async () => {
    vi.useFakeTimers()
    try {
      ragsetOn()
      mockedGetKnowledgeSetFileIds.mockResolvedValue(["f1"])
      mockedGetActiveKnowledgeSet.mockResolvedValue({
        id: "ks-1",
        name: "K",
        questionPrompt: "QP"
      } as never)
      mockedReformulate.mockImplementationOnce(async (_q, _hist, invoke) =>
        invoke("ping")
      )
      const lookupSignals: AbortSignal[] = []
      const streamChat = vi.fn()
      mockedGetProvider.mockResolvedValue({
        id: "ollama",
        capabilities: { modelDetails: true },
        config: {
          id: "ollama",
          type: "ollama",
          enabled: true,
          baseUrl: "http://localhost:11434",
          name: "Ollama"
        },
        getModelDetails: vi.fn(
          (_model: string, signal: AbortSignal) =>
            new Promise((_resolve, reject) => {
              lookupSignals.push(signal)
              signal.addEventListener("abort", () => reject(signal.reason), {
                once: true
              })
            })
        ),
        streamChat
      } as never)

      const pending = buildRagContext(
        defaults({
          rawInput: "original query",
          selectedModelRef: { providerId: "ollama", modelId: "stall-model" },
          messages: [
            { role: "user", content: "x" },
            { role: "assistant", content: "y", done: true }
          ]
        })
      )

      // The rewrite deadline, then the handoff budget's own lookup bound.
      await vi.advanceTimersByTimeAsync(8000)
      await vi.advanceTimersByTimeAsync(3000)
      await pending

      expect(mockedReformulate).toHaveBeenCalledOnce()
      expect(lookupSignals[0]?.aborted).toBe(true)
      expect(streamChat.mock.calls[0]?.[0]).toMatchObject({ num_ctx: 16_384 })
      expect(mockedRetrieve.mock.calls[0]?.[0]).toBe("original query")
    } finally {
      vi.useRealTimers()
    }
  })

  it("bounds the history sent to query reformulation", async () => {
    ragsetOn()
    mockedGetActiveKnowledgeSet.mockResolvedValue({
      id: "ks-1",
      name: "K",
      questionPrompt: "QP"
    } as never)
    mockedReformulate.mockResolvedValueOnce("bounded query")

    await buildRagContext(
      defaults({
        messages: [
          { role: "user", content: "a".repeat(4000) },
          { role: "assistant", content: "b".repeat(4000), done: true },
          { role: "user", content: "c".repeat(4000) },
          { role: "assistant", content: "d".repeat(4000), done: true },
          { role: "user", content: "e".repeat(4000) }
        ]
      })
    )

    const history = mockedReformulate.mock.calls[0]?.[1] ?? []
    expect(
      history.reduce((total, message) => total + message.content.length, 0)
    ).toBe(8000)
    expect(history.at(-1)?.content).toBe("e".repeat(4000))
  })
})

describe("conversation-memory recall (file-independent)", () => {
  it("recalls chat memory even with no files selected", async () => {
    ragsetOn()
    mockedRetrieveEnhanced.mockResolvedValue([
      {
        document: { id: 1, content: "Shishir is the maintainer", metadata: {} },
        score: 0.4,
        isMemory: true
      }
    ] as never)
    mockedFormatEnhanced.mockReturnValue({
      documents: [{ id: 1 }],
      formattedContext: "<memory>Shishir is the maintainer</memory>",
      sources: [
        {
          id: 1,
          title: "Previous Conversation",
          content: "Shishir is the maintainer",
          score: 0.4,
          type: "memory",
          isMemory: true
        }
      ]
    } as never)

    const result = await buildRagContext(
      defaults({
        rawInput: "based on our past conversation who is shishir chaurasiya?",
        files: undefined,
        memoryEnabled: true
      })
    )

    // Memory is searched with the chat scope, independent of any file scope.
    expect(mockedRetrieveEnhanced).toHaveBeenCalledWith(
      expect.stringContaining("shishir"),
      expect.objectContaining({ type: "chat" })
    )
    // File retrieval is skipped (no files) but memory is still injected.
    expect(mockedRetrieve).not.toHaveBeenCalled()
    expect(result.contentWithRAG).toContain("Shishir is the maintainer")
    expect(result.ragSources?.sources).toHaveLength(1)
    /** Old chats must not turn down a question they do not answer. */
    expect(result.contentWithRAG).toContain(
      "Otherwise ignore them and answer normally."
    )
    expect(result.contentWithRAG).not.toContain("say you don't know")
  })

  it("does not recall memory when memory is disabled", async () => {
    ragsetOn()
    await buildRagContext(defaults({ memoryEnabled: false, files: undefined }))
    expect(mockedRetrieveEnhanced).not.toHaveBeenCalled()
  })

  it("does not recall memory in grounded-only mode", async () => {
    ragsetOn()
    await buildRagContext(
      defaults({
        groundedOnlyMode: true,
        memoryEnabled: true,
        files: undefined
      })
    )
    expect(mockedRetrieveEnhanced).not.toHaveBeenCalled()
  })

  it("keeps file + memory context within one shared RAG budget", async () => {
    ragsetOn()
    mockedGetKnowledgeSetFileIds.mockResolvedValue(["f1"])
    // File retrieval fills the entire budget.
    mockedRetrieve.mockResolvedValue({
      documents: [{ id: 1 }],
      formattedContext: "F".repeat(500),
      sources: [
        { id: 1, title: "File", content: "F", score: 0.9, source: "file" }
      ]
    } as never)
    // Memory would add another full budget's worth if unclamped.
    mockedRetrieveEnhanced.mockResolvedValue([
      { document: { id: 2, content: "M", metadata: {} }, score: 0.8 }
    ] as never)
    mockedFormatEnhanced.mockReturnValue({
      documents: [{ id: 2 }],
      formattedContext: "M".repeat(500),
      sources: [
        { id: 2, title: "Memory", content: "M", score: 0.8, type: "memory" }
      ]
    } as never)

    const result = await buildRagContext(
      defaults({
        rawInput: "who is shishir?",
        files: [
          {
            text: "doc",
            metadata: { fileName: "a.txt", fileId: "f1" }
          } as never
        ],
        memoryEnabled: true,
        maxRagContextChars: 500
      })
    )

    // File retrieval consumed the whole 500-char budget, so memory adds nothing
    // more — combined stored-context length must not exceed the single budget.
    expect(result.promptContextStats.ragContextLength).toBeLessThanOrEqual(500)
    expect(result.contentWithRAG).not.toContain("M".repeat(10))
  })
})

describe("a file that is still being indexed", () => {
  const indexing = vi.mocked(listIncompleteIngestionRuns)
  const attached = () =>
    defaults({
      rawInput: "what is on page 40?",
      files: [
        {
          text: "THE FIRST PAGE",
          metadata: { fileName: "a.pdf", fileId: "f1" }
        } as never
      ]
    })
  beforeEach(() => {
    vi.useFakeTimers()
    ragsetOn()
    mockedRetrieve.mockResolvedValue({
      documents: [],
      formattedContext: "",
      sources: []
    } as never)
  })
  afterEach(() => {
    vi.useRealTimers()
    indexing.mockReset().mockResolvedValue([])
  })

  it("is searched once its indexing ends", async () => {
    indexing.mockResolvedValue([{ fileId: "f1" }] as never)
    const onActivityEvent = vi.fn()
    const built = buildRagContext({ ...attached(), onActivityEvent })
    await vi.advanceTimersByTimeAsync(5000)
    expect(mockedRetrieve).not.toHaveBeenCalled()
    expect(onActivityEvent.mock.lastCall?.[0]).toMatchObject([
      { labelKey: "chat.reasoning.trace.indexing_files", status: "running" }
    ])

    indexing.mockResolvedValue([{ fileId: "another" }] as never)
    await vi.advanceTimersByTimeAsync(250)
    await built
    expect(mockedRetrieve).toHaveBeenCalledOnce()
  })

  it("is searched as it stands when indexing never ends", async () => {
    indexing.mockResolvedValue([{ fileId: "f1" }] as never)
    const built = buildRagContext(attached())
    await vi.advanceTimersByTimeAsync(121_000)
    await built
    expect(mockedRetrieve).toHaveBeenCalledOnce()
  })

  it("stops waiting when the turn is stopped", async () => {
    indexing.mockResolvedValue([{ fileId: "f1" }] as never)
    const controller = new AbortController()
    const built = buildRagContext({ ...attached(), signal: controller.signal })
    const stopped = expect(built).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(1000)
    controller.abort()
    await stopped
    expect(mockedRetrieve).not.toHaveBeenCalled()
  })
})

describe("a follow-up about a file attached earlier", () => {
  const followUp = (rawInput: string) =>
    defaults({
      rawInput,
      retrievalToolsActive: true,
      retrievalPolicy: {
        memoryEnabled: false,
        ragEnabled: true,
        groundedOnlyMode: false,
        fileIds: ["f1"]
      }
    })
  beforeEach(() => {
    ragsetOn()
    mockedStorageGet.mockResolvedValue(true as never)
    mockedRetrieve.mockResolvedValue({
      documents: [{ id: "c9" }],
      formattedContext: "THE ANSWER",
      sources: [
        {
          id: "c9",
          fileId: "f1",
          title: "a.pdf",
          content: "THE ANSWER",
          score: 0.9
        }
      ]
    } as never)
  })

  it("gets its passages without forbidding other answers", async () => {
    const { contentWithRAG } = await buildRagContext(
      followUp("and on page 41?")
    )
    expect(mockedRetrieve.mock.lastCall?.[1]).toEqual(["f1"])
    expect(contentWithRAG).toContain("THE ANSWER")
    expect(contentWithRAG).toContain("Otherwise ignore them.")
    expect(contentWithRAG).not.toContain("Use context.")
  })

  it("never sends the whole file to summarize an answer", async () => {
    mockedClassify.mockReturnValue({
      intent: "summarization",
      shouldUseRAG: true,
      suggestedTopK: 8,
      suggestedMaxTokens: 2600,
      suggestedMode: "full"
    } as never)
    await buildRagContext(followUp("summarize that in one line"))
    expect(mockedRetrieve.mock.lastCall?.[2]).toMatchObject({
      mode: "similarity"
    })
  })
})

describe("a follow-up about a page used earlier", () => {
  const PAGE = {
    id: "7",
    title: "Krill",
    content: "THE WHOLE PAGE",
    page: { address: "hash-a", view: "hash-v" }
  }
  const OTHER = { id: "8", title: "Cod", content: "ANOTHER WHOLE PAGE" }
  const policy = {
    sessionId: "chat-1",
    memoryEnabled: false,
    ragEnabled: true,
    groundedOnlyMode: false,
    fileIds: [] as string[]
  }
  const followUp = (overrides: Partial<BuildRagContextOptions> = {}) =>
    defaults({
      rawInput: "how large is the population?",
      memoryEnabled: false,
      retrievalPolicy: policy,
      ...overrides
    })
  const passage = (fileId: string, content: string) => ({
    documents: [{ id: `c${fileId}` }],
    formattedContext: content,
    sources: [{ id: `c${fileId}`, fileId, title: "Krill", content, score: 0.9 }]
  })
  const read = vi.fn()

  beforeEach(() => {
    ragsetOn()
    read.mockResolvedValue([PAGE, OTHER])
    vi.mocked(findChatPages).mockResolvedValue(read)
    vi.mocked(pagesStillAllowed).mockImplementation(async (pages) => pages)
    mockedRetrieveFromSources.mockResolvedValue(
      passage("7", "379 million tonnes") as never
    )
  })

  it.each([true, false])(
    "quotes the matching passages when the model has tools: %s",
    async (retrievalToolsActive) => {
      const result = await buildRagContext(followUp({ retrievalToolsActive }))
      expect(mockedRetrieveFromSources).toHaveBeenCalledExactlyOnceWith(
        "how large is the population?",
        [PAGE, OTHER],
        expect.objectContaining({
          matchesOnly: true,
          topK: 5,
          passageTokens: 1600
        })
      )
      expect(result.contentWithRAG).toContain("379 million tonnes")
      expect(result.contentWithRAG).not.toContain("WHOLE PAGE")
      expect(result.contentWithRAG).toContain("pages used earlier in this chat")
      expect(result.contentWithRAG).toContain("Otherwise ignore them.")
      expect(result.contentWithRAG).not.toContain("Use context.")
      expect(result.ragSources?.sources[0]).toMatchObject({
        fileId: "7",
        title: "Krill"
      })
      expect(result.promptContextStats.usedContextChunks[0].source).toBe("tab")
    }
  )

  it("records only the quoted page, for the next question and a regenerate", async () => {
    const { promptContextStats } = await buildRagContext(followUp())
    expect(promptContextStats.selection).toMatchObject({
      hasTabContext: false,
      tabs: [{ id: "7", page: PAGE.page }]
    })
    expect(promptContextStats.selection?.tabs).toHaveLength(1)
  })

  it("sends the question alone when nothing on the page matches", async () => {
    mockedRetrieveFromSources.mockResolvedValue({
      documents: [],
      formattedContext: "",
      sources: []
    } as never)
    const result = await buildRagContext(
      followUp({ rawInput: "translate your last answer" })
    )
    expect(result.contentWithRAG).toBe("translate your last answer")
    expect(result.promptContextStats.selection?.tabs).toEqual([])
  })

  it("leaves out a page unticked while it was searched", async () => {
    mockedRetrieveFromSources.mockResolvedValue({
      documents: [{ id: "c7" }, { id: "c8" }],
      formattedContext: "379 million tonnes and cod",
      sources: [
        ...passage("7", "379 million tonnes").sources,
        ...passage("8", "cod").sources
      ]
    } as never)
    vi.mocked(pagesStillAllowed).mockResolvedValue([OTHER])
    const result = await buildRagContext(followUp())
    expect(pagesStillAllowed).toHaveBeenCalledWith([PAGE, OTHER], "chat-1")
    expect(JSON.stringify(result)).not.toContain("379 million")
    expect(result.contentWithRAG).toContain("cod")

    vi.mocked(pagesStillAllowed).mockResolvedValue([])
    const none = await buildRagContext(followUp())
    expect(none.contentWithRAG).toBe("how large is the population?")
    expect(none.promptContextStats.selection?.tabs).toEqual([])
  })

  it("still reads them when only file search is off", async () => {
    const off = { ...policy, ragEnabled: false }
    const result = await buildRagContext(
      followUp({ retrievalPolicy: off, memoryEnabled: true })
    )
    expect(result.contentWithRAG).toContain("379 million tonnes")
    expect(mockedRetrieve).not.toHaveBeenCalled()
    expect(mockedRetrieveEnhanced).not.toHaveBeenCalled()

    vi.mocked(findChatPages).mockClear()
    const attached = await buildRagContext(
      followUp({
        retrievalPolicy: off,
        hasTabContext: true,
        contextText: "NEW PAGE",
        tabDocuments: [{ id: "9", title: "New", content: "NEW PAGE" }]
      })
    )
    expect(findChatPages).not.toHaveBeenCalled()
    expect(attached.contentWithRAG).toContain("NEW PAGE")
  })

  it("does not open a page for small talk", async () => {
    mockedClassify.mockReturnValue({ shouldUseRAG: false } as never)
    await buildRagContext(followUp({ rawInput: "thanks!" }))
    expect(findChatPages).not.toHaveBeenCalled()
  })

  it("shows no reading step when no used page is open", async () => {
    vi.mocked(findChatPages).mockResolvedValue(undefined)
    const result = await buildRagContext(followUp())
    expect(result.promptContextStats.activityEvents).toEqual([])
    expect(result.contentWithRAG).toBe("how large is the population?")
  })

  it("uses the page this message brings instead", async () => {
    await buildRagContext(
      followUp({
        hasTabContext: true,
        contextText: "NEW PAGE",
        tabDocuments: [{ id: "9", title: "New", content: "NEW PAGE" }]
      })
    )
    expect(findChatPages).not.toHaveBeenCalled()
    expect(mockedRetrieveFromSources.mock.lastCall?.[2]).toMatchObject({
      matchesOnly: false
    })
  })

  it("shares the prompt with the chat's files and names both", async () => {
    mockedRetrieve.mockResolvedValue(passage("f1", "FROM THE FILE") as never)
    mockedRetrieveFromSources.mockResolvedValue(
      passage("7", "x".repeat(9000)) as never
    )
    const result = await buildRagContext(
      followUp({
        retrievalPolicy: { ...policy, sessionId: undefined, fileIds: ["f1"] }
      })
    )
    expect(result.contentWithRAG).toContain(
      "files and pages used earlier in this chat"
    )
    expect(result.contentWithRAG).toContain("FROM THE FILE")
    expect(result.promptContextStats.tabContextLength).toBeLessThanOrEqual(2000)
  })

  it("stays strict when only the page may be used", async () => {
    const result = await buildRagContext(followUp({ groundedOnlyMode: true }))
    expect(result.promptContextStats.insufficientContext).toBe(false)
    expect(result.contentWithRAG).toContain("379 million tonnes")
    expect(result.contentWithRAG).not.toContain("Otherwise ignore them.")
  })

  it("looks for them again on a replay, and does without those gone", async () => {
    const replay = followUp({ replayOfUserMessageId: 4 })
    await buildRagContext(replay)
    expect(vi.mocked(findChatPages).mock.lastCall?.[0].messages).toEqual(
      replay.messages
    )
    expect(mockedRetrieveFromSources.mock.lastCall?.slice(1)).toMatchObject([
      [PAGE, OTHER],
      { matchesOnly: true }
    ])
    mockedRetrieveFromSources.mockClear()
    vi.mocked(findChatPages).mockResolvedValue(undefined)
    const result = await buildRagContext(replay)
    expect(mockedRetrieveFromSources).not.toHaveBeenCalled()
    expect(result.contentWithRAG).toBe("how large is the population?")
  })
})

describe("the page open beside a model that cannot ask for it", () => {
  const openPage = { id: "9", title: "Battery", content: "LASTS TEN HOURS" }
  const ask = (overrides: Partial<BuildRagContextOptions> = {}) =>
    buildRagContext(
      defaults({
        rawInput: "how long?",
        memoryEnabled: false,
        openPage,
        ...overrides
      })
    )

  beforeEach(() => {
    ragsetOn()
    vi.mocked(findChatPages).mockResolvedValue(undefined)
    vi.mocked(pagesStillAllowed).mockImplementation(async (pages) => pages)
    mockedRetrieveFromSources.mockResolvedValue({
      documents: [{ id: "c9" }],
      formattedContext: "LASTS TEN HOURS",
      sources: [
        {
          id: "c9",
          fileId: "9",
          title: "Battery",
          content: "LASTS TEN HOURS",
          score: 0.9
        }
      ]
    } as never)
  })

  it("is offered, and any other question may still be answered", async () => {
    const result = await ask()
    expect(result.contentWithRAG).toContain("LASTS TEN HOURS")
    expect(result.contentWithRAG).toContain(
      "Otherwise ignore them and answer normally."
    )
    expect(result.contentWithRAG).not.toContain("Use context.")
    expect(result.ragSources?.sources[0]).toMatchObject({ title: "Battery" })
    /** Its text must not reach a search model on the internet either. */
    expect(mockedRetrieveFromSources.mock.lastCall?.[2]).toMatchObject({
      ownNetworkOnly: true
    })
  })

  it("is not recorded as used, so no later message brings it along", async () => {
    const { promptContextStats } = await ask()
    expect(promptContextStats.selection?.tabs).toEqual([])
    expect(promptContextStats.selection?.hasTabContext).toBe(false)
  })

  it("comes along when the question looks like small talk, and nothing else does", async () => {
    mockedClassify.mockReturnValue({ shouldUseRAG: false } as never)
    const result = await ask({ memoryEnabled: true })
    expect(result.contentWithRAG).toContain("LASTS TEN HOURS")
    expect(mockedRetrieveEnhanced).not.toHaveBeenCalled()
  })

  it("is left out once the user keeps it out", async () => {
    vi.mocked(pagesStillAllowed).mockResolvedValue([])
    expect((await ask()).contentWithRAG).toBe("how long?")
  })

  it("stays strict when only the page may be used", async () => {
    const result = await ask({ groundedOnlyMode: true })
    expect(result.contentWithRAG).toContain("LASTS TEN HOURS")
    expect(result.contentWithRAG).not.toContain("Otherwise ignore them")
  })
})

describe("retrieval-tool gating", () => {
  it("leaves saved files and memory to the model when it has retrieval tools", async () => {
    ragsetOn()
    mockedGetKnowledgeSetFileIds.mockResolvedValue(["f1"])
    mockedGetActiveKnowledgeSet.mockResolvedValue({
      id: "ks-1",
      name: "K"
    } as never)

    await buildRagContext(
      defaults({
        rawInput: "who is shishir?",
        memoryEnabled: true,
        retrievalToolsActive: true
      })
    )

    expect(mockedRetrieve).not.toHaveBeenCalled()
    expect(mockedRetrieveEnhanced).not.toHaveBeenCalled()
  })

  it("searches an attached file even when the model has retrieval tools", async () => {
    ragsetOn()
    mockedRetrieve.mockResolvedValue({
      documents: [{ id: "c9" }],
      formattedContext: "THE ANSWER",
      sources: [
        {
          id: "c9",
          fileId: "f1",
          title: "a.pdf",
          content: "THE ANSWER",
          score: 0.9
        }
      ]
    } as never)

    const result = await buildRagContext(
      defaults({
        rawInput: "what is on page 40?",
        files: [
          {
            text: "THE FIRST PAGE",
            metadata: { fileName: "a.pdf", fileId: "f1" }
          } as never
        ],
        memoryEnabled: true,
        retrievalToolsActive: true
      })
    )

    expect(result.contentWithRAG).toContain("THE ANSWER")
    expect(result.contentWithRAG).not.toContain("THE FIRST PAGE")
    expect(mockedRetrieveEnhanced).not.toHaveBeenCalled()
  })

  it("still injects explicitly-selected page context when tools are active", async () => {
    ragsetOn()
    mockedRetrieveFromSources.mockResolvedValue({
      documents: [{ id: "t1" }],
      formattedContext: "PAGE CONTENT",
      sources: [{ id: "t1", title: "Tab", content: "PAGE CONTENT", score: 0.9 }]
    } as never)

    const result = await buildRagContext(
      defaults({
        rawInput: "summarize this page",
        hasTabContext: true,
        tabDocuments: [{ id: "t1", title: "Tab", content: "PAGE CONTENT" }],
        retrievalToolsActive: true
      })
    )

    expect(mockedRetrieveFromSources).toHaveBeenCalled()
    expect(result.contentWithRAG).toContain("PAGE CONTENT")
  })
})

/*
 * Cancellation used to stop only between stages: the turn runtime checked its
 * signal before and after `build()`, so a stop during a slow retrieval or a
 * hosted embedding request left that work running and billing until it
 * finished, and the build then reported success for a turn nobody was waiting
 * for.
 */
describe("cancellation", () => {
  it("propagates caller cancellation during query reformulation", async () => {
    ragsetOn()
    const controller = new AbortController()
    const streamStarted = vi.fn()
    mockedStorageGet
      .mockResolvedValueOnce(true as never)
      .mockResolvedValueOnce(true as never)
    mockedGetActiveKnowledgeSet.mockResolvedValue({
      id: "ks-1",
      name: "K",
      questionPrompt: "QP"
    } as never)
    mockedReformulate.mockImplementationOnce(async (_q, _history, invoke) =>
      invoke("ping")
    )
    mockedGetProvider.mockResolvedValueOnce({
      id: "ollama",
      config: {
        id: "ollama",
        type: "ollama",
        enabled: true,
        baseUrl: "http://localhost:11434",
        name: "Ollama"
      },
      streamChat: vi.fn(
        async (_request, _onChunk, signal: AbortSignal) =>
          new Promise((_resolve, reject) => {
            streamStarted()
            signal.addEventListener("abort", () => reject(signal.reason), {
              once: true
            })
          })
      )
    } as never)

    const pending = buildRagContext(
      defaults({
        messages: [
          { role: "user", content: "x" },
          { role: "assistant", content: "y", done: true }
        ],
        signal: controller.signal
      })
    )
    await vi.waitFor(() => expect(streamStarted).toHaveBeenCalledOnce())
    controller.abort()

    await expect(pending).rejects.toMatchObject({ name: "AbortError" })
  })

  it("hands the caller's signal to retrieval", async () => {
    ragsetOn()
    const controller = new AbortController()

    await buildRagContext(
      defaults({
        rawInput: "what does the file say",
        files: [
          { metadata: { fileId: "f1", fileName: "f.txt" }, text: "contents" }
        ] as never,
        signal: controller.signal
      })
    )

    expect(mockedRetrieve).toHaveBeenCalledWith(
      expect.any(String),
      expect.anything(),
      expect.objectContaining({ signal: controller.signal })
    )
  })

  it("hands the signal to page-context retrieval", async () => {
    ragsetOn()
    const controller = new AbortController()

    await buildRagContext(
      defaults({
        hasTabContext: true,
        tabDocuments: [{ id: "t1", title: "Tab", content: "PAGE" }],
        signal: controller.signal
      })
    )

    expect(mockedRetrieveFromSources).toHaveBeenCalledWith(
      expect.any(String),
      expect.anything(),
      expect.objectContaining({ signal: controller.signal })
    )
  })

  it("refuses to start once the signal is already aborted", async () => {
    ragsetOn()
    const controller = new AbortController()
    controller.abort()

    await expect(
      buildRagContext(defaults({ signal: controller.signal }))
    ).rejects.toBeDefined()
    expect(mockedClassify).not.toHaveBeenCalled()
  })

  /*
   * The retrieval catch turns failures into a warning toast and continues with
   * no context. A cancellation must not take that path: it would report a
   * stopped build as a completed one and warn the user about a retrieval they
   * themselves interrupted.
   */
  it("propagates a mid-retrieval abort instead of degrading to empty context", async () => {
    ragsetOn()
    const controller = new AbortController()
    mockedRetrieveFromSources.mockImplementation(() => {
      controller.abort()
      return Promise.reject(controller.signal.reason)
    })

    await expect(
      buildRagContext(
        defaults({
          hasTabContext: true,
          tabDocuments: [{ id: "t1", title: "Tab", content: "PAGE" }],
          signal: controller.signal
        })
      )
    ).rejects.toBeDefined()
    expect(toastSpy).not.toHaveBeenCalled()
  })
})

describe("a page the message asks to have summed up", () => {
  const document = {
    id: "7",
    title: "Talk",
    content: "A long page. ".repeat(2000)
  }

  it("plans its parts without a search or a character limit", async () => {
    const block = { label: "0:30", text: "First words", seconds: 30 }
    const pageSummary = {
      style: "outline" as const,
      request: "Summarize",
      sections: [
        { page: { id: "7", title: "Talk" }, timed: true, blocks: [block] }
      ]
    }
    const result = await buildRagContext(
      defaults({
        rawInput: "Summarize",
        hasTabContext: true,
        contextText: document.content,
        tabDocuments: [document],
        pageSummary
      })
    )
    expect(mockedRetrieveFromSources).not.toHaveBeenCalled()
    expect(result.pageSummary).toBe(pageSummary)
    expect(result.contentWithRAG).toBe("Summarize")
    expect(result.promptContextStats).toMatchObject({
      tabContextLength: document.content.length,
      tabContextTruncated: false,
      insufficientContext: false,
      usedContextChunks: [
        { fileId: "7", title: "Talk", excerpt: "0:30 First words" }
      ]
    })
    expect(result.promptContextStats.selection?.tabs).toHaveLength(1)
  })

  it("asks for all of a page that is sent whole", async () => {
    ragsetOn()
    await buildRagContext(
      defaults({
        rawInput: "Summarize",
        hasTabContext: true,
        contextText: document.content,
        tabDocuments: [document],
        pageSummary: "whole"
      })
    )
    const [, , options] = mockedRetrieveFromSources.mock.calls[0]
    expect(options?.passageTokens).toBe(Infinity)
    expect(options?.maxTokens).toBeGreaterThan(document.content.length)
  })

  it("sends it whole with file search off too", async () => {
    mockedStorageGet.mockResolvedValue(false as never)
    const result = await buildRagContext(
      defaults({
        rawInput: "Summarize",
        hasTabContext: true,
        contextText: document.content,
        tabDocuments: [document],
        pageSummary: "whole"
      })
    )
    expect(result.contentWithRAG).toContain(document.content.trim())
    expect(result.promptContextStats.tabContextTruncated).toBe(false)
  })
})

it("searches a transcript in half-minute lines and says what they are", async () => {
  ragsetOn()
  const captions = Array.from({ length: 12 }, (_, i) => `0:${10 + i} w${i}`)
  mockedRetrieveFromSources.mockResolvedValue({
    documents: [],
    formattedContext: "",
    sources: [{ id: 1, title: "Talk", content: "0:10 w0 w1", score: 1 }]
  } as never)
  const result = await buildRagContext(
    defaults({
      rawInput: "What is w1?",
      hasTabContext: true,
      contextText: captions.join("\n"),
      tabDocuments: [{ id: "7", title: "Talk", content: captions.join("\n") }]
    })
  )
  expect(mockedRetrieveFromSources.mock.calls[0][1][0].content).toBe(
    `0:10 ${captions.map((_, i) => `w${i}`).join(" ")}`
  )
  expect(result.contentWithRAG).toContain("give that time in brackets")
})
