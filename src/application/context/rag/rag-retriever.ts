import {
  cosineSimilarity,
  type EmbeddingError,
  type EmbeddingResult,
  generateEmbedding,
  generateEmbeddingsBatch
} from "@/application/embeddings/embedding-service"
import { knowledgeConfig } from "@/lib/config/knowledge-config"
import {
  type ChunkDocument,
  chunkDocuments,
  estimateTokens
} from "@/lib/embeddings/chunker"
import { getEmbeddingConfig } from "@/lib/embeddings/config"
import {
  onOwnNetwork,
  resolveEmbeddingPlan
} from "@/lib/embeddings/embedding-strategy"
import { matchByWording, rankByKeyword } from "@/lib/embeddings/keyword-index"
import {
  fuseRankings,
  fusionWeights,
  understandsQuery
} from "@/lib/embeddings/rank-fusion"
import {
  getAllDocuments,
  type VectorDocument
} from "@/lib/embeddings/vector-store"
import { logger } from "@/lib/logger"
import { clipToTokens } from "@/lib/prompt-budget"
import { PageSearchNeededError } from "../context-contract"
import { noteLanguageApart } from "./language-hint"
import { PASSAGE_LABEL_TOKENS } from "./passage-cost"
import {
  type EnhancedSearchResult,
  formatEnhancedResults,
  retrieveContextEnhanced
} from "./rag-pipeline"
import { rerank } from "./rerank"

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

/** Read files from the start until the token budget is spent. */
const readInTurn = async (
  fileIds: string[],
  maxTokens: number
): Promise<EnhancedSearchResult[]> => {
  const results: EnhancedSearchResult[] = []
  let remaining = maxTokens
  for (const fileId of fileIds) {
    if (remaining <= 0) break
    const { documents, tokenCount } = await getAllDocuments({
      fileId,
      type: "file",
      maxTokens: remaining
    })
    remaining -= tokenCount
    results.push(...documents.map((document) => ({ document, score: 1 })))
  }
  return results
}

const costOf = ({ content }: VectorDocument): number =>
  estimateTokens(content) + PASSAGE_LABEL_TOKENS

/** The passages that fit, or the start of the first when not even it does. */
const fitToShare = (
  documents: VectorDocument[],
  share: number
): VectorDocument[] => {
  let used = 0
  const over = documents.findIndex((document) => {
    used += costOf(document)
    return used > share
  })
  if (over < 0) return documents
  if (over > 0) return documents.slice(0, over)
  const room = Math.max(1, share - PASSAGE_LABEL_TOKENS)
  const [first] = documents
  return [{ ...first, content: clipToTokens(first.content, room) }]
}

/**
 * Read files from the start, each up to an equal share of the budget. Read in
 * turn, one long file took all of it and the others were left out without a
 * word. What a short file leaves over is shared by the files that were cut.
 */
const readShared = async (
  fileIds: (string | undefined)[],
  maxTokens: number
): Promise<EnhancedSearchResult[]> => {
  const read = fileIds.map((): VectorDocument[] => [])
  let open = fileIds.map((_, index) => index)
  let remaining = maxTokens
  while (open.length) {
    const share = Math.max(1, Math.floor(remaining / open.length))
    const cut: number[] = []
    for (const index of open) {
      const { documents } = await getAllDocuments({
        fileId: fileIds[index],
        type: "file",
        maxTokens: share
      })
      read[index] = fitToShare(documents, share)
      const cost = documents.reduce((sum, item) => sum + costOf(item), 0)
      if (cost > share) cut.push(index)
      else remaining -= cost
    }
    if (cut.length === open.length) break
    open = cut
  }
  return read.flat().map((document) => ({ document, score: 1 }))
}

type FitsPrompt = (sources: RetrievedContext["sources"]) => boolean

/** Text in reading order must arrive complete, or its end is lost unranked. */
const isComplete = (
  context: RetrievedContext,
  passages: number,
  fits: FitsPrompt = () => true
): boolean => context.sources.length === passages && fits(context.sources)

const tokensIn = (texts: string[]): number =>
  texts.reduce((total, text) => total + estimateTokens(text), 0)

/**
 * "What is this about?" resembles no passage in particular. The opening of a
 * file answers it better than passages that merely scored least badly, so
 * openings take up to half of the places. Sending the files whole filled the
 * prompt on every unmatched question.
 */
const withOpenings = async (
  best: EnhancedSearchResult[],
  fileIds: string[],
  count: number
): Promise<EnhancedSearchResult[]> => {
  const places = Math.floor(count / 2)
  const read = await Promise.all(
    fileIds.slice(0, places).map((fileId) =>
      getAllDocuments({
        fileId,
        type: "file",
        limit: Math.max(1, Math.floor(places / fileIds.length))
      })
    )
  )
  const openings = read.flatMap(({ documents }) => documents)
  const opened = new Set(openings.map((document) => document.id))
  return [
    ...openings.map((document) => ({ document, score: 0 })),
    ...best.filter(({ document }) => !opened.has(document.id))
  ].slice(0, count)
}

/**
 * Retrieves relevant context for a query from saved files.
 * - similarity: keyword and semantic search, for a question
 * - full: the files from the start, for a summary
 */
export async function retrieveContext(
  query: string,
  fileId?: string | string[],
  options: {
    mode?: "similarity" | "full"
    topK?: number
    maxTokens?: number
    /** Prompt space for ranked passages; reading a file has only `maxTokens`. */
    passageTokens?: number
    minSimilarity?: number
    minRerankScore?: number
    includeMemory?: boolean
    memoryTopK?: number
    /** Whether the prompt has room for these passages in full. */
    fits?: FitsPrompt
    signal?: AbortSignal
  } = {}
): Promise<RetrievedContext> {
  const {
    mode = "similarity",
    topK,
    maxTokens,
    passageTokens,
    minSimilarity,
    minRerankScore,
    includeMemory,
    memoryTopK,
    fits,
    signal
  } = options

  const budget = maxTokens || (await knowledgeConfig.getMaxContextSize())
  const fileIds = Array.isArray(fileId) ? fileId : fileId ? [fileId] : []

  if (mode === "full") {
    return formatEnhancedResults(
      // No scope reads everything; an empty one must read nothing.
      await readShared(fileId === undefined ? [undefined] : fileIds, budget),
      budget
    )
  }

  /**
   * Short files go in whole when they take no more room than the passages
   * would: nothing can be missed, and no question has to be embedded.
   */
  if (passageTokens && fileIds.length) {
    const whole = await readInTurn(fileIds, passageTokens + 1)
    if (
      whole.length &&
      tokensIn(whole.map(({ document }) => document.content)) <= passageTokens
    ) {
      const context = formatEnhancedResults(
        whole.map((result) => ({ ...result, score: 0 })),
        budget
      )
      if (isComplete(context, whole.length, fits)) return context
    }
  }

  const limit = topK || (await knowledgeConfig.getRetrievalTopK())
  const results = await retrieveContextEnhanced(query, {
    topK: limit,
    fileId,
    minSimilarity,
    minRerankScore,
    includeMemory,
    memoryTopK,
    keepBest: fileIds.length > 0,
    ...(signal ? { signal } : {})
  })
  if (!results.length && fileIds.length) {
    logger.info(
      "No candidates found, reading the files instead",
      "retrieveContext",
      { fileIds }
    )
    return formatEnhancedResults(await readShared(fileIds, budget), budget)
  }
  return formatEnhancedResults(
    fileIds.length && results.every((result) => result.lowConfidence)
      ? await withOpenings(results, fileIds, limit)
      : results,
    Math.min(passageTokens ?? budget, budget)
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

/** A page of this many passages is embedded whole in about a second. */
const EMBEDDED_AT_ONCE = 40
/** With fewer passages than this to choose from, wording alone decides too much. */
const MIN_WORDED_PASSAGES = 12

/**
 * Which passages of a long page to embed for this question. Embedding all of a
 * long page is most of the wait before the first answer about it, so when the
 * wording already points at enough passages, only the best are embedded.
 *
 * Every passage is embedded when the wording points nowhere, or at a few: the
 * question is in another language, or uses other words than the page.
 */
const passagesToEmbed = (query: string, texts: string[]): number[] => {
  const all = [...texts.keys()]
  if (texts.length <= EMBEDDED_AT_ONCE) return all
  if (!matchByWording(query, texts).some(Boolean)) return all
  const worded = rankByKeyword(query, texts)
  return worded.length < MIN_WORDED_PASSAGES
    ? all
    : worded.slice(0, EMBEDDED_AT_ONCE)
}

/** The setting counts closeness from 0 to 1; cosine runs from -1 to 1. */
const isRelevant = (cosine: number, threshold: number): boolean =>
  (cosine + 1) / 2 >= threshold

/**
 * Rank a page's passages by wording and meaning together, the way saved files
 * are searched. Meaning alone missed names, numbers and exact terms. A passage
 * whose embedding failed can still rank by its words.
 */
const rankSourceChunks = ({
  query,
  chunks,
  queryEmbedding,
  embeddings,
  minSimilarity,
  timestamp
}: {
  query: string
  chunks: ChunkDocument[]
  queryEmbedding: EmbeddingResult
  /** By position; a passage that was not embedded has none. */
  embeddings: Map<number, EmbeddingResult | EmbeddingError>
  minSimilarity?: number
  timestamp: number
}): EnhancedSearchResult[] => {
  const similarities = new Map<number, number>()
  embeddings.forEach((result, index) => {
    if ("error" in result) return
    similarities.set(
      index,
      cosineSimilarity(queryEmbedding.embedding, result.embedding)
    )
  })
  if (!similarities.size) return []
  const { keywordWeight, semanticWeight } = fusionWeights(
    query,
    queryEmbedding.model
  )
  const fused = fuseRankings([
    {
      ranked: rankByKeyword(
        query,
        chunks.map((chunk) => chunk.pageContent)
      ),
      weight: keywordWeight
    },
    {
      ranked: [...similarities.keys()].sort(
        (a, b) => similarities.get(b)! - similarities.get(a)!
      ),
      weight: semanticWeight
    }
  ])
  const ranked = [...fused].map(([index, score]): EnhancedSearchResult => {
    const result = embeddings.get(index)
    return {
      document: buildSourceVectorDocument(
        chunks[index],
        !result || "error" in result ? [] : result.embedding,
        timestamp
      ),
      score,
      relevance: similarities.get(index) ?? 0
    }
  })
  if (minSimilarity === undefined) return ranked
  const close = ranked.filter(
    ({ relevance = 0, document }) =>
      !document.embedding.length || relevance >= minSimilarity
  )
  return close.length ? close : ranked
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
    /** Prompt space ranked passages may take; a page that fits is not ranked. */
    passageTokens?: number
    minSimilarity?: number
    /**
     * Return only passages that match the query, and none when none does. By
     * default a short page is returned whole and a long one gives its best.
     */
    matchesOnly?: boolean
    /** Refuse, before anything is embedded, unless the pages go in whole. */
    wholeOnly?: boolean
    /**
     * Search with a model on the user's own machines, or by wording when there
     * is none. The search model can be a remote one the user set up for files,
     * and these pages were not chosen to be sent anywhere.
     */
    ownNetworkOnly?: boolean
    /** Whether the prompt has room for these passages in full. */
    fits?: FitsPrompt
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
  const topK = options.topK || (await knowledgeConfig.getRetrievalTopK())
  const budget =
    options.maxTokens || (await knowledgeConfig.getMaxContextSize())
  // A short page goes in whole, in reading order, for the same reason.
  const texts = chunks.map((chunk) => chunk.pageContent)
  if (
    !options.matchesOnly &&
    options.minSimilarity === undefined &&
    (chunks.length <= topK || tokensIn(texts) <= (options.passageTokens ?? 0))
  ) {
    const context = formatEnhancedResults(
      chunks.map((chunk) => ({
        document: buildSourceVectorDocument(chunk, [], timestamp),
        score: 0
      })),
      budget
    )
    if (isComplete(context, chunks.length, options.fits)) return context
  }
  if (options.wholeOnly) throw new PageSearchNeededError()

  const wording = options.matchesOnly ? matchByWording(query, texts) : []
  const worded = options.matchesOnly
    ? chunks.filter((_, index) => wording[index])
    : chunks
  const plan = options.ownNetworkOnly
    ? onOwnNetwork(await resolveEmbeddingPlan())
    : undefined
  if (plan && !plan.attempts.length)
    return buildKeywordFallbackContext(query, worded, options, timestamp)
  const queryEmbedding = await generateEmbedding(query, undefined, undefined, {
    ...(plan ? { plan } : {}),
    ...(options.signal ? { signal: options.signal } : {})
  })
  if ("error" in queryEmbedding) {
    logger.warn(
      "Failed to generate query embedding for in-memory sources, using keyword fallback",
      "retrieveContextFromSources",
      { error: queryEmbedding.error }
    )
    return buildKeywordFallbackContext(query, worded, options, timestamp)
  }

  const chosen = options.matchesOnly
    ? [...texts.keys()]
    : passagesToEmbed(query, texts)
  const embedded = await generateEmbeddingsBatch(
    chosen.map((index) => texts[index]),
    undefined,
    undefined,
    options.signal,
    plan
  )
  const results = rankSourceChunks({
    query,
    chunks,
    queryEmbedding,
    embeddings: new Map(
      chosen.map((index, position) => [index, embedded[position]])
    ),
    minSimilarity: options.minSimilarity,
    timestamp
  })
  if (results.length === 0) {
    logger.warn(
      "No valid embeddings for in-memory sources, using keyword fallback",
      "retrieveContextFromSources"
    )
    return buildKeywordFallbackContext(query, worded, options, timestamp)
  }

  if (!options.matchesOnly)
    void noteLanguageApart(query, texts, queryEmbedding.model)
  const wordedTexts = new Set(worded.map((chunk) => chunk.pageContent))
  const understood = understandsQuery(query, queryEmbedding.model)
  /**
   * A model that cannot read the question calls every passage close to it, so
   * there, and for a passage without an embedding, the wording has to agree.
   */
  const matches = ({ document, relevance = 0 }: EnhancedSearchResult) => {
    const embedded = document.embedding.length > 0
    return (
      (!embedded || isRelevant(relevance, embeddingConfig.minRerankScore)) &&
      ((embedded && understood) || wordedTexts.has(document.content))
    )
  }

  const candidates = options.matchesOnly ? results.filter(matches) : results
  return formatEnhancedResults(
    compressResults(
      rankPages(
        await rerank(query, candidates, topK, options.signal),
        topK,
        (hit) => hit.document.metadata.fileId
      ),
      query
    ),
    options.matchesOnly
      ? Math.min(options.passageTokens ?? budget, budget)
      : budget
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

/** "Here are a few options:" is all that arrives when a model offers several. */
const isPreamble = (reply: string): boolean => /[:：]\s*\**\s*$/.test(reply)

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
    .replace("{chat_history}", () => formattedHistory)
    .replace("{question}", () => question)

  // Get reformulated question from LLM
  const reformulated = await modelInvokeFn(prompt)

  if (!reformulated || isPreamble(reformulated)) {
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
