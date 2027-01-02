import {
  cosineSimilarity,
  generateEmbedding
} from "@/application/embeddings/embedding-service"
import { knowledgeConfig } from "@/lib/config/knowledge-config"
import { getEmbeddingConfig } from "@/lib/embeddings/config"
import { feedbackService } from "@/lib/embeddings/feedback-service"
import { fusionWeights } from "@/lib/embeddings/rank-fusion"
import { searchHybrid } from "@/lib/embeddings/search"
import type { VectorDocument } from "@/lib/embeddings/types"
import { logger } from "@/lib/logger"
import { noteLanguageApart } from "./language-hint"
import { PASSAGE_LABEL_TOKENS } from "./passage-cost"
import { rerank } from "./rerank"

/**
 * Retrieval stages:
 * 1. Hybrid search over-retrieves candidates, ranked by keyword and meaning.
 * 2. The relevance filter drops candidates far from the question. It never
 *    reorders: ranking by embedding similarity alone threw away the keyword
 *    evidence and lost about one right answer in ten.
 * 3. The best are compared with the question word by word and reordered.
 * 4. MMR removes near-duplicates.
 */

export interface RetrievalOptions {
  topK?: number
  mode?: "similarity" | "full"
  diversityEnabled?: boolean
  diversityLambda?: number
  recencyBoost?: number
  fileId?: string | string[]
  sessionId?: string
  type?: VectorDocument["metadata"]["type"]
  includeMemory?: boolean
  memoryTopK?: number
  minSimilarity?: number
  minRerankScore?: number
  /** A chat whose own messages must not come back as memory. */
  excludeSessionId?: string
  /**
   * When no passage passes the relevance filter, return the best ones anyway,
   * marked `lowConfidence`. For files the user picked, a near miss beats nothing.
   */
  keepBest?: boolean
  /**
   * Cancellation for the whole retrieval.
   *
   * Retrieval is several awaits deep — a query embedding, one or two hybrid
   * searches, a re-scoring pass — and the embedding among them can be a slow
   * remote request that bills per call. Without a signal the turn that asked
   * for it can be stopped while all of that keeps running.
   */
  signal?: AbortSignal
}

export interface EnhancedSearchResult {
  document: VectorDocument
  score: number
  originalSimilarity?: number
  /** Closeness to the question, 0 to 1. Shown to people; `score` only ranks. */
  relevance?: number
  /** Returned although it did not pass the relevance filter. */
  lowConfidence?: boolean
  isMemory?: boolean
}

interface ResolvedRetrievalOptions {
  topK: number
  mode: "similarity" | "full"
  diversityEnabled: boolean
  diversityLambda: number
  fileId?: string | string[]
  sessionId?: string
  type?: VectorDocument["metadata"]["type"]
  includeMemory: boolean
  memoryTopK: number
  minSimilarity?: number
  minRerankScore?: number
  excludeSessionId?: string
  keepBest: boolean
  signal?: AbortSignal
}

const DEFAULT_TOP_K = 8

/**
 * Enough to drop a passage stored twice. At 0.7 it also dropped answers, since
 * passages on one subject resemble each other.
 */
const DIVERSITY_LAMBDA = 0.85

const resolveRetrievalOptions = async (
  options: RetrievalOptions
): Promise<ResolvedRetrievalOptions> => ({
  topK:
    options.topK ?? (await knowledgeConfig.getChosenTopK()) ?? DEFAULT_TOP_K,
  mode: options.mode ?? "similarity",
  diversityEnabled: options.diversityEnabled ?? true,
  diversityLambda: options.diversityLambda ?? DIVERSITY_LAMBDA,
  fileId: options.fileId,
  sessionId: options.sessionId,
  type: options.type,
  includeMemory: options.includeMemory ?? false,
  memoryTopK: options.memoryTopK ?? 3,
  minSimilarity: options.minSimilarity,
  minRerankScore: options.minRerankScore,
  excludeSessionId: options.excludeSessionId,
  keepBest: options.keepBest ?? false,
  signal: options.signal
})

type QueryEmbedding = { embedding: number[]; model: string; providerId: string }

const embeddingSearchOptions = (
  query: string,
  embedding: QueryEmbedding,
  scope: Pick<
    ResolvedRetrievalOptions,
    "fileId" | "sessionId" | "excludeSessionId" | "minSimilarity"
  > & { limit: number; type: VectorDocument["metadata"]["type"] }
) => ({
  ...scope,
  // Without a number here search falls back to its own, much higher floor.
  minSimilarity: scope.minSimilarity ?? 0,
  ...fusionWeights(query, embedding.model),
  embeddingModel: embedding.model,
  embeddingProviderId: embedding.providerId,
  embeddingDimension: embedding.embedding.length
})

const retrieveFullMode = async (
  query: string,
  resolved: ResolvedRetrievalOptions
): Promise<EnhancedSearchResult[]> => {
  logger.info("Full mode selected, skipping re-ranking and MMR", "RAGPipeline")
  const embedding = await generateEmbedding(
    query,
    undefined,
    undefined,
    resolved.signal ? { signal: resolved.signal } : {}
  )
  resolved.signal?.throwIfAborted()
  if ("error" in embedding) {
    logger.error(
      "Failed to generate query embedding (full mode)",
      "RAGPipeline",
      {
        error: embedding.error
      }
    )
    return []
  }
  const results = await searchHybrid(
    query,
    embedding.embedding,
    embeddingSearchOptions(query, embedding, {
      fileId: resolved.fileId,
      sessionId: resolved.sessionId,
      excludeSessionId: resolved.excludeSessionId,
      minSimilarity: resolved.minSimilarity,
      limit: resolved.topK,
      type: resolved.type ?? "file"
    })
  )
  resolved.signal?.throwIfAborted()
  logger.info(
    `Full mode complete: ${results.length} results (no re-ranking)`,
    "RAGPipeline"
  )
  return results.map((candidate) => ({
    document: candidate.document,
    score: candidate.similarity,
    originalSimilarity: candidate.similarity
  }))
}

const retrieveMemoryCandidates = async (
  query: string,
  embedding: QueryEmbedding,
  resolved: ResolvedRetrievalOptions
): Promise<EnhancedSearchResult[]> => {
  resolved.signal?.throwIfAborted()
  if (!resolved.includeMemory) return []
  logger.verbose("Stage 1.5: Memory search", "RAGPipeline", {
    memoryTopK: resolved.memoryTopK
  })
  const results = await searchHybrid(
    query,
    embedding.embedding,
    embeddingSearchOptions(query, embedding, {
      excludeSessionId: resolved.excludeSessionId,
      limit: resolved.memoryTopK * 3,
      type: "chat"
    })
  )
  resolved.signal?.throwIfAborted()
  const candidates = results.map((candidate) => ({
    document: candidate.document,
    score: candidate.similarity,
    originalSimilarity: candidate.similarity,
    isMemory: true
  }))
  logger.info(
    `Stage 1.5 complete: ${candidates.length} memory candidates`,
    "RAGPipeline"
  )
  return candidates
}

/** Cosine similarity on a 0 to 1 scale, or undefined without comparable vectors. */
const relevanceTo = (
  queryEmbedding: number[],
  { embedding }: VectorDocument
): number | undefined =>
  embedding?.length === queryEmbedding.length && embedding.length > 0
    ? (cosineSimilarity(queryEmbedding, embedding) + 1) / 2
    : undefined

/**
 * Keep the candidates close enough to the question, in the order search ranked
 * them. A passage that cannot be compared stays: search already selected it.
 */
const filterByRelevance = (
  candidates: EnhancedSearchResult[],
  resolved: ResolvedRetrievalOptions,
  config: Awaited<ReturnType<typeof getEmbeddingConfig>>
): EnhancedSearchResult[] => {
  if (!config.useReranking) return candidates
  const threshold = resolved.minRerankScore ?? config.minRerankScore
  const relevant = candidates.filter(
    ({ relevance = 1 }) => relevance >= threshold
  )
  logger.info("Relevance filter applied", "RAGPipeline", {
    threshold,
    kept: relevant.length,
    of: candidates.length
  })
  if (relevant.length || !resolved.keepBest) return relevant
  return candidates.map((candidate) => ({ ...candidate, lowConfidence: true }))
}

const blendFeedback = async (
  query: string,
  results: EnhancedSearchResult[],
  embeddingConfig: Awaited<ReturnType<typeof getEmbeddingConfig>>,
  signal?: AbortSignal
): Promise<void> => {
  if (!embeddingConfig.feedbackEnabled) return
  logger.verbose("Stage 2.5: Blending feedback scores", "RAGPipeline")
  const chunkIdOf = (result: EnhancedSearchResult) =>
    result.isMemory ? undefined : result.document.id?.toString()
  const feedback = await feedbackService.getFeedbackScores(
    results.map(chunkIdOf).filter((id) => id !== undefined),
    query
  )
  signal?.throwIfAborted()
  const blendWeight = embeddingConfig.feedbackBlendWeight || 0.2
  for (const result of results) {
    const chunkId = chunkIdOf(result)
    const feedbackScore = chunkId && feedback.get(chunkId)
    if (!feedbackScore) continue
    const originalScore = result.score
    /** Around the neutral half, so praise only raises and blame only lowers. */
    result.score = originalScore + blendWeight * (feedbackScore - 0.5)
    logger.verbose(
      `Blended score for chunk ${chunkId}: ${originalScore.toFixed(3)} → ${result.score.toFixed(3)}`,
      "RAGPipeline"
    )
  }
  results.sort((a, b) => b.score - a.score)
}

const selectDiverseResults = (
  results: EnhancedSearchResult[],
  resolved: ResolvedRetrievalOptions
): EnhancedSearchResult[] => {
  const fileResults = results.filter((result) => !result.isMemory)
  const memoryResults = results.filter((result) => result.isMemory)
  if (!resolved.diversityEnabled) {
    return [
      ...fileResults.slice(0, resolved.topK),
      ...memoryResults.slice(0, 1)
    ]
  }
  logger.verbose("Stage 3: MMR diversity filtering", "RAGPipeline", {
    lambda: resolved.diversityLambda
  })
  const diversified = [
    ...applyMMR(fileResults, resolved.topK, resolved.diversityLambda),
    ...memoryResults.slice(0, 1)
  ]
  const fileCount = diversified.filter((result) => !result.isMemory).length
  logger.info(
    `Stage 3 complete: ${diversified.length} final results (${fileCount} files, ${diversified.length - fileCount} memory)`,
    "RAGPipeline"
  )
  return diversified
}

export async function retrieveContextEnhanced(
  query: string,
  options: RetrievalOptions = {}
): Promise<EnhancedSearchResult[]> {
  const resolved = await resolveRetrievalOptions(options)
  resolved.signal?.throwIfAborted()
  if (Array.isArray(resolved.fileId) && resolved.fileId.length === 0) return []
  if (resolved.mode === "full") return retrieveFullMode(query, resolved)
  resolved.signal?.throwIfAborted()
  const embedding = await generateEmbedding(
    query,
    undefined,
    undefined,
    resolved.signal ? { signal: resolved.signal } : {}
  )
  resolved.signal?.throwIfAborted()
  if ("error" in embedding) {
    logger.error("Failed to generate query embedding", "RAGPipeline", {
      error: embedding.error
    })
    resolved.signal?.throwIfAborted()
    // The retriever can still supply bounded saved-file content without a query vector.
    if (
      typeof resolved.fileId === "string"
        ? resolved.fileId.length > 0
        : resolved.fileId?.length
    )
      return []
    throw new Error(
      "Context retrieval is unavailable because query embedding failed"
    )
  }
  const candidateK = resolved.topK * 5
  logger.verbose("Stage 1: Hybrid search", "RAGPipeline", {
    candidateK,
    topK: resolved.topK,
    includeMemory: resolved.includeMemory
  })
  resolved.signal?.throwIfAborted()
  const candidates = await searchHybrid(
    query,
    embedding.embedding,
    embeddingSearchOptions(query, embedding, {
      fileId: resolved.fileId,
      sessionId: resolved.sessionId,
      excludeSessionId: resolved.excludeSessionId,
      // Below the requested floor, because the relevance filter decides.
      minSimilarity:
        resolved.minSimilarity === undefined
          ? undefined
          : resolved.minSimilarity * 0.7,
      limit: candidateK,
      type: resolved.type ?? "file"
    })
  )
  resolved.signal?.throwIfAborted()
  const memoryCandidates = await retrieveMemoryCandidates(
    query,
    embedding,
    resolved
  )
  resolved.signal?.throwIfAborted()
  if (!candidates.length && !memoryCandidates.length) {
    logger.info("No candidates found in hybrid search", "RAGPipeline")
    return []
  }
  void noteLanguageApart(
    query,
    candidates.map(({ document }) => document.content),
    embedding.model
  )
  logger.info(
    `Stage 1 complete: ${candidates.length} candidates`,
    "RAGPipeline"
  )
  const embeddingConfig = await getEmbeddingConfig()
  resolved.signal?.throwIfAborted()
  const withRelevance = (
    result: Pick<EnhancedSearchResult, "document" | "score" | "isMemory">
  ): EnhancedSearchResult => ({
    ...result,
    originalSimilarity: result.score,
    relevance: relevanceTo(embedding.embedding, result.document)
  })
  const relevant = filterByRelevance(
    candidates.map(({ document, similarity }) =>
      withRelevance({ document, score: similarity })
    ),
    resolved,
    embeddingConfig
  )
  const ranked = [
    ...(await rerank(query, relevant, resolved.topK, resolved.signal)),
    ...filterByRelevance(
      memoryCandidates.map((memory) =>
        withRelevance({ ...memory, score: memory.score * 0.9 })
      ),
      { ...resolved, keepBest: false },
      embeddingConfig
    )
  ]
  await blendFeedback(query, ranked, embeddingConfig, resolved.signal)
  resolved.signal?.throwIfAborted()
  return selectDiverseResults(ranked, resolved)
}

/**
 * Maximal Marginal Relevance (MMR) for diversity filtering.
 * Balances relevance with diversity to avoid redundant results in the context window.
 * The algorithm selects a document i that maximizes:
 * MMR(i) = λ * Similarity(i, Query) - (1-λ) * max_j[Similarity(i, j)]
 * where j are documents already selected.
 */
function applyMMR(
  results: EnhancedSearchResult[],
  k: number,
  lambda: number
): EnhancedSearchResult[] {
  if (results.length <= k) return results

  const selected: EnhancedSearchResult[] = [results[0]] // Most relevant
  const remaining = results.slice(1)

  while (selected.length < k && remaining.length > 0) {
    let bestIdx = 0
    let bestScore = -Infinity

    for (let i = 0; i < remaining.length; i++) {
      const candidate = remaining[i]

      // Relevance component (from re-ranker)
      const relevance = candidate.score

      // Diversity component: semantic similarity to already selected
      const similarities = selected.map((s) =>
        semanticSimilarity(candidate.document, s.document)
      )
      const maxSim = Math.max(...similarities)

      // MMR formula: λ * relevance - (1-λ) * max_similarity
      const mmrScore = lambda * relevance - (1 - lambda) * maxSim

      if (mmrScore > bestScore) {
        bestScore = mmrScore
        bestIdx = i
      }
    }

    selected.push(remaining[bestIdx])
    remaining.splice(bestIdx, 1)
  }

  return selected
}

/**
 * Semantic similarity using embeddings for better diversity detection
 * Uses cosine similarity between document embeddings
 */
function semanticSimilarity(
  doc1: VectorDocument,
  doc2: VectorDocument
): number {
  // Use pre-computed normalized embeddings if available for speed
  const emb1 = doc1.normalizedEmbedding || doc1.embedding
  const emb2 = doc2.normalizedEmbedding || doc2.embedding

  if (!emb1 || !emb2 || emb1.length !== emb2.length) {
    // Fallback to text-based Jaccard similarity if embeddings unavailable
    const words1 = new Set(doc1.content.toLowerCase().split(/\s+/))
    const words2 = new Set(doc2.content.toLowerCase().split(/\s+/))
    const intersection = new Set([...words1].filter((w) => words2.has(w)))
    const union = new Set([...words1, ...words2])
    return intersection.size / Math.max(union.size, 1)
  }

  // Cosine similarity (dot product for normalized vectors)
  let dotProduct = 0
  for (let i = 0; i < emb1.length; i++) {
    dotProduct += emb1[i] * emb2[i]
  }

  return Math.max(0, Math.min(1, dotProduct)) // Clamp to [0, 1]
}

import { estimateTokens } from "@/lib/embeddings/chunker"

/**
 * The best passage of a search always ranks 1, however weak it is, so people
 * and the model are shown its closeness to the question instead.
 */
const shownRelevance = ({ relevance, score }: EnhancedSearchResult): number =>
  Math.min(1, relevance ?? score)

/**
 * Format enhanced search results into standard VectorDocument objects and formatted prompt strings with token limits.
 * Estimates token usage for each chunk to fit the target context window perfectly.
 */
export function formatEnhancedResults(
  results: EnhancedSearchResult[],
  maxTokens?: number
): {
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
} {
  let currentTokens = 0
  const includedResults: EnhancedSearchResult[] = []

  // Filter results by token limit
  for (const result of results) {
    const content = result.document.content
    const tokens = estimateTokens(content) + PASSAGE_LABEL_TOKENS

    if (maxTokens && currentTokens + tokens > maxTokens) {
      if (includedResults.length === 0) {
        // Always include at least one result even if it exceeds the budget.
        // A single over-budget chunk is better than returning zero context.
        includedResults.push(result)
      }
      break
    }

    currentTokens += tokens
    includedResults.push(result)
  }

  const documents = includedResults.map((r) => r.document)

  const memoryTitle = (r: EnhancedSearchResult) =>
    `Previous conversation (${r.document.metadata.role ?? "unknown speaker"}; unverified)`

  const formattedContext = includedResults
    .map((r, i) => {
      const isMemory = r.isMemory || r.document.metadata.type === "chat"
      const source = isMemory
        ? memoryTitle(r)
        : r.document.metadata.title || r.document.metadata.source || "Unknown"
      const page = r.document.metadata.page
      const chunkIndex = r.document.metadata.chunkIndex
      const totalChunks = r.document.metadata.totalChunks
      const chunkLabel =
        chunkIndex !== undefined
          ? `${chunkIndex + 1}${totalChunks ? `/${totalChunks}` : ""}`
          : undefined

      const shownScore = shownRelevance(r)
      const attrs = [
        `id="${i + 1}"`,
        `source="${escapeAttribute(source)}"`,
        page ? `page="${page}"` : undefined,
        chunkLabel ? `chunk="${chunkLabel}"` : undefined,
        shownScore ? `score="${shownScore.toFixed(3)}"` : undefined
      ]
        .filter(Boolean)
        .join(" ")

      if (isMemory) {
        return `<memory ${attrs}>\n${r.document.content}\n</memory>`
      }

      return `<doc ${attrs}>\n${r.document.content}\n</doc>`
    })
    .join("\n\n")

  const sources = includedResults.map((r) => ({
    id: r.document.id || 0,
    title:
      r.isMemory || r.document.metadata.type === "chat"
        ? memoryTitle(r)
        : r.document.metadata.title || r.document.metadata.source || "Unknown",
    content: r.document.content,
    score: shownRelevance(r),
    source: r.document.metadata.source,
    chunkIndex: r.document.metadata.chunkIndex,
    page: r.document.metadata.page,
    fileId: r.document.metadata.fileId,
    type: r.isMemory ? "memory" : r.document.metadata.type,
    role:
      r.document.metadata.role === "user" ||
      r.document.metadata.role === "assistant"
        ? r.document.metadata.role
        : undefined,
    isMemory: r.isMemory
  }))

  return {
    documents,
    formattedContext,
    sources
  }
}

function escapeAttribute(value: string): string {
  return value.replace(/"/g, "'").replace(/\s+/g, " ").trim()
}
