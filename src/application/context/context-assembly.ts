import type { ContextFileInput } from "@ollama-client/contracts/context"
import {
  ACTIVITY_LABELS,
  type ActivityLabel,
  CONTEXT_CHUNK_LABELS
} from "@/application/context/activity-labels"
import type { SummaryDocument } from "@/lib/page-summary/page-sections"
import type { PageSummaryPlan } from "@/lib/page-summary/summary-plan"
import { textTokens } from "@/lib/prompt-budget"
import type {
  ActivityEvent,
  RagSource,
  RagSources,
  UsedContextChunk
} from "@/types"
import type { ContextPlan } from "./context-plan"
import { remainingRagBudget } from "./context-plan"

export interface PromptContextStats {
  selection?: import("@ollama-client/contracts/context").ContextSelection
  promptInputLength: number
  promptAugmentedLength: number
  tabContextLength: number
  ragContextLength: number
  tabContextTruncated: boolean
  groundedOnlyMode: boolean
  insufficientContext: boolean
  usedContextChunks: UsedContextChunk[]
  activityEvents: ActivityEvent[]
}

export interface ContextAssemblyResult {
  contentWithRAG: string
  ragSources: RagSources | null
  promptContextStats: PromptContextStats
  pageContextAdded: boolean
}

const SEPARATOR = "\n\n---\n\n"
const CITATION_INSTRUCTION = "Cite document evidence as [doc-N].\n\n"

/**
 * Memory is found by likeness and is often about something else. Under the
 * rule for documents, which refuses what they do not answer, a model turned
 * down ordinary questions as soon as a few old chats existed.
 */
const MEMORY_INSTRUCTION =
  "The <memory> blocks are from the user's earlier chats. Use them only if the message is about them. Otherwise ignore them"

/** Enough of a text to tell how many tokens its characters cost. */
const DENSITY_SAMPLE_CHARS = 8000

/** Pack structured evidence first; the receipt describes exactly these accepted bytes. */
const packSources = (
  sources: RagSource[],
  budget: number,
  citationCount: number
) => {
  const accepted: RagSource[] = []
  const blocks: string[] = []
  let remaining = Math.max(0, budget)
  for (const source of sources) {
    const tag =
      source.type === "memory" || source.type === "chat" ? "memory" : "doc"
    if (!source.content) continue
    const citationId = tag === "doc" ? citationCount + 1 : undefined
    const citationInstruction = citationId === 1 ? CITATION_INSTRUCTION : ""
    const citation = citationId ? ` id="doc-${citationId}"` : ""
    const page = source.page ? ` page="${source.page}"` : ""
    const title = source.title.replace(/[&<>"']/g, " ")
    const prefix = `<${tag}${citation} source="${title}"${page}>\n`
    const suffix = `\n</${tag}>`
    const separator = blocks.length ? "\n\n" : ""
    const available =
      remaining -
      prefix.length -
      suffix.length -
      separator.length -
      citationInstruction.length
    if (available <= 0) break
    const content = source.content.slice(0, available)
    const block = `${separator}${citationInstruction}${prefix}${content}${suffix}`
    blocks.push(block)
    citationCount = citationId ?? citationCount
    accepted.push({
      ...source,
      citationId,
      content,
      partial: content.length < source.content.length || source.partial
    })
    remaining -= block.length
    if (content.length < source.content.length) break
  }
  return { text: blocks.join(""), sources: accepted, citationCount }
}

/**
 * Owns deterministic prompt assembly and telemetry for one context build.
 * Environment-facing retrieval stays in the orchestrator; this object is the
 * single mutation boundary for budgets, source receipts, and activity events.
 */
export class ContextAssembly {
  /** Pages, files and memory, in the order they were added. */
  private context = ""
  private tabContextLength = 0
  private ragContextLength = 0
  private tabContextTruncated = false
  private readonly usedContextChunks: UsedContextChunk[] = []
  private readonly activityEvents: ActivityEvent[] = []
  private ragSources: RagSources | null = null
  private pageContextAdded = false
  private ragInstructionAdded = false
  private citationCount = 0
  private pageNote = ""
  private tokensUsed = 0

  constructor(
    private readonly plan: ContextPlan,
    private readonly groundedOnlyMode: boolean,
    private readonly onActivityEvent?: (events: ActivityEvent[]) => void,
    private ragInstruction = ""
  ) {}

  /** What one more block costs beyond its own text. */
  private get separatorSize(): number {
    return this.context || this.plan.userContent ? SEPARATOR.length : 0
  }

  /**
   * Sources first, question last. A local model reuses its reading of a prompt
   * up to the first byte that changed, so a page read once is not read again
   * for a reworded question, and can be read before the question is finished.
   */
  private get contentWithRAG(): string {
    return [this.context, this.plan.userContent].filter(Boolean).join(SEPARATOR)
  }

  get remainingRagBudget(): number {
    return remainingRagBudget(
      this.plan,
      this.ragContextLength + this.tabContextLength
    )
  }

  /**
   * How many characters like these the window still has room for. The limits a
   * user sets count characters, and a Chinese or Hindi one costs several times
   * the tokens of an English one: a page inside the limit overfilled the
   * window, and the question ended in an error.
   */
  private windowChars(texts: string[], share = 1): number {
    const { tokenBudget } = this.plan
    if (!Number.isFinite(tokenBudget)) return Infinity
    let sample = ""
    for (const text of texts) {
      if (sample.length >= DENSITY_SAMPLE_CHARS) break
      sample += text.slice(0, DENSITY_SAMPLE_CHARS - sample.length)
    }
    if (!sample) return Infinity
    const free = Math.max(0, tokenBudget - this.tokensUsed) * share
    return Math.floor((free * sample.length) / textTokens(sample))
  }

  /** Pages get the same part of the window as of the characters. */
  private pageShare(maxChars: number): number {
    const remaining = this.remainingRagBudget
    return Number.isFinite(remaining) && remaining > 0
      ? Math.min(1, maxChars / remaining)
      : 1
  }

  /** Whether these sources would go into the prompt complete, none cut or left out. */
  fits(sources: RagSource[], maxChars = Infinity): boolean {
    const packed = packSources(
      sources,
      Math.min(
        maxChars,
        this.remainingRagBudget,
        this.windowChars(
          sources.map(({ content }) => content),
          this.pageShare(maxChars)
        )
      ) -
        this.pendingRagInstruction.length -
        this.separatorSize,
      this.citationCount
    )
    return (
      packed.sources.length === sources.length &&
      packed.sources.every((source) => !source.partial)
    )
  }

  setRagInstruction(instruction: string): void {
    this.ragInstruction = instruction
  }

  /** Said once, after the instruction and before the pages it explains. */
  setPageNote(note: string): void {
    this.pageNote = note
  }

  /**
   * Records pages that are summed up part by part. Each part gets a prompt of
   * its own, so none of their text joins this one.
   */
  addSummaryPages(
    documents: SummaryDocument[],
    { sections }: PageSummaryPlan
  ): void {
    const event = this.startActivity(
      "page-context",
      "reading_page",
      ACTIVITY_LABELS.readingPageContext
    )
    for (const { id, title, content } of documents) {
      const first = sections.find(({ page }) => page.id === id)?.blocks[0]
      this.tabContextLength += content.length
      this.usedContextChunks.push({
        id,
        fileId: id,
        title,
        excerpt: first
          ? `${first.seconds === undefined ? "" : `${first.label} `}${first.text}`.slice(
              0,
              220
            )
          : content.slice(0, 220),
        score: 1,
        sectionPath: "webpage",
        source: "tab"
      })
    }
    this.pageContextAdded = documents.length > 0
    this.finishActivity(event, {
      sourceTitles: documents.map(({ title }) => title)
    })
  }

  startActivity(
    id: string,
    kind: ActivityEvent["kind"],
    label: ActivityLabel,
    inputPreview?: string
  ): ActivityEvent {
    const event: ActivityEvent = {
      id,
      kind,
      label: label.text,
      labelKey: label.key,
      status: "running",
      startedAt: Date.now(),
      inputPreview
    }
    this.upsertActivity(event)
    return event
  }

  finishActivity(
    event: ActivityEvent,
    updates: Partial<ActivityEvent> = {}
  ): void {
    this.upsertActivity({
      ...event,
      ...updates,
      status: updates.status ?? "done",
      finishedAt: Date.now()
    })
  }

  recordError(error: unknown): void {
    const now = Date.now()
    this.upsertActivity({
      id: "rag-error",
      kind: "searching_memory",
      label: ACTIVITY_LABELS.searchingContext.text,
      labelKey: ACTIVITY_LABELS.searchingContext.key,
      status: "error",
      startedAt: now,
      finishedAt: now,
      error: error instanceof Error ? error.message : "Context search failed"
    })
  }

  appendPageContext(
    sources: RagSource[],
    query: string,
    maxChars: number
  ): RagSource[] {
    const packed = this.appendSources(
      sources,
      Math.min(maxChars, this.remainingRagBudget),
      "tab",
      { share: this.pageShare(maxChars) }
    )
    this.tabContextTruncated ||=
      packed.some((source) => source.partial) || packed.length < sources.length
    if (packed.length) {
      this.mergeSources(packed, query)
      this.addUsedChunks(packed, () => "tab")
      this.pageContextAdded = true
    }
    return packed
  }

  appendStoredContext(
    sources: RagSource[],
    query: string,
    sourceFor: (source: RagSource) => UsedContextChunk["source"]
  ): void {
    const packed = this.appendSources(
      sources,
      this.remainingRagBudget,
      "stored"
    )
    if (packed.length) {
      this.mergeSources(packed, query)
      this.addUsedChunks(packed, sourceFor)
    }
  }

  /** Passages of other chats, under a rule of their own. */
  appendMemory(sources: RagSource[], query: string): void {
    const packed = this.appendSources(
      sources,
      this.remainingRagBudget,
      "stored",
      {
        ownInstruction: `${MEMORY_INSTRUCTION}${this.context ? "." : " and answer normally."}\n\n`
      }
    )
    if (packed.length) {
      this.mergeSources(packed, query)
      this.addUsedChunks(packed, () => "memory")
    }
  }

  /** `page` names the text when all of it is from one page. */
  appendTabFallback(
    contextText: string,
    maxChars: number,
    page?: { id: string; title: string }
  ): void {
    if (this.pageContextAdded) return
    const available = Math.max(
      0,
      Math.min(
        maxChars,
        this.remainingRagBudget,
        this.windowChars([contextText], this.pageShare(maxChars))
      ) - this.separatorSize
    )
    const text = contextText.slice(0, available)
    if (!text) return
    this.tabContextLength += text.length + this.separatorSize
    this.appendPlainContext(text)
    this.tabContextTruncated ||= text.length < contextText.length
    this.pageContextAdded = true
    this.usedContextChunks.push({
      id: "tab-fallback",
      ...(page
        ? { title: page.title, fileId: page.id }
        : {
            title: CONTEXT_CHUNK_LABELS.selectedTabContext.text,
            titleKey: CONTEXT_CHUNK_LABELS.selectedTabContext.key
          }),
      excerpt: text.slice(0, 220),
      partial: text.length < contextText.length,
      score: 0.5,
      sectionPath: "fallback-full-context",
      source: "tab"
    })
  }

  appendFileContext(
    files: ContextFileInput[] | undefined,
    retrieved: RagSource[] = [],
    query = this.plan.initialRetrievalQuery
  ): void {
    if (this.groundedOnlyMode) return

    const remaining = new Map<string, RagSource[]>()
    for (const source of retrieved) {
      if (!source.fileId) continue
      const matches = remaining.get(source.fileId) ?? []
      matches.push(source)
      remaining.set(source.fileId, matches)
    }

    const seen = new Set<string>()
    const attachments = (files ?? []).filter((file) => {
      const id = file.metadata.fileId
      if (id && seen.has(id)) return false
      if (id) seen.add(id)
      return Boolean(
        file.text || file.pages?.length || (id && remaining.has(id))
      )
    })
    const appendAttachment = (index: number, shares: number) => {
      const file = attachments[index]
      const { fileId, fileName } = file.metadata
      const matches = fileId ? (remaining.get(fileId) ?? []) : []
      const overhead =
        this.pendingRagInstruction.length +
        (this.citationCount === 0 ? CITATION_INSTRUCTION.length : 0)
      const budget = Math.min(
        this.remainingRagBudget,
        overhead + Math.floor((this.remainingRagBudget - overhead) / shares)
      )
      const share = 1 / shares
      const packed = this.appendSources(matches, budget, "stored", { share })
      const baseSource = {
        id: fileId ?? `attached-${index}`,
        fileId,
        title: fileName,
        score: 1,
        source: "file",
        type: "file"
      }
      const pages = file.pages?.filter((page) => page.text.trim())
      const accepted = packed.length
        ? packed
        : this.appendSources(
            pages?.length
              ? pages.map((page) => ({
                  ...baseSource,
                  content: page.text,
                  page: page.pageNumber
                }))
              : [{ ...baseSource, content: file.text }],
            budget,
            "stored",
            { share }
          )
      if (accepted.length) {
        this.mergeSources(accepted, query)
        this.addUsedChunks(accepted, () => "file")
      }
      return accepted.length > 0
    }

    // A long title can exceed its fair share before even one character fits.
    // Retry skipped files after shorter attachments have released their shares.
    const skipped: number[] = []
    for (const index of attachments.keys()) {
      if (!appendAttachment(index, attachments.length - index))
        skipped.push(index)
    }
    for (const index of skipped) appendAttachment(index, 1)

    this.appendStoredContext(
      retrieved.filter((source) => !source.fileId || !seen.has(source.fileId)),
      query,
      (source) => source.source
    )
  }

  finish(): ContextAssemblyResult {
    const insufficientContext =
      this.groundedOnlyMode && this.tabContextLength === 0
    const contentWithRAG =
      this.groundedOnlyMode && !insufficientContext
        ? `You must answer only from the supplied selected-page context. If context is insufficient, respond with: "Insufficient page context."\n\n${this.contentWithRAG}`
        : this.contentWithRAG

    return {
      contentWithRAG,
      ragSources: this.ragSources,
      promptContextStats: {
        promptInputLength: this.plan.userContent.length,
        promptAugmentedLength: contentWithRAG.length,
        tabContextLength: this.tabContextLength,
        ragContextLength: this.ragContextLength,
        tabContextTruncated: this.tabContextTruncated,
        groundedOnlyMode: this.groundedOnlyMode,
        insufficientContext,
        usedContextChunks: this.usedContextChunks,
        activityEvents: this.activityEvents
      },
      pageContextAdded: this.pageContextAdded
    }
  }

  private get pendingRagInstruction(): string {
    const instruction = this.ragInstructionAdded
      ? ""
      : [this.ragInstruction, this.pageNote].filter(Boolean).join("\n")
    return instruction && `${instruction}\n\n`
  }

  private appendSources(
    sources: RagSource[],
    budget: number,
    kind: "tab" | "stored",
    {
      ownInstruction,
      share
    }: {
      /** Said in place of the rule for documents, which stays pending. */
      ownInstruction?: string
      /** The part of the free window these sources may take. */
      share?: number
    } = {}
  ): RagSource[] {
    if (!sources.some((source) => source.content)) return []
    const instruction = ownInstruction ?? this.pendingRagInstruction
    const { separatorSize } = this
    const packed = packSources(
      sources,
      Math.min(
        budget,
        this.windowChars(
          sources.map(({ content }) => content),
          share
        )
      ) -
        instruction.length -
        separatorSize,
      this.citationCount
    )
    if (!packed.sources.length) return []
    this.citationCount = packed.citationCount
    const block = instruction + packed.text
    if (kind === "tab") this.tabContextLength += block.length + separatorSize
    else this.ragContextLength += block.length + separatorSize
    if (ownInstruction === undefined) this.ragInstructionAdded = true
    this.appendPlainContext(block)
    return packed.sources
  }

  private appendPlainContext(context: string): void {
    if (Number.isFinite(this.plan.tokenBudget))
      this.tokensUsed += textTokens(context)
    this.context = this.context
      ? `${this.context}${SEPARATOR}${context}`
      : context
  }

  private mergeSources(sources: RagSource[], query: string): void {
    this.ragSources = {
      sources: [...(this.ragSources?.sources || []), ...sources],
      query
    }
  }

  private addUsedChunks(
    sources: RagSource[],
    sourceFor: (source: RagSource) => UsedContextChunk["source"]
  ): void {
    for (const source of sources) {
      this.usedContextChunks.push({
        id: source.id,
        title: source.title,
        excerpt: source.content.slice(0, 220),
        score: source.score,
        sectionPath: source.source || source.type,
        source: sourceFor(source),
        chunkIndex: source.chunkIndex,
        fileId: source.fileId,
        citationId: source.citationId,
        page: source.page,
        partial: source.partial
      })
    }
  }

  private upsertActivity(event: ActivityEvent): void {
    const index = this.activityEvents.findIndex((item) => item.id === event.id)
    if (index >= 0) this.activityEvents[index] = event
    else this.activityEvents.push(event)
    this.onActivityEvent?.([...this.activityEvents])
  }
}
