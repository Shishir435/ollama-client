import { textTokens } from "@/lib/prompt-budget"
import { joinCaptions, splitCaptions } from "@/lib/transcripts/caption-blocks"
import { formatTranscriptTimestamp } from "@/lib/transcripts/shared"

export interface SummaryDocument {
  id: string
  title: string
  content: string
}

/** A passage the model can point at: a paragraph, or half a minute of speech. */
export interface PageBlock {
  /** `12` for a paragraph, `12:30` for a moment. */
  label: string
  text: string
  seconds?: number
}

export interface PageSection {
  page: { id: string; title: string }
  timed: boolean
  blocks: PageBlock[]
}

/** About ten minutes of speech, or six minutes of reading. */
const SECTION_CHARS = 9000
/** Past this, parts grow longer rather than more numerous. */
const MAX_SECTIONS = 12
const MIN_PARAGRAPH_CHARS = 300
const MAX_PARAGRAPH_CHARS = 1200
/** What a transcript page says before its captions: title, channel, counts. */
const MAX_LEAD_CHARS = 1500

const HEADING = /^#{1,6}\s/
/** Lists of sources and links at the end of an article, by their headings. */
const REFERENCES = new RegExp(
  `^#{1,6}\\s+(?:${[
    "references(?: and notes)?|notes(?: and references)?|footnotes|citations",
    "bibliography|works cited|further reading|external links|see also",
    "einzelnachweise|weblinks|literatur|siehe auch|anmerkungen",
    "referencias|enlaces externos|véase también|bibliografía|notas",
    "références|liens externes|voir aussi|notes et références|bibliographie",
    "bibliografia|collegamenti esterni|voci correlate|altri progetti",
    "примечания|литература|ссылки|см\\. также",
    "脚注|出典|参考文献|外部リンク|関連項目|外部链接|外部連結|参见|參見|注释|註釋",
    "सन्दर्भ|संदर्भ|बाहरी कड़ियाँ|इन्हें भी देखें"
  ].join("|")})[\\s:：]*$`,
  "iu"
)
/** The arrow back from a footnote to the text it belongs to. */
const FOOTNOTE = /↩|^\^\s/
/** One Chinese or Japanese character says about as much as three letters. */
const DENSE = /[\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff]/g

export const readingLength = (text: string): number =>
  text.length + 2 * (text.match(DENSE)?.length ?? 0)

const splitLong = (paragraph: string): string[] => {
  if (paragraph.length <= MAX_PARAGRAPH_CHARS) return [paragraph]
  const parts: string[] = []
  let part = ""
  for (const sentence of paragraph.match(
    /[^.!?。！？।]+(?:[.!?。！？।]+\s*|$)/g
  ) ?? [paragraph])
    for (let at = 0; at < sentence.length; at += MAX_PARAGRAPH_CHARS) {
      const piece = sentence.slice(at, at + MAX_PARAGRAPH_CHARS)
      if (part && part.length + piece.length > MAX_PARAGRAPH_CHARS) {
        parts.push(part.trim())
        part = ""
      }
      part += piece
    }
  if (part.trim()) parts.push(part.trim())
  return parts
}

/** Halves a text near its middle, at a sentence or a space, until it fits. */
const splitToFit = (text: string, maxTokens: number): string[] => {
  if (text.length < 3 || textTokens(text) <= maxTokens) return [text]
  const middle = Math.floor(text.length / 2)
  let cut = 0
  for (const boundary of [/[.!?。！？।]+\s*/g, /\s+/g]) {
    for (const match of text.matchAll(boundary)) {
      const end = match.index + match[0].length
      if (Math.abs(end - middle) < Math.abs(cut - middle)) cut = end
    }
    if (Math.abs(cut - middle) < middle / 2) break
    cut = 0
  }
  /** Without either, anywhere but inside a character. */
  cut ||= /[\udc00-\udfff]/.test(text[middle]) ? middle + 1 : middle
  return [text.slice(0, cut), text.slice(cut)].flatMap((half) =>
    splitToFit(half.trim(), maxTokens)
  )
}

/** Short lines join their neighbours; a heading opens the text it names. */
const paragraphs = (text: string): string[] => {
  const joined: string[] = []
  let current = ""
  for (const line of text.split(/\n+/).map((line) => line.trim())) {
    if (!line) continue
    if (
      current &&
      (HEADING.test(line) || current.length >= MIN_PARAGRAPH_CHARS)
    ) {
      joined.push(current)
      current = ""
    }
    current += current ? `\n${line}` : line
  }
  if (current) joined.push(current)
  return joined.flatMap(splitLong)
}

/**
 * Lists of references at the end sum up to nothing, and can be a third of an
 * article. One in the middle stays, with whatever comes after it.
 */
const withoutReferences = (text: string): string => {
  const lines = text.split("\n")
  let end = lines.length
  let level = 0
  for (const [at, line] of lines.entries()) {
    const marks = /^(#{1,6})\s/.exec(line)?.[1].length
    if (!marks || (level && marks > level)) continue
    if (!REFERENCES.test(line.trim())) {
      end = lines.length
      level = 0
    } else if (!level) {
      end = at
      level = marks
    }
  }
  const kept = lines
    .slice(0, end)
    .filter((line) => !FOOTNOTE.test(line))
    .join("\n")
  /** Unless that is most of what the page has. */
  return kept.length >= text.length / 3 ? kept : text
}

type Run = Pick<PageSection, "timed" | "blocks">

/** What a block's label adds to its text. */
const LABEL_TOKENS = 8

const pageRuns = (content: string, maxTokens: number): Run[] => {
  const fit = (text: string) => splitToFit(text, maxTokens - LABEL_TOKENS)
  const runs = splitCaptions(content)
  let count = 0
  return runs.flatMap((run, index): Run[] => {
    if (run.captions)
      return [
        {
          timed: true,
          blocks: joinCaptions(run.captions).flatMap(({ seconds, text }) =>
            fit(text).map((text) => ({
              label: formatTranscriptTimestamp(seconds * 1000),
              text,
              seconds
            }))
          )
        }
      ]
    /** The title travels with every part; the like count helps nobody. */
    if (index === 0 && runs.length > 1 && run.text.length <= MAX_LEAD_CHARS)
      return []
    if (runs.length > 1 && run.text.trim().length < MIN_PARAGRAPH_CHARS)
      return []
    const blocks = paragraphs(withoutReferences(run.text))
      .flatMap(fit)
      .map((text) => ({ label: String(++count), text }))
    return blocks.length ? [{ timed: false, blocks }] : []
  })
}

const blockTokens = ({ label, text }: PageBlock): number =>
  textTokens(label) + textTokens(text) + 4

/** Equal parts, moved to a heading when one is near. */
const splitRun = (
  { timed, blocks }: Run,
  sectionChars: number,
  maxTokens: number
): Run[] => {
  const total = blocks.reduce((sum, { text }) => sum + readingLength(text), 0)
  let left = total
  let parts = Math.max(1, Math.round(total / sectionChars))
  const sections: Run[] = []
  let current: PageBlock[] = []
  let length = 0
  let tokens = 0
  for (const block of blocks) {
    const size = readingLength(block.text)
    const cost = blockTokens(block)
    const target = left / parts
    const full =
      length >= target * (HEADING.test(block.text) ? 0.7 : 1) - size / 2
    if (current.length && ((parts > 1 && full) || tokens + cost > maxTokens)) {
      sections.push({ timed, blocks: current })
      left -= length
      parts = Math.max(1, parts - 1, Math.round(left / sectionChars))
      current = []
      length = 0
      tokens = 0
    }
    current.push(block)
    length += size
    tokens += cost
  }
  if (current.length) sections.push({ timed, blocks: current })
  return sections
}

/**
 * Cuts pages into parts a small model can read one at a time, in order and
 * with nothing left out. `maxTokens` is the room one part has in a prompt.
 */
export const splitPages = (
  documents: SummaryDocument[],
  maxTokens = Infinity
): PageSection[] => {
  const pages = documents.map(({ id, title, content }) => ({
    page: { id, title },
    runs: pageRuns(content, maxTokens)
  }))
  const total = pages.reduce(
    (sum, { runs }) =>
      sum +
      runs.reduce(
        (runSum, { blocks }) =>
          blocks.reduce((n, { text }) => n + readingLength(text), runSum),
        0
      ),
    0
  )
  const sectionChars = Math.max(SECTION_CHARS, total / MAX_SECTIONS)
  return pages.flatMap(({ page, runs }) =>
    runs.flatMap((run) =>
      splitRun(run, sectionChars, maxTokens).map((section) => ({
        page,
        ...section
      }))
    )
  )
}
