import type {
  ContextFileInput,
  PageDocument
} from "@ollama-client/contracts/context"
import type { TurnToast } from "@ollama-client/contracts/turns"
import {
  ACTIVITY_LABELS,
  ACTIVITY_TEXTS
} from "@/application/context/activity-labels"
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
import { abortableDelay } from "@/lib/abortable-delay"
import { knowledgeConfig } from "@/lib/config/knowledge-config"
import { isAbortError } from "@/lib/error-utils"
import {
  DEFAULT_KNOWLEDGE_SET_ID,
  DEFAULT_RAG_PROMPT,
  getKnowledgeSet,
  getKnowledgeSetFileIds,
  type KnowledgeSetRecord
} from "@/lib/knowledge/knowledge-sets"
import { logger } from "@/lib/logger"
import { resolveEffectiveContext } from "@/lib/model-context"
import type { PageSummaryPlan } from "@/lib/page-summary/summary-plan"
import { resolveProviderNumCtx } from "@/lib/providers/effective-context"
import { ProviderFactory } from "@/lib/providers/factory"
import { assertProviderEnabled } from "@/lib/providers/provider-policy"
import { listIncompleteIngestionRuns } from "@/lib/repositories/ingestion-runs"
import { getResolvedModelConfig } from "@/lib/repositories/model-configs"
import { withJoinedCaptions } from "@/lib/transcripts/caption-blocks"
import type {
  ActivityEvent,
  RagSource,
  RagSources,
  UsedContextChunk
} from "@/types"
import { findChatPages, pagesStillAllowed } from "./chat-pages"
import { ContextAssembly, type PromptContextStats } from "./context-assembly"
import {
  type DurableContextOptions,
  PageSearchNeededError
} from "./context-contract"
import { createContextPlan } from "./context-plan"
import { captureContextSelection } from "./context-replay"
import {
  currentRetrievalPolicy,
  resolveRetrievalPolicy
} from "./retrieval-policy"

/**
 * The minimal file shape context building needs: the scope id and the raw text
 * used for the full-text fallback. A full `ProcessedFile` satisfies this
 * structurally, and it is small enough to ship across the extension port when
 * context building runs in the background.
 */
export type { ContextFileInput } from "@ollama-client/contracts/context"
export type { PromptContextStats } from "./context-assembly"
export type { RagSource, RagSources, UsedContextChunk }

export interface BuildRagContextOptions extends DurableContextOptions {
  retrievalPolicy?: import("@ollama-client/contracts/context").RetrievalPolicy
  /**
   * True when this turn offers the model its own retrieval tools
   * (`rag_search` / `file_search`). When set, the harness does NOT pre-inject
   * file or conversation-memory context — the model pulls it on demand, which
   * keeps the prompt clean and avoids retrieving the same store twice.
   * Explicitly-selected page/tab context is still injected (no tool covers the
   * live selection), and the current-turn attached-file full-text fallback
   * still runs so a just-uploaded file is available before it is indexed.
   */
  onActivityEvent?: (events: ActivityEvent[]) => void
  /**
   * Side-channel toast for user-facing warnings (e.g. RAG failure). Context
   * building runs in the background, which has no `t`, so the warning names its
   * copy by key and the extension page resolves it.
   */
  toast?: (input: TurnToast) => void
  /**
   * Cancellation for this build.
   *
   * Runtime-only and never persisted: the durable turn request is written
   * before the build starts, and the background attaches the signal in its
   * `prepareContextOptions` pass, which runs after that write. A stop reaches
   * the query reformulation, retrieval and embedding fetches through it — the
   * turn's status transitions alone only stopped work at stage boundaries.
   */
  signal?: AbortSignal
  /**
   * The window the model's capabilities name (a catalog entry or a user
   * override), for when its provider's details report none. Runtime-only,
   * attached beside `signal`, so the records' budget and the rewrite size the
   * window from the same hint the chat request does.
   */
  contextLengthHint?: number
  /** Tokens of page, file and memory text the model's window has room for. */
  maxContextTokens?: number
  /**
   * The page open beside the chat, for a model that cannot ask to read it.
   * Nobody attached it, so it is offered: the message may be about something
   * else. Runtime-only, and left out of the receipt's pages, so that a later
   * message to another model never brings it along.
   */
  openPage?: PageDocument
  /**
   * Throw `PageSearchNeededError` instead of searching a page that does not go
   * in whole. A search embeds the page, and the provider for that can be a
   * remote one: a page must not reach it before the user has sent anything.
   */
  wholePagesOnly?: boolean
  /**
   * Set when the message asks for the pages it brings to be summed up: whole,
   * past the character limits meant for passages, or in the parts planned.
   * Runtime-only, decided by the background, which knows the model.
   */
  pageSummary?: PageSummaryPlan | "whole"
}

export interface BuildRagContextResult {
  retrievalPolicy?: import("@ollama-client/contracts/context").RetrievalPolicy
  /** Tab-context and RAG blocks, then the user content. */
  contentWithRAG: string
  /** Sources to attach to the assistant message metrics, if any. */
  ragSources: RagSources | null
  /** Telemetry stats for the prompt — surfaced in message metrics. */
  promptContextStats: PromptContextStats
  /** True if a page-context block was added (suppresses the tab fallback). */
  pageContextAdded: boolean
  /** The parts generation is to sum up one by one, instead of one prompt. */
  pageSummary?: PageSummaryPlan
}

const resolveFileRagScope = async (
  files: ContextFileInput[] | undefined,
  activeKnowledgeSet: KnowledgeSetRecord | undefined
) => {
  const explicitFileIds =
    files && files.length > 0
      ? (files.map((file) => file.metadata.fileId).filter(Boolean) as string[])
      : undefined

  if (explicitFileIds) return explicitFileIds

  const hasExplicitKnowledgeSet =
    !!activeKnowledgeSet?.id &&
    activeKnowledgeSet.id !== DEFAULT_KNOWLEDGE_SET_ID

  if (!hasExplicitKnowledgeSet) return undefined

  const setFileIds = await getKnowledgeSetFileIds(activeKnowledgeSet.id)
  return setFileIds.length > 0 ? setFileIds : undefined
}

const REFORMULATION_TIMEOUT_MS = 8000
const REFORMULATION_HISTORY_MAX_CHARS = 8000
const PREVIEW_LIMIT = 180

const preview = (value: string, limit = PREVIEW_LIMIT) =>
  value.length > limit ? `${value.slice(0, limit)}...` : value

class ReformulationTimeoutError extends Error {
  override name = "ReformulationTimeoutError"
}

const boundedReformulationHistory = (
  messages: BuildRagContextOptions["messages"]
): Array<{ role: "user" | "assistant"; content: string }> => {
  const recent = messages
    .filter((message) => message.role !== "system")
    .slice(-5)
  const bounded: Array<{ role: "user" | "assistant"; content: string }> = []
  let remaining = REFORMULATION_HISTORY_MAX_CHARS

  for (let index = recent.length - 1; index >= 0 && remaining > 0; index--) {
    const message = recent[index]
    if (message.role !== "user" && message.role !== "assistant") continue
    const content = message.content.slice(-remaining)
    bounded.push({ role: message.role, content })
    remaining -= content.length
  }

  return bounded.reverse()
}

/**
 * Runs `fn` under a timeout that the caller's cancellation can also trigger.
 */
const withTimeoutSignal = async <T>(
  fn: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  parentSignal?: AbortSignal
): Promise<T> => {
  const controller = new AbortController()
  let timedOut = false
  const timeoutId = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  const onParentAbort = () => controller.abort(parentSignal?.reason)
  parentSignal?.throwIfAborted()
  parentSignal?.addEventListener("abort", onParentAbort, { once: true })
  try {
    return await fn(controller.signal)
  } catch (error) {
    if (timedOut && !parentSignal?.aborted && isAbortError(error)) {
      throw new ReformulationTimeoutError(
        `Query reformulation exceeded ${timeoutMs}ms`
      )
    }
    throw error
  } finally {
    clearTimeout(timeoutId)
    parentSignal?.removeEventListener("abort", onParentAbort)
  }
}

const createModelInvoker =
  (options: BuildRagContextOptions) =>
  async (prompt: string): Promise<string> => {
    try {
      const modelId =
        options.customModel ||
        options.selectedModelRef?.modelId ||
        options.selectedModel
      if (!modelId) return ""

      const provider = await ProviderFactory.getProviderForModel(
        modelId,
        options.selectedModelRef?.providerId
      )
      assertProviderEnabled(provider, modelId)
      const modelParams = await getResolvedModelConfig(
        modelId,
        options.selectedModelRef?.providerId
      )
      let response = ""
      /**
       * The window lookup runs inside the deadline with the request's signal:
       * a server that accepts `/api/show` and then stalls must not hold the
       * rewrite past its limit, and a stop has to end the lookup too.
       */
      await withTimeoutSignal(
        async (requestSignal) => {
          const numCtx = await resolveProviderNumCtx(
            provider,
            modelId,
            modelParams.num_ctx,
            { signal: requestSignal, hint: options.contextLengthHint }
          ).catch(() =>
            resolveEffectiveContext({ configured: modelParams.num_ctx })
          )
          requestSignal.throwIfAborted()
          await provider.streamChat(
            {
              model: modelId,
              messages: [{ role: "user", content: prompt }],
              temperature: 0.2,
              num_predict: 64,
              stop: ["\n"],
              think: false,
              num_ctx: numCtx,
              num_thread: modelParams.num_thread,
              num_gpu: modelParams.num_gpu,
              num_batch: modelParams.num_batch,
              keep_alive: modelParams.keep_alive
            },
            (chunk) => {
              if (chunk.delta) response += chunk.delta
            },
            requestSignal
          )
        },
        REFORMULATION_TIMEOUT_MS,
        options.signal
      )
      return response.trim()
    } catch (error) {
      if (error instanceof ReformulationTimeoutError) {
        logger.info(
          "Query reformulation timed out; using the original query",
          "useChat",
          { timeoutMs: REFORMULATION_TIMEOUT_MS }
        )
        return ""
      }
      if (isAbortError(error)) throw error
      logger.warn("Failed to reformulate question", "useChat", { error })
      return ""
    }
  }

type QueryClassification = ReturnType<typeof classifyQuery>

type ModelInvoker = ReturnType<typeof createModelInvoker>

const maybeRewriteQuery = async ({
  rawInput,
  recentHistory,
  activeKnowledgeSet,
  assembly,
  initialQuery,
  invokeModel
}: {
  rawInput: string
  recentHistory: Array<{ role: "user" | "assistant"; content: string }>
  activeKnowledgeSet?: KnowledgeSetRecord
  assembly: ContextAssembly
  initialQuery: string
  invokeModel: ModelInvoker
}): Promise<string> => {
  const questionPrompt = activeKnowledgeSet?.questionPrompt?.trim()
  if (!questionPrompt || recentHistory.length < 2) return initialQuery

  const rewriteEvent = assembly.startActivity(
    "query-rewrite",
    "query_rewrite",
    ACTIVITY_LABELS.rewritingQuery,
    preview(rawInput || "summary")
  )
  const reformulated = await reformulateQuestion(
    rawInput || "summary",
    recentHistory,
    invokeModel,
    questionPrompt
  )
  assembly.finishActivity(rewriteEvent, {
    outputPreview: preview(reformulated || rawInput || "summary")
  })
  if (!reformulated || reformulated === rawInput) return initialQuery

  logger.info("Reformulated query for RAG", "useChat", {
    queryLength: reformulated.length
  })
  /**
   * The user's own words stay in the search. A small model often drops the one
   * that mattered, and searching for its version alone found less than searching
   * for the question as typed.
   */
  return `${reformulated}\n${initialQuery}`
}

/** Times in an answer become links to that moment, once they are written so. */
const TRANSCRIPT_NOTE =
  "Lines that start with a time are a video transcript. After a point taken from one, give that time in brackets, like [12:30]."

const appendPageRetrieval = async ({
  options,
  pages,
  fromEarlier,
  unasked = false,
  instruction,
  queryForRag,
  classification,
  retrievalOverrides,
  assembly,
  maxPageChars
}: {
  options: BuildRagContextOptions
  pages: () => Promise<PageDocument[]>
  /** Pages of earlier messages add what matches the question, or nothing. */
  fromEarlier: boolean
  /** A page nobody attached: its text stays on the user's own machines. */
  unasked?: boolean
  /** Replaces the strict default once a page has something to add. */
  instruction?: string
  queryForRag: string
  classification: QueryClassification
  maxPageChars: number
  retrievalOverrides?: KnowledgeSetRecord["retrieval"]
  assembly: ContextAssembly
}): Promise<PageDocument[]> => {
  const pageEvent = assembly.startActivity(
    "page-context",
    "reading_page",
    ACTIVITY_LABELS.readingPageContext,
    preview(queryForRag)
  )
  const documents = await pages()
  const readable = documents.map((page) => ({
    ...page,
    content: withJoinedCaptions(page.content)
  }))
  if (readable.some(({ content }, i) => content !== documents[i].content))
    assembly.setPageNote(TRANSCRIPT_NOTE)
  const whole = options.pageSummary === "whole"
  const pageContext = await retrieveContextFromSources(queryForRag, readable, {
    topK: Math.min(
      Math.max(
        fromEarlier ? 0 : documents.length,
        Math.min(classification.suggestedTopK, 8)
      ),
      retrievalOverrides?.topK ?? Infinity
    ),
    maxTokens: whole ? maxPageChars : options.maxTabContextChars,
    ...(whole
      ? { passageTokens: Infinity }
      : {
          ...(retrievalOverrides?.topK
            ? {}
            : { passageTokens: classification.suggestedMaxTokens }),
          minSimilarity: retrievalOverrides?.minSimilarity
        }),
    matchesOnly: fromEarlier,
    wholeOnly: options.wholePagesOnly,
    ownNetworkOnly: unasked,
    fits: (sources) => assembly.fits(sources, maxPageChars),
    ...(options.signal ? { signal: options.signal } : {})
  })
  options.signal?.throwIfAborted()

  /** Look once more whether a page this message did not bring may be sent. */
  const allowed =
    fromEarlier || unasked
      ? new Set(
          (
            await pagesStillAllowed(
              documents,
              options.retrievalPolicy?.sessionId
            )
          ).map((page) => page.id)
        )
      : undefined
  const sources = allowed
    ? pageContext.sources.filter(
        ({ fileId }) => fileId !== undefined && allowed.has(fileId)
      )
    : pageContext.sources
  const used = new Set<string | undefined>()
  if (sources.length > 0) {
    if (instruction) assembly.setRagInstruction(instruction)
    for (const source of assembly.appendPageContext(
      sources,
      options.rawInput || "summary",
      maxPageChars
    ))
      used.add(source.fileId)
  }
  assembly.finishActivity(pageEvent, {
    resultCount: sources.length,
    sourceTitles: sources.slice(0, 3).map((source) => source.title),
    outputPreview:
      sources.length > 0
        ? preview(
            sources.length === pageContext.sources.length
              ? pageContext.formattedContext
              : sources.map((source) => source.content).join("\n\n")
          )
        : {
            text: ACTIVITY_TEXTS.noMatchingPageChunks.text,
            textKey: ACTIVITY_TEXTS.noMatchingPageChunks.key
          }
  })
  return documents.filter((page) => used.has(page.id))
}

/** Attached files share the prompt equally, so each must fit its own share. */
const filesFit = (
  sources: RagSource[],
  files: ContextFileInput[] | undefined,
  assembly: ContextAssembly
): boolean =>
  assembly.fits(sources) &&
  (files ?? []).every((file, _, { length }) =>
    assembly.fits(
      sources.filter((source) => source.fileId === file.metadata.fileId),
      Math.floor(assembly.remainingRagBudget / length)
    )
  )

const INDEXING_WAIT_MS = 120_000
const INDEXING_POLL_MS = 250

/**
 * A file can be sent once its text is read, while its passages are still being
 * indexed. Searching then finds only the first few and takes them for the whole
 * file, so the search waits, up to a limit, for indexing to end.
 */
const waitForIndexing = async (
  fileIds: string[],
  assembly: ContextAssembly,
  signal?: AbortSignal
): Promise<void> => {
  const nextIndexing = async () =>
    (await listIncompleteIngestionRuns()).find((run) =>
      fileIds.includes(run.fileId)
    )
  let run = await nextIndexing()
  if (!run) return
  const event = assembly.startActivity(
    "file-indexing",
    "searching_files",
    ACTIVITY_LABELS.indexingFiles,
    run.fileName
  )
  const deadline = Date.now() + INDEXING_WAIT_MS
  while (run && Date.now() < deadline) {
    await abortableDelay(INDEXING_POLL_MS, signal)
    run = await nextIndexing()
  }
  if (run) logger.warn("Searching files before indexing finished", "useChat")
  assembly.finishActivity(event)
}

/**
 * Files and pages from earlier in the chat are offered, not imposed: a follow-up
 * may be about the last answer instead, which the strict default would refuse.
 */
const earlierSourcesPrompt = (
  sources: "files" | "pages" | "files and pages"
): string => {
  const origin = {
    files: "files attached",
    pages: "pages used",
    "files and pages": "files and pages used"
  }[sources]
  return `The <doc> blocks are passages from ${origin} earlier in this chat. If the message is about those ${sources}, answer from the passages and say so when they lack the answer. Otherwise ignore them.`
}

/** The same for the page open beside the chat, which nobody attached. */
const openPagePrompt = (withEarlierPages: boolean): string =>
  `The <doc> blocks are from the web page open beside this chat${withEarlierPages ? " and from pages used earlier in it" : ""}. If the message is about ${withEarlierPages ? "those pages" : "that page"}, answer from them and say so when they lack the answer. Otherwise ignore them and answer normally.`

/** Whether the file scope comes from earlier messages, not this one or a set. */
const usesChatFiles = (options: BuildRagContextOptions): boolean =>
  !options.files?.length &&
  !options.retrievalPolicy?.knowledgeSetId &&
  Boolean(options.retrievalPolicy?.fileIds.length)

const retrieveFiles = async ({
  options,
  queryForRag,
  classification,
  activeKnowledgeSet,
  assembly
}: {
  options: BuildRagContextOptions
  queryForRag: string
  classification: QueryClassification
  activeKnowledgeSet?: KnowledgeSetRecord
  assembly: ContextAssembly
}): Promise<RagSource[]> => {
  const currentPolicy = await currentRetrievalPolicy(
    options.retrievalPolicy,
    options.signal
  )
  if (
    currentPolicy &&
    (!currentPolicy.ragEnabled || currentPolicy.groundedOnlyMode)
  )
    return []
  const fileIds =
    currentPolicy?.fileIds ??
    (await resolveFileRagScope(options.files, activeKnowledgeSet))
  if (!fileIds || fileIds.length === 0) {
    logger.info("Skipping file RAG: no scoped files selected", "useChat")
    return []
  }

  await waitForIndexing(fileIds, assembly, options.signal)

  const retrievalOverrides = activeKnowledgeSet?.retrieval
  const searchEvent = assembly.startActivity(
    "file-search",
    "searching_files",
    ACTIVITY_LABELS.searchingFiles,
    preview(queryForRag)
  )
  logger.verbose("RAG searching for context", "useChat", {
    scope: "Specific Files",
    suggestedTopK: classification.suggestedTopK,
    suggestedMode: classification.suggestedMode
  })

  const chosenTopK =
    retrievalOverrides?.topK ?? (await knowledgeConfig.getChosenTopK())
  const context = await retrieveContext(queryForRag, fileIds, {
    /** "Summarize that" after an answer must not send every file whole. */
    mode: usesChatFiles(options) ? "similarity" : classification.suggestedMode,
    ...(chosenTopK
      ? { topK: chosenTopK }
      : {
          topK: classification.suggestedTopK,
          passageTokens: classification.suggestedMaxTokens
        }),
    minSimilarity: retrievalOverrides?.minSimilarity,
    minRerankScore: retrievalOverrides?.minRerankScore,
    includeMemory: false,
    fits: (sources) => filesFit(sources, options.files, assembly),
    ...(options.signal ? { signal: options.signal } : {})
  })

  options.signal?.throwIfAborted()
  const afterPolicy = await currentRetrievalPolicy(
    currentPolicy,
    options.signal
  )
  if (
    afterPolicy &&
    (!afterPolicy.ragEnabled || afterPolicy.fileIds.length !== fileIds.length)
  ) {
    assembly.finishActivity(searchEvent, { resultCount: 0 })
    return []
  }
  if (context.documents.length > 0) {
    logger.info("RAG found relevant chunks", "useChat", {
      chunkCount: context.documents.length
    })
  }
  assembly.finishActivity(searchEvent, {
    resultCount: context.documents.length,
    sourceTitles: context.sources.slice(0, 3).map((source) => source.title),
    outputPreview:
      context.documents.length > 0
        ? preview(context.formattedContext)
        : {
            text: ACTIVITY_TEXTS.noMatchingFileChunks.text,
            textKey: ACTIVITY_TEXTS.noMatchingFileChunks.key
          }
  })
  return context.sources
}

const memorySourceTitle = (
  result: Awaited<ReturnType<typeof retrieveContextEnhanced>>[number]
) =>
  result.isMemory
    ? {
        text: ACTIVITY_TEXTS.previousConversation.text,
        textKey: ACTIVITY_TEXTS.previousConversation.key
      }
    : result.document.metadata.title || {
        text: ACTIVITY_TEXTS.memory.text,
        textKey: ACTIVITY_TEXTS.memory.key
      }

const appendMemoryRetrieval = async ({
  options,
  queryForRag,
  assembly
}: {
  options: BuildRagContextOptions
  queryForRag: string
  assembly: ContextAssembly
}): Promise<void> => {
  const policy = await currentRetrievalPolicy(
    options.retrievalPolicy,
    options.signal
  )
  if (
    !(policy?.memoryEnabled ?? options.memoryEnabled) ||
    policy?.groundedOnlyMode ||
    policy?.ragEnabled === false
  )
    return

  const memoryEvent = assembly.startActivity(
    "memory-recall",
    "searching_memory",
    ACTIVITY_LABELS.searchingMemory,
    preview(queryForRag)
  )
  const memoryResults = await retrieveContextEnhanced(queryForRag, {
    type: "chat",
    topK: 4,
    // This chat is already in the prompt; memory is for the other ones.
    excludeSessionId: policy?.sessionId,
    ...(options.signal ? { signal: options.signal } : {})
  })
  options.signal?.throwIfAborted()
  const afterPolicy = await currentRetrievalPolicy(policy, options.signal)
  if (afterPolicy && (!afterPolicy.memoryEnabled || !afterPolicy.ragEnabled)) {
    assembly.finishActivity(memoryEvent, { resultCount: 0 })
    return
  }
  if (memoryResults.length > 0 && assembly.remainingRagBudget > 0) {
    const { sources } = formatEnhancedResults(memoryResults)
    assembly.appendMemory(sources, queryForRag)
  }
  assembly.finishActivity(memoryEvent, {
    resultCount: memoryResults.length,
    sourceTitles: memoryResults.slice(0, 3).map(memorySourceTitle),
    outputPreview:
      memoryResults.length > 0
        ? {
            text: ACTIVITY_TEXTS.recalledPastConversation.text,
            textKey: ACTIVITY_TEXTS.recalledPastConversation.key
          }
        : {
            text: ACTIVITY_TEXTS.noMatchingMemory.text,
            textKey: ACTIVITY_TEXTS.noMatchingMemory.key
          }
  })
}

const runRagPipeline = async (
  options: BuildRagContextOptions,
  assembly: ContextAssembly,
  plan: ReturnType<typeof createContextPlan>,
  maxPageChars: number
): Promise<
  | {
      query: string
      files: RagSource[]
      /** Pages of earlier messages that this prompt quotes. */
      chatPages: PageDocument[]
    }
  | undefined
> => {
  const recentHistory = boundedReformulationHistory(options.messages)
  const classification = classifyQuery(options.rawInput || "", recentHistory)
  logger.verbose("Query classified", "useChat", {
    intent: classification.intent,
    confidence: classification.confidence,
    shouldUseRAG: classification.shouldUseRAG
  })
  const { openPage } = options
  if (!classification.shouldUseRAG && !openPage) {
    logger.info("Skipping RAG for conversational query", "useChat")
    return
  }

  const activeKnowledgeSet = options.retrievalPolicy?.knowledgeSetId
    ? await getKnowledgeSet(options.retrievalPolicy.knowledgeSetId)
    : undefined
  const ragPrompt = activeKnowledgeSet?.ragPrompt?.trim()
  const withChatFiles = usesChatFiles(options)
  if (ragPrompt) assembly.setRagInstruction(ragPrompt)
  else if (withChatFiles && !options.hasTabContext)
    assembly.setRagInstruction(earlierSourcesPrompt("files"))

  const queryForRag = await maybeRewriteQuery({
    rawInput: options.rawInput,
    recentHistory,
    activeKnowledgeSet,
    assembly,
    initialQuery: plan.initialRetrievalQuery,
    invokeModel: createModelInvoker(options)
  })
  const page = {
    options,
    queryForRag,
    classification,
    retrievalOverrides: activeKnowledgeSet?.retrieval,
    assembly
  }
  let chatPages: PageDocument[] = []
  if (options.hasTabContext) {
    await appendPageRetrieval({
      ...page,
      pages: async () => options.tabDocuments,
      fromEarlier: false,
      maxPageChars
    })
  } else {
    const pages = await findChatPages(options)
    /** "Only from the page" is a rule the user set, so it stays strict. */
    const offered = (instruction: string) =>
      options.groundedOnlyMode ? {} : { instruction }
    const share = withChatFiles || (pages && openPage) ? 2 : 1
    if (pages)
      chatPages = await appendPageRetrieval({
        ...page,
        pages,
        fromEarlier: true,
        ...offered(
          openPage
            ? openPagePrompt(true)
            : earlierSourcesPrompt(withChatFiles ? "files and pages" : "pages")
        ),
        maxPageChars: Math.floor(maxPageChars / share)
      })
    if (openPage)
      await appendPageRetrieval({
        ...page,
        pages: async () => [openPage],
        fromEarlier: false,
        unasked: true,
        ...offered(openPagePrompt(chatPages.length > 0)),
        maxPageChars: Math.floor(maxPageChars / share)
      })
    if (!classification.shouldUseRAG) return
  }
  return {
    query: queryForRag,
    chatPages,
    /**
     * The chat's own files are searched even when the model can search for
     * itself. Attached ones go into the prompt anyway, and unsearched they sent
     * their first pages; for earlier ones, small models never ask.
     */
    files:
      plan.injectStoredContext || options.files?.length || withChatFiles
        ? await retrieveFiles({
            options,
            queryForRag,
            classification,
            activeKnowledgeSet,
            assembly
          })
        : []
  }
}

/** Build a RAG-augmented user message body plus telemetry. */
export const buildRagContext = async (
  options: BuildRagContextOptions
): Promise<BuildRagContextResult> => {
  const retrievalPolicy =
    options.retrievalPolicy ?? (await resolveRetrievalPolicy(options))
  options = { ...options, retrievalPolicy }
  const { pageSummary } = options
  /** What the pages take whole, with the markup around their passages. */
  const wholePageChars =
    pageSummary === "whole"
      ? options.tabDocuments.reduce(
          (sum, { content }) => sum + Math.ceil(content.length * 1.5) + 2000,
          0
        )
      : 0
  const plan = createContextPlan({
    rawInput: options.rawInput,
    maxRagContextChars: Math.max(options.maxRagContextChars, wholePageChars),
    groundedOnlyMode: options.groundedOnlyMode,
    retrievalToolsActive: options.retrievalToolsActive,
    /** A page taken whole was already measured against the window. */
    ...(pageSummary === "whole"
      ? {}
      : { maxContextTokens: options.maxContextTokens })
  })
  const assembly = new ContextAssembly(
    plan,
    options.groundedOnlyMode,
    options.onActivityEvent,
    DEFAULT_RAG_PROMPT
  )

  options.signal?.throwIfAborted()
  if (pageSummary && pageSummary !== "whole") {
    assembly.addSummaryPages(options.tabDocuments, pageSummary)
    const result = assembly.finish()
    result.promptContextStats.selection = await captureContextSelection(
      options,
      retrievalPolicy
    )
    return { ...result, retrievalPolicy, pageSummary }
  }
  const reportRetrievalError = (error: unknown) => {
    if (isAbortError(error) || error instanceof PageSearchNeededError)
      throw error
    logger.error("RAG error", "useChat", { error })
    assembly.recordError(error)
    options.toast?.({
      variant: "destructive",
      titleKey: "chat.errors.context_retrieval_warning_title",
      descriptionKey: "chat.errors.context_retrieval_warning_description"
    })
  }

  // A long tab should leave space for each explicitly attached file.
  const attachmentCount = options.groundedOnlyMode
    ? 0
    : (options.files?.filter(
        (file) => file.text || file.pages?.length || file.metadata.fileId
      ).length ?? 0)
  const maxPageChars = Math.min(
    Math.max(options.maxTabContextChars, wholePageChars),
    Math.floor(plan.ragBudget / (attachmentCount + 1))
  )
  let retrieval: Awaited<ReturnType<typeof runRagPipeline>>
  /**
   * Switching off file search leaves pages to their own switch. A page or file
   * this message brings is then added whole below.
   */
  const pagesOnly =
    !retrievalPolicy.ragEnabled &&
    Boolean(retrievalPolicy.sessionId) &&
    !options.hasTabContext &&
    !options.files?.length
  if (retrievalPolicy.ragEnabled || pagesOnly) {
    try {
      retrieval = await runRagPipeline(options, assembly, plan, maxPageChars)
    } catch (error) {
      reportRetrievalError(error)
    }
  }

  if (options.hasTabContext) {
    assembly.appendTabFallback(
      withJoinedCaptions(options.contextText),
      maxPageChars,
      options.tabDocuments.length === 1 ? options.tabDocuments[0] : undefined
    )
  }
  assembly.appendFileContext(options.files, retrieval?.files, retrieval?.query)
  if (retrieval && plan.injectStoredContext) {
    try {
      await appendMemoryRetrieval({
        options,
        queryForRag: retrieval.query,
        assembly
      })
    } catch (error) {
      reportRetrievalError(error)
    }
  }

  const result = assembly.finish()
  result.promptContextStats.selection = await captureContextSelection(
    options,
    retrievalPolicy,
    options.hasTabContext ? undefined : retrieval?.chatPages
  )
  return { ...result, retrievalPolicy }
}
