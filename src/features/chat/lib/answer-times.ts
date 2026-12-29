import { parseCaptionLine } from "@/lib/transcripts/caption-blocks"
import { parseTranscriptTimestamp } from "@/lib/transcripts/shared"
import type { ChatMessage } from "@/types"
import { answerSources } from "./answer-sources"

/** The video an answer was read from: a tab and the title it had then. */
export interface AnswerVideo {
  tabId: number
  title: string
}

/** How far back the end of an unlabelled half-minute line can lie. */
const LINE_SECONDS = 30

/**
 * The moment a passage of a transcript starts at. A search may cut one inside
 * a line, which then starts before the first time it names.
 */
export const passageStart = (content: string): number | undefined => {
  const [first, ...rest] = content
    .replace(/^\s*(?:…|\.\.\.)?\s*/, "")
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => parseCaptionLine(line)?.seconds)
  if (first !== undefined) return first
  return rest[0] !== undefined && rest.every((time) => time !== undefined)
    ? Math.max(0, rest[0] - LINE_SECONDS)
    : undefined
}

const hasCaptions = (content: string): boolean =>
  content.split("\n").some((line) => parseCaptionLine(line) !== undefined)

/** Times name one video only when the answer had one transcript to go on. */
export const answerVideo = (
  metrics: ChatMessage["metrics"]
): AnswerVideo | undefined => {
  const videos = answerSources(metrics, "").sources.filter(
    ({ kind, fileId, passages }) =>
      kind === "tab" &&
      fileId !== undefined &&
      /^\d+$/.test(fileId) &&
      passages.some(({ content }) => hasCaptions(content))
  )
  return videos.length === 1
    ? { tabId: Number(videos[0].fileId), title: videos[0].title }
    : undefined
}

export interface AnswerTextPart {
  text: string
  at: number
  /** Set for a time the reader can jump to. */
  seconds?: number
}

const TIME = String.raw`\d{1,3}:\d{2}(?::\d{2})?`

/** `[12:30]` and `[12:30 - 13:00]`; a clock time in a sentence stays text. */
const BRACKETED = new RegExp(
  String.raw`[[(【]${TIME}(?:\s*[-–—,;]\s*${TIME})*[\])】]`,
  "g"
)

export const splitAnswerTimes = (text: string): AnswerTextPart[] => {
  const parts: AnswerTextPart[] = []
  let offset = 0
  for (const match of text.matchAll(BRACKETED)) {
    if (match.index > offset)
      parts.push({ text: text.slice(offset, match.index), at: offset })
    let end: number | undefined
    for (const time of match[0].matchAll(new RegExp(TIME, "g"))) {
      if (end !== undefined)
        parts.push({
          text: match[0].slice(end, time.index),
          at: match.index + end
        })
      parts.push({
        text: time[0],
        at: match.index + time.index,
        seconds: parseTranscriptTimestamp(time[0]) ?? undefined
      })
      end = time.index + time[0].length
    }
    offset = match.index + match[0].length
  }
  if (offset < text.length) parts.push({ text: text.slice(offset), at: offset })
  return parts
}
