import {
  cosineSimilarity,
  type EmbeddingError,
  type EmbeddingResult,
  generateEmbedding,
  generateEmbeddingsBatch
} from "@/application/embeddings/embedding-service"
import { knowledgeConfig } from "@/lib/config/knowledge-config"
import { type ChunkDocument, chunkDocuments } from "@/lib/embeddings/chunker"
import { getEmbeddingConfig } from "@/lib/embeddings/config"
import {
  getAllDocuments,
  type VectorDocument
} from "@/lib/embeddings/vector-store"
import { logger } from "@/lib/logger"
import {
  type EnhancedSearchResult,
  formatEnhancedResults,
  retrieveContextEnhanced
} from "./rag-pipeline"

/**
 * High-level result of a context retrieval operation.
 * Includes both the raw documents and a pre-formatted string ready for LLM injection.
 */
export interface RetrievedContext {
  documents: VectorDocument[]
  formattedContext: string
  sources: Array<{
    id: string | number
    title: string
    content: string
    score: number
    source?: string
    chunkIndex?: number
    page?: number
    fileId?: string
    type?: string
  }>
}

export interface RagSourceInput {
  id: string
  title: string
  content: string
}

const wordSegmenter =
  typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter(undefined, { granularity: "word" })
    : undefined
const CJK_CHARACTER = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u

const normalizeKeywords = (text: string) => text.normalize("NFKC").toLowerCase()

const tokenizeQuery = (query: string): string[] => {
  const normalized = query.normalize("NFKC")
  const words = wordSegmenter
    ? Array.from(wordSegmenter.segment(normalized))
        .filter((word) => word.isWordLike)
        .flatMap((word) => word.segment.split(/['’]/u))
    : (normalized.match(/[\p{L}\p{M}\p{N}]+/gu) ?? []).flatMap((word) =>
        CJK_CHARACTER.test(word) ? Array.from(word) : [word]
      )

  return [
    ...new Set(
      words
        .filter(
          (word) =>
            word.length > 2 ||
            CJK_CHARACTER.test(word) ||
            /^[\p{Lu}\p{N}]{2}$/u.test(word) ||
            (word.length === 2 && /\P{ASCII}/u.test(word))
        )
        .map(normalizeKeywords)
    )
  ]
}

const scoreKeywordMatch = (text: string, terms: string[]): number => {
  if (terms.length === 0) return 0
  const lower = normalizeKeywords(text)
  let uniqueMatches = 0
  let totalMatches = 0

  for (const term of terms) {
    if (!term) continue
    let idx = lower.indexOf(term)
    if (idx === -1) continue
    uniqueMatches += 1
    while (idx !== -1) {
      totalMatches += 1
      idx = lower.indexOf(term, idx + term.length)
    }
  }

  return uniqueMatches * 2 + totalMatches
}

/**
 * Extract sentences relevant to the query; keep ±1 neighbor for context flow.
 * Skips compression when content is too short, no terms match, or the content
 * contains structured markup (code fences, tables, lists) that sentence-splitting would corrupt.
 */
const STRUCTURED_CONTENT_RE = /```|~~~|^\s*\|.+\|/m
const LIST_ITEM_RE = /^\s*[-*+]\s|^\s*\d+\.\s/m

const compressToRelevant = (content: string, queryTerms: string[]): string => {
  if (queryTerms.length === 0) return content
  if (STRUCTURED_CONTENT_RE.test(content) || LIST_ITEM_RE.test(content))
    return content
  const sentences = content.split(/(?<=[.!?])\s+/)
  if (sentences.length <= 3) return content
  const relevant = sentences
    .map((s, i) => ({ i, score: scoreKeywordMatch(s, queryTerms) }))
    .filter(({ score }) => score > 0)
  if (relevant.length === 0) return content
  const keep = new Set<number>()
  for (const { i } of relevant) {
    if (i > 0) keep.add(i - 1)
    keep.add(i)
    if (i < sentences.length - 1) keep.add(i + 1)
  }
  return Array.from(keep)
    .sort((a, b) => a - b)
    .map((i) => sentences[i])
    .join("\n\n")
}

/**
 * Retrieves relevant context for a query from a knowledge base
 * Supports three modes:
 * - similarity: Hybrid search (keyword + semantic)
 * - similarity-rerank: Enhanced pipeline with re-ranking (RECOMMENDED)
 * - full: All documents
 */
export async function retrieveContext(
  query: string,
  fileId?: string | string[],
  options: {
    mode?: "similarity" | "similarity-rerank" | "full"
    topK?: number
    maxTokens?: number
    useReranking?: boolean
    minSimilarity?: number
    minRerankScore?: number
    includeMemory?: boolean
    memoryTopK?: number
    signal?: AbortSignal
  } = {}
): Promise<RetrievedContext> {
  const {
    mode = "similarity",
    topK,
    maxTokens,
    minSimilarity,
    minRerankScore,
    includeMemory,
    memoryTopK,
    signal
  } = options

  let results: EnhancedSearchResult[] = []

  // ===== MODE: Full Context =====
  if (mode === "full") {
    // Retrieve all documents for this knowledge base
    const fileIds: (string | undefined)[] = Array.isArray(fileId)
      ? fileId
      : [fileId]

    for (const id of fileIds) {
      const result = await getAllDocuments({
        fileId: id,
        type: "file",
        maxTokens: maxTokens || (await knowledgeConfig.getMaxContextSize())
      })

      // Convert to EnhancedSearchResult format
      results.push(
        ...result.documents.map((doc) => ({
          document: doc,
          score: 1.0
        }))
      )

      // Simple token check (approximate, since formatEnhancedResults will also check)
      if (maxTokens && results.length * 100 > maxTokens) {
        // Rough safety break
        // Let formatEnhancedResults handle precise truncation
      }
    }
  }
  // ===== MODE: Enhanced Pipeline (Standard & Rerank) =====
  else {
    logger.info(`Using enhanced RAG pipeline`, "retrieveContext")

    results = await retrieveContextEnhanced(query, {
      topK: topK || (await knowledgeConfig.getRetrievalTopK()),
      fileId,
      diversityEnabled: true,
      minSimilarity:
        minSimilarity ?? (await knowledgeConfig.getMinSimilarity()),
      minRerankScore,
      includeMemory,
      memoryTopK,
      ...(signal ? { signal } : {})
    })
  }

  // Fallback: if no results found and a specific file scope was provided, return full context
  if (results.length === 0 && fileId) {
    const fallbackIds = Array.isArray(fileId) ? fileId : [fileId]
    const maxContext = maxTokens || (await knowledgeConfig.getMaxContextSize())

    logger.info(
      "No RAG results found, falling back to full context",
      "retrieveContext",
      {
        fileIds: fallbackIds
      }
    )

    for (const id of fallbackIds) {
      const result = await getAllDocuments({
        fileId: id,
        type: "file",
        maxTokens: maxContext
      })

      results.push(
        ...result.documents.map((doc) => ({
          document: doc,
          score: 1.0
        }))
      )
    }
  }

  return formatEnhancedResults(
    results,
    maxTokens || (await knowledgeConfig.getMaxContextSize())
  )
}

const createSourceDocuments = (
  sources: RagSourceInput[],
  timestamp: number
): ChunkDocument[] =>
  sources.map((source) => ({
    pageContent: source.content,
    metadata: {
      fileId: source.id,
      source: source.title,
      title: source.title,
      type: "webpage",
      timestamp
    }
  }))

const buildSourceVectorDocument = (
  chunk: ChunkDocument,
  embedding: number[],
  timestamp: number
): VectorDocument => {
  const metadata = chunk.metadata || {}
  const source = typeof metadata.source === "string" ? metadata.source : "Page"
  return {
    content: chunk.pageContent,
    embedding,
    metadata: {
      source,
      title: typeof metadata.title === "string" ? metadata.title : source,
      type: "webpage",
      timestamp:
        typeof metadata.timestamp === "number" ? metadata.timestamp : timestamp,
      fileId: typeof metadata.fileId === "string" ? metadata.fileId : undefined,
      chunkIndex:
        typeof metadata.chunkIndex === "number"
          ? metadata.chunkIndex
          : undefined,
      totalChunks:
        typeof metadata.totalChunks === "number"
          ? metadata.totalChunks
          : undefined
    }
  }
}

const collectEmbeddingCandidates = ({
  chunks,
  embeddings,
  queryEmbedding,
  minSimilarity,
  timestamp
}: {
  chunks: ChunkDocument[]
  embeddings: Array<EmbeddingResult | EmbeddingError>
  queryEmbedding: number[]
  minSimilarity: number
  timestamp: number
}): {
  results: EnhancedSearchResult[]
  allCandidates: EnhancedSearchResult[]
  failedIndexes: number[]
} => {
  const results: EnhancedSearchResult[] = []
  const allCandidates: EnhancedSearchResult[] = []
  const failedIndexes: number[] = []

  for (let index = 0; index < embeddings.length; index += 1) {
    const e = embeddings[index]
    if ("error" in e) {
      failedIndexes.push(index)
      continue
    }

    const similarity = cosineSimilarity(queryEmbedding, e.embedding)
    const candidate: EnhancedSearchResult = {
      document: buildSourceVectorDocument(
        chunks[index],
        e.embedding,
        timestamp
      ),
      score: similarity
    }
    allCandidates.push(candidate)
    if (similarity >= minSimilarity) results.push(candidate)
  }

  return { results, allCandidates, failedIndexes }
}

const appendFallbackCandidates = (
  results: EnhancedSearchResult[],
  allCandidates: EnhancedSearchResult[],
  minSimilarity: number
): void => {
  if (results.length > 0 || allCandidates.length === 0) return
  logger.info(
    "No in-memory sources exceeded similarity threshold, using top candidates",
    "retrieveContextFromSources",
    { minSimilarity }
  )
  results.push(...allCandidates)
}

/** Give each selected page a turn before taking a second hit from a long
 * document. Preserve rank within each pass and respect the retrieval cap. */
function rankPages<T extends { score: number }>(
  rows: T[],
  limit: number,
  source: (row: T) => unknown
) {
  const seen = new Set<unknown>()
  const first: T[] = [],
    rest: T[] = []
  for (const row of rows.sort((a, b) => b.score - a.score)) {
    const id = source(row)
    if (seen.has(id)) rest.push(row)
    else {
      first.push(row)
      seen.add(id)
    }
    if (first.length >= limit) break
  }
  return [...first, ...rest].slice(0, limit)
}

const compressResults = (
  results: EnhancedSearchResult[],
  query: string
): EnhancedSearchResult[] => {
  const queryTerms = tokenizeQuery(query)
  return results.map((result) => ({
    ...result,
    document: {
      ...result.document,
      content: compressToRelevant(result.document.content, queryTerms)
    }
  }))
}

/**
 * Retrieves context from in-memory sources (like the current browser webpage/tab content).
 * These sources are chunked and vectorized on-the-fly without being persisted to the main DB.
 * If embedding generation is unavailable or fails, it falls back to keyword-based retrieval.
 */
export async function retrieveContextFromSources(
  query: string,
  sources: RagSourceInput[],
  options: {
    topK?: number
    maxTokens?: number
    minSimilarity?: number
    signal?: AbortSignal
  } = {}
): Promise<RetrievedContext> {
  if (sources.length === 0) {
    return { documents: [], formattedContext: "", sources: [] }
  }

  const timestamp = Date.now()
  const embeddingConfig = await getEmbeddingConfig()
  const chunks = await chunkDocuments(
    createSourceDocuments(sources, timestamp),
    {
      chunkSize: embeddingConfig.chunkSize,
      chunkOverlap: embeddingConfig.chunkOverlap,
      strategy: embeddingConfig.chunkingStrategy
    }
  )
  const texts = chunks.map((chunk) => chunk.pageContent)

  const queryEmbedding = await generateEmbedding(
    query,
    undefined,
    undefined,
    options.signal ? { signal: options.signal } : {}
  )
  if ("error" in queryEmbedding) {
    logger.warn(
      "Failed to generate query embedding for in-memory sources, using keyword fallback",
      "retrieveContextFromSources",
      { error: queryEmbedding.error }
    )
    return buildKeywordFallbackContext(query, chunks, options, timestamp)
  }

  const embeddings = await generateEmbeddingsBatch(
    texts,
    undefined,
    undefined,
    options.signal
  )
  const minSimilarity =
    options.minSimilarity ?? (await knowledgeConfig.getMinSimilarity())
  const { results, allCandidates, failedIndexes } = collectEmbeddingCandidates({
    chunks,
    embeddings,
    queryEmbedding: queryEmbedding.embedding,
    minSimilarity,
    timestamp
  })
  appendFallbackCandidates(results, allCandidates, minSimilarity)
  if (failedIndexes.length > 0 && results.length > 0) {
    const terms = tokenizeQuery(query)
    const fallbackScore = Math.min(
      minSimilarity,
      Math.max(...allCandidates.map(({ score }) => score), 0)
    )
    for (const index of failedIndexes) {
      if (scoreKeywordMatch(chunks[index].pageContent, terms) === 0) continue
      results.push({
        document: buildSourceVectorDocument(chunks[index], [], timestamp),
        score: fallbackScore
      })
    }
  }

  if (results.length === 0) {
    logger.warn(
      "No valid embeddings for in-memory sources, using keyword fallback",
      "retrieveContextFromSources"
    )
    return buildKeywordFallbackContext(query, chunks, options, timestamp)
  }

  const topK = options.topK || (await knowledgeConfig.getRetrievalTopK())
  if (sources.length > 1 && options.minSimilarity === undefined) {
    const covered = new Set(results.map((hit) => hit.document.metadata.fileId))
    results.push(
      ...allCandidates.filter(
        (hit) => !covered.has(hit.document.metadata.fileId)
      )
    )
  }
  const trimmed = rankPages(
    results,
    topK,
    (hit) => hit.document.metadata.fileId
  )
  return formatEnhancedResults(
    compressResults(trimmed, query),
    options.maxTokens || (await knowledgeConfig.getMaxContextSize())
  )
}

const buildKeywordFallbackContext = async (
  query: string,
  chunks: ChunkDocument[],
  options: {
    topK?: number
    maxTokens?: number
    minSimilarity?: number
  },
  timestamp: number
): Promise<RetrievedContext> => {
  const terms = tokenizeQuery(query)
  const scored = chunks.map((chunk) => ({
    chunk,
    score: scoreKeywordMatch(chunk.pageContent, terms)
  }))

  const topK = options.topK || (await knowledgeConfig.getRetrievalTopK())
  const fallback = rankPages(
    scored,
    topK,
    (item) => item.chunk.metadata?.fileId
  )

  const maxScore = fallback.reduce(
    (max, item) => (item.score > max ? item.score : max),
    0
  )

  const results: EnhancedSearchResult[] = fallback.map((item) => {
    const metadata = item.chunk.metadata || {}
    const source =
      typeof metadata.source === "string" ? metadata.source : "Page"
    return {
      document: {
        content: item.chunk.pageContent,
        embedding: [],
        metadata: {
          source,
          title: typeof metadata.title === "string" ? metadata.title : source,
          type: "webpage",
          timestamp:
            typeof metadata.timestamp === "number"
              ? metadata.timestamp
              : timestamp,
          fileId:
            typeof metadata.fileId === "string" ? metadata.fileId : undefined,
          chunkIndex:
            typeof metadata.chunkIndex === "number"
              ? metadata.chunkIndex
              : undefined,
          totalChunks:
            typeof metadata.totalChunks === "number"
              ? metadata.totalChunks
              : undefined
        }
      } as VectorDocument,
      score: maxScore > 0 ? item.score / maxScore : 0.1
    }
  })

  return formatEnhancedResults(
    results,
    options.maxTokens || (await knowledgeConfig.getMaxContextSize())
  )
}

/**
 * Reformulates a follow-up question to be standalone
 * Uses LLM to understand conversation context and create standalone query
 */
export async function reformulateQuestion(
  question: string,
  chatHistory: Array<{ role: "user" | "assistant"; content: string }>,
  modelInvokeFn: (prompt: string) => Promise<string>,
  questionPromptOverride?: string
): Promise<string> {
  // Get question prompt template
  const questionPromptTemplate =
    questionPromptOverride || (await knowledgeConfig.getQuestionPrompt())

  // Format chat history
  const formattedHistory = chatHistory
    .map((msg) => {
      const role = msg.role === "user" ? "Human" : "Assistant"
      return `${role}: ${msg.content}`
    })
    .join("\n")

  // Build prompt for question reformulation
  const prompt = questionPromptTemplate
    .replace("{chat_history}", formattedHistory)
    .replace("{question}", question)

  // Get reformulated question from LLM
  const reformulated = await modelInvokeFn(prompt)

  if (!reformulated) {
    logger.info(
      "[RAG Retriever] Question reformulation returned no result; using the original query",
      "RAGRetriever"
    )
    return question
  }

  logger.info(
    `[RAG Retriever] Reformulated question: "${reformulated}"`,
    "RAGRetriever"
  )

  return reformulated.trim()
}
