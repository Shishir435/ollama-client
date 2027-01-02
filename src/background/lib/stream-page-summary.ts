import {
  flushThinkingDelta,
  makeThinkingParserState,
  splitThinkingDelta
} from "@ollama-client/runtime-core/thinking-stream"
import { isAppError } from "@/lib/error-utils"
import { logger } from "@/lib/logger"
import type { PageBlock, PageSection } from "@/lib/page-summary/page-sections"
import type { PageSummaryPlan } from "@/lib/page-summary/summary-plan"
import {
  directedPrompt,
  notesToFit,
  overviewPrompt,
  SUMMARY_POINTS,
  sectionPrompt
} from "@/lib/page-summary/summary-prompts"
import type { ChatRequest, LLMProvider } from "@/lib/providers/types"
import { parseTranscriptTimestamp } from "@/lib/transcripts/shared"
import type { ChatStreamMessage, RagSource } from "@/types"
import { packProviderRequest } from "./request-budget"
import { terminalChunkPayload } from "./terminal-chunk-payload"

interface StreamPageSummaryOptions {
  provider: LLMProvider
  /** The chat's request; its settings are kept, its messages are not. */
  request: ChatRequest
  systemPrompt: string
  contextWindowTokens: number
  plan: PageSummaryPlan
  onChunk: (chunk: ChatStreamMessage) => void
  onSources: (sources: RagSource[]) => void
  signal: AbortSignal
}

/** Room for a title and its points in any script; a loop ends here. */
const SECTION_OUTPUT_TOKENS = 700
const OVERVIEW_OUTPUT_TOKENS = 400
/** Low, so a small model keeps to the form and to the text. */
const SECTION_TEMPERATURE = 0.2

/** The provider reported a failure or a stop, and the turn has been told. */
class SummaryStopped extends Error {}

const isTooLarge = (error: unknown): boolean =>
  isAppError(error) && error.code === "OLC-CONTEXT-TOO-LARGE"

type Metrics = Record<string, unknown>

const addMetrics = (total: Metrics, next: Metrics | undefined): void => {
  for (const [key, value] of Object.entries(next ?? {}))
    /** A part is meant to be short; only the text itself can be cut off. */
    if (key !== "truncated")
      total[key] =
        typeof value === "number" && typeof total[key] === "number"
          ? total[key] + value
          : value
}

const TIME = String.raw`\d{1,3}:\d{2}(?::\d{2})?`
/** Where a point says it comes from: `[12:30]`, `[12:30 - 13:00]`, `[4, 5]`. */
const REFERENCE = new RegExp(
  String.raw`\s*\*{0,2}[[(【](?:(?:paragraph|para|¶)\s*)?(${TIME}|\d{1,4})(?:\s*[-–—,;&]\s*(?:${TIME}|\d{1,4}))*[\])】]\*{0,2}:?`,
  "giu"
)
const LEADING_REFERENCE = new RegExp(
  String.raw`^(${TIME})(?:\s*[-–—]\s*${TIME})?\s*[:.–—-]?\s+`
)

const blockAt = (
  { timed, blocks }: PageSection,
  reference: string
): PageBlock | undefined => {
  if (!timed) return blocks.find(({ label }) => label === reference)
  const seconds = parseTranscriptTimestamp(reference)
  const last = blocks.at(-1)?.seconds ?? 0
  /** A time from another part was made up. */
  if (seconds === null || seconds > last + 60) return undefined
  return blocks.filter((block) => (block.seconds ?? 0) <= seconds).at(-1)
}

const timeRange = ({ blocks }: PageSection): string =>
  [...new Set([blocks[0]?.label, blocks.at(-1)?.label])].join("–")

/**
 * Turns what a small model writes for one part into the same form every time.
 * The title waits for the first point: alone it says nothing about the part.
 */
export const sectionWriter = (
  section: PageSection,
  points: number,
  cite: (block: PageBlock) => string,
  titles: string[] = []
) => {
  const written = new Set<string>()
  let titled = false
  let title = ""
  const heading = (): string => {
    if (!title) return ""
    const uses = titles.filter((used) => used === title).length
    titles.push(title)
    const text = `### ${title}${uses ? ` (${uses + 1})` : ""}\n\n`
    title = ""
    return text
  }
  return (raw: string): string => {
    const line = raw
      .trim()
      .replace(/^(?:[-*•]\s+|\d{1,2}[.)]\s+)/, "- ")
      .replace(/^- #{1,6}\s+/, "### ")
    const bullet = line.startsWith("- ")
    const body = line
      .replace(/^(?:- |#{1,6}\s*)/, "")
      .replace(/^\*\*(.+?)\*\*$/, "$1")
      .trim()
    if (!body || /^[-*_]{3,}$/.test(line)) return ""
    if (!titled && !bullet) {
      const named = body
        .replace(REFERENCE, "")
        .replace(/^(?:title|part \d+)\s*[:.–—-]\s*/i, "")
        .replace(/\*\*/g, "")
        .trim()
      /** "Here is the summary:" is not a title. */
      if (!named || named.endsWith(":")) return ""
      titled = true
      title = named
      return ""
    }
    if (body.endsWith(":") || written.size >= points) return ""
    const references: PageBlock[] = []
    const note = (reference: string) => {
      const block = blockAt(section, reference)
      if (block && !references.includes(block)) references.push(block)
      return ""
    }
    const text = body
      .replace(LEADING_REFERENCE, (_, reference: string) => note(reference))
      .replace(REFERENCE, (_, reference: string) => note(reference))
      .replace(/^\s*[:–—-]\s*/, "")
      .trim()
    if (!text || written.has(text)) return ""
    written.add(text)
    const [source] = references
    titled = true
    if (!source) return `${heading()}- ${text}\n`
    return section.timed
      ? `${heading()}- [${source.label}] ${text}\n`
      : `${heading()}- ${text} ${cite(source)}\n`
  }
}

/**
 * Sums a long page up part by part, so a small model sees all of it.
 *
 * The parts are shown as they are written and kept as they are: told to merge
 * them, a small model drops the second half. Only the short overview is
 * written from the notes, and it goes above them.
 */
export const streamPageSummary = async ({
  provider,
  request,
  systemPrompt,
  contextWindowTokens,
  plan,
  onChunk,
  onSources,
  signal
}: StreamPageSummaryOptions): Promise<void> => {
  const { sections, style, request: asked } = plan
  const parts = sections.length
  const timed = sections[0]?.timed ?? false
  const metrics: Metrics = {}
  const sources: RagSource[] = []
  const titles: string[] = []

  /** The first of `prompts` that the window has room for. */
  const pack = (
    prompts: string[],
    settings: Partial<ChatRequest>
  ): ChatRequest => {
    let refusal: unknown
    for (const content of prompts)
      try {
        return packProviderRequest(
          provider,
          {
            ...request,
            ...settings,
            tools: undefined,
            messages: [
              { role: "system", content: systemPrompt },
              { role: "user", content }
            ]
          },
          contextWindowTokens
        )
      } catch (error) {
        if (!isTooLarge(error)) throw error
        refusal = error
      }
    throw refusal
  }

  const ask = async (
    prompts: string[],
    settings: Partial<ChatRequest>,
    onText: (text: string) => void
  ): Promise<{ truncated: boolean }> => {
    signal.throwIfAborted()
    const thinking = makeThinkingParserState()
    let stopped = false
    let truncated = false
    const receive = (chunk: ChatStreamMessage) => {
      if (chunk.error || chunk.aborted) {
        stopped = true
        onChunk(chunk)
        return
      }
      if (chunk.done) {
        addMetrics(metrics, chunk.metrics as Metrics | undefined)
        truncated = chunk.metrics?.truncated === true
        const payload = terminalChunkPayload(chunk)
        if (payload) receive(payload)
        return
      }
      const { visible } = splitThinkingDelta(chunk.delta ?? "", thinking)
      if (visible) onText(visible)
    }
    await provider.streamChat(pack(prompts, settings), receive, signal)
    if (stopped) throw new SummaryStopped()
    signal.throwIfAborted()
    const { visible } = flushThinkingDelta(thinking)
    if (visible) onText(visible)
    return { truncated }
  }

  const short = (num_predict: number): Partial<ChatRequest> => ({
    temperature: SECTION_TEMPERATURE,
    think: false,
    reasoningEffort: undefined,
    num_predict
  })

  const writeSection = async (section: PageSection): Promise<string> => {
    const cite = (block: PageBlock): string => {
      const id = `${section.page.id}:${block.label}`
      const known = sources.find((source) => source.id === id)
      if (known) return `[doc-${known.citationId}]`
      const citationId = sources.length + 1
      sources.push({
        id,
        citationId,
        title: section.page.title,
        content: block.text,
        score: 1,
        fileId: section.page.id,
        type: "webpage"
      })
      onSources([...sources])
      return `[doc-${citationId}]`
    }
    let text = ""
    const add = (piece: string) => {
      if (!piece) return
      text += piece
      if (style === "outline") onChunk({ delta: piece })
    }
    /** Fewer of the earlier titles when the window cannot hold them all. */
    const prompts = [titles, titles.slice(-3), []].map((earlier) =>
      sectionPrompt(section, asked, style, earlier)
    )
    const attempt = async (settings: Partial<ChatRequest>): Promise<void> => {
      const write = sectionWriter(
        section,
        SUMMARY_POINTS[style] + 1,
        cite,
        titles
      )
      let line = ""
      await ask(prompts, settings, (piece) => {
        const lines = (line + piece).split("\n")
        line = lines.pop() ?? ""
        for (const complete of lines) add(write(complete))
      })
      add(write(line))
    }
    await attempt(short(SECTION_OUTPUT_TOKENS))
    /** A model that cannot help thinking may spend the whole limit on it. */
    if (!text) await attempt({ temperature: SECTION_TEMPERATURE })
    if (text) add("\n")
    return text
  }

  const writeOverview = async (
    notes: string[],
    complete: boolean
  ): Promise<void> => {
    let overview = ""
    try {
      await ask(
        notes.map((text) => overviewPrompt(text, timed, asked, complete)),
        short(OVERVIEW_OUTPUT_TOKENS),
        (text) => {
          overview += text
        }
      )
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof SummaryStopped) throw error
      /** Every part is already on screen; a missing introduction is no loss. */
      logger.warn("The overview could not be written", "streamPageSummary", {
        error
      })
      return
    }
    const text = overview
      .replace(
        /^\s*(?:#{1,6}[^\n]*\n\s*|\*\*[^*\n]*\*\*\s*\n\s*|(?:here is|here's)[^\n]*:\s*\n\s*)+/i,
        ""
      )
      .trim()
    if (text) onChunk({ prepend: `${text}\n\n` })
  }

  try {
    const notes: string[] = []
    const missed: number[] = []
    const report = (done: number) =>
      onChunk({
        summaryProgress: {
          done,
          parts,
          ...(sections[done]?.timed
            ? { range: timeRange(sections[done]) }
            : {}),
          ...(missed.length ? { missed } : {})
        }
      })
    let page = ""
    const pages = new Set(sections.map((section) => section.page.id)).size
    for (const [done, section] of sections.entries()) {
      report(done)
      if (pages > 1 && section.page.id !== page) {
        page = section.page.id
        const heading = `## ${section.page.title}\n\n`
        notes.push(heading.trim())
        if (style === "outline") onChunk({ delta: heading })
      }
      const note = (await writeSection(section)).trim()
      if (note) notes.push(note)
      else missed.push(done + 1)
    }
    report(parts)
    if (missed.length < parts) {
      const written = notesToFit(notes)
      if (style === "outline") await writeOverview(written, !missed.length)
      else {
        const { truncated } = await ask(
          written.map((text) =>
            directedPrompt(text, timed, asked, !missed.length)
          ),
          { think: request.think, reasoningEffort: request.reasoningEffort },
          (delta) => onChunk({ delta })
        )
        if (truncated) metrics.truncated = true
      }
    }
    onChunk({ done: true, metrics })
  } catch (error) {
    if (!(error instanceof SummaryStopped)) throw error
  }
}
