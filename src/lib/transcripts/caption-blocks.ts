import { formatTranscriptTimestamp, parseTranscriptTimestamp } from "./shared"

export interface CaptionLine {
  seconds: number
  text: string
}

/** Fewer timed lines than this are a schedule or a list, not a transcript. */
const MIN_CAPTIONS = 8
const BLOCK_SECONDS = 30
/** A block without a pause in its times still has to end somewhere. */
const MAX_BLOCK_CHARS = 1500

const TIMED_LINE = /^\[?(\d{1,3}:\d{2}(?::\d{2})?)\]?[ \t]+(\S.*)$/

export const parseCaptionLine = (line: string): CaptionLine | undefined => {
  const match = TIMED_LINE.exec(line.trim())
  const seconds = match ? parseTranscriptTimestamp(match[1]) : null
  return match && seconds !== null ? { seconds, text: match[2] } : undefined
}

/** Joins captions into passages of about half a minute, each with its start. */
export const joinCaptions = (captions: CaptionLine[]): CaptionLine[] => {
  const blocks: CaptionLine[] = []
  for (const { seconds, text } of captions) {
    const block = blocks.at(-1)
    if (
      block &&
      seconds - block.seconds < BLOCK_SECONDS &&
      block.text.length + text.length < MAX_BLOCK_CHARS
    )
      block.text += ` ${text}`
    else blocks.push({ seconds, text })
  }
  return blocks
}

export type TextRun =
  | { captions: CaptionLine[]; text?: undefined }
  | { text: string; captions?: undefined }

/**
 * Tells a page's captions from its other text. Times have to run forward:
 * lines that merely begin with a clock time are not captions.
 */
export const splitCaptions = (content: string): TextRun[] => {
  const runs: TextRun[] = []
  let captions: CaptionLine[] = []
  let lines: string[] = []
  let captionLines: string[] = []
  const endCaptions = () => {
    if (captions.length >= MIN_CAPTIONS) {
      const text = lines.join("\n")
      if (text.trim()) runs.push({ text })
      runs.push({ captions })
      lines = []
    } else lines.push(...captionLines)
    captions = []
    captionLines = []
  }
  for (const line of content.split("\n")) {
    const caption = parseCaptionLine(line)
    if (!caption) {
      /** A blank line between captions does not end them. */
      if (captions.length && !line.trim()) {
        captionLines.push(line)
        continue
      }
      endCaptions()
      lines.push(line)
      continue
    }
    if (caption.seconds < (captions.at(-1)?.seconds ?? 0)) endCaptions()
    captions.push(caption)
    captionLines.push(line)
  }
  endCaptions()
  const text = lines.join("\n")
  if (text.trim()) runs.push({ text })
  return runs
}

const captionText = ({ seconds, text }: CaptionLine): string =>
  `${formatTranscriptTimestamp(seconds * 1000)} ${text}`

/**
 * A page's text as a model reads it: a time on every caption line costs about
 * a third more tokens and splits sentences. Text without captions is returned
 * as it is.
 */
export const withJoinedCaptions = (content: string): string => {
  const runs = splitCaptions(content)
  return runs.some((run) => run.captions)
    ? runs
        .map((run) =>
          run.captions
            ? joinCaptions(run.captions).map(captionText).join("\n")
            : run.text
        )
        .join("\n")
    : content
}
