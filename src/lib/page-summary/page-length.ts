import { textTokens } from "@/lib/prompt-budget"
import { splitCaptions } from "@/lib/transcripts/caption-blocks"

/** A small model keeps hold of about this much at once: some 3,000 words. */
export const WHOLE_PAGE_TOKENS = 5000

export interface PageLength {
  /** Set for a video, from its last caption. */
  minutes?: number
  words: number
}

/** Chinese and Japanese put no spaces between words of about two characters. */
const CJK = /[\u3040-\u30ff\u4e00-\u9fff]/g
const CJK_WORDS = 0.6

/**
 * The length of a page too long for a small model to hold at once, or
 * undefined for one that is not. Said before sending, so nobody finds out from
 * the answer that a page was long.
 */
export const longPageLength = (content: string): PageLength | undefined => {
  if (
    content.length < WHOLE_PAGE_TOKENS ||
    textTokens(content) <= WHOLE_PAGE_TOKENS
  )
    return undefined
  const captions = splitCaptions(content).flatMap((run) => run.captions ?? [])
  const words = Math.round(
    content.split(/\s+/).length + CJK_WORDS * (content.match(CJK)?.length ?? 0)
  )
  const last = captions.at(-1)?.seconds
  return last === undefined
    ? { words }
    : { words, minutes: Math.max(1, Math.round(last / 60)) }
}
