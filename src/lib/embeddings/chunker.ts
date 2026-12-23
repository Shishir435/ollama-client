import type { ChunkingStrategy } from "@/lib/constants"
import { createAppError } from "@/lib/error-utils"

export interface ChunkOptions {
  chunkSize: number
  chunkOverlap: number
  strategy: ChunkingStrategy
}

export interface TextChunk {
  text: string
  index: number
  startPos: number
  endPos: number
}

export interface ChunkDocument {
  pageContent: string
  metadata: Record<string, unknown>
}

const LATIN_CHARS_PER_TOKEN = 4
const OTHER_CHARS_PER_TOKEN = 2
/** Han, kana and Hangul carry about a token each. */
const CJK =
  /[\u1100-\u11ff\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\uf900-\ufaff]/g
/** Letters outside Latin and CJK: Cyrillic, Greek, Arabic, Devanagari and so on. */
const OTHER_SCRIPT = /[\u0370-\u10ff\u1200-\u1dff]/g

const countMatches = (text: string, pattern: RegExp): number =>
  text.match(pattern)?.length ?? 0

/**
 * Estimate tokens from the script, not only the length. Four characters per
 * token holds for English; the same rule let a Hindi passage reach 1,900 model
 * tokens where 500 were asked for, which blurred its embedding.
 */
export function estimateTokens(text: string): number {
  const cjk = countMatches(text, CJK)
  const other = countMatches(text, OTHER_SCRIPT)
  return Math.ceil(
    (text.length - cjk - other) / LATIN_CHARS_PER_TOKEN +
      other / OTHER_CHARS_PER_TOKEN +
      cjk
  )
}

/** Characters that make up this many tokens in text written like `sample`. */
function tokensToChars(tokens: number, sample: string): number {
  const estimated = estimateTokens(sample)
  const charsPerToken = estimated
    ? Math.min(LATIN_CHARS_PER_TOKEN, sample.length / estimated)
    : LATIN_CHARS_PER_TOKEN
  return Math.max(tokens > 0 ? 1 : 0, Math.floor(tokens * charsPerToken))
}

/** Longer than most words; past this the text has no spaces to cut at. */
const MAX_WORD_CHARS = 40

/**
 * The last `length` characters, less a word cut in half at the start. Text
 * without spaces, such as Chinese, is cut where it falls.
 */
const tail = (text: string, length: number): string => {
  /** `slice(-0)` returns the whole string, so zero needs its own case. */
  if (length <= 0) return ""
  if (length >= text.length) return text
  const cut = text.slice(-length)
  if (/\s/.test(text[text.length - length - 1])) return cut
  const space = cut.search(/\s/)
  return space >= 0 && space < MAX_WORD_CHARS
    ? cut.slice(space).trimStart()
    : cut.replace(/^[\udc00-\udfff]/, "")
}

function fixedSizeChunking(
  text: string,
  chunkSize: number,
  chunkOverlap: number
): TextChunk[] {
  const charSize = tokensToChars(chunkSize, text)
  const charOverlap = tokensToChars(chunkOverlap, text)
  const chunks: TextChunk[] = []

  let start = 0
  let index = 0

  while (start < text.length) {
    const end = Math.min(start + charSize, text.length)
    const chunkText = text.slice(start, end)

    chunks.push({
      text: chunkText,
      index,
      startPos: start,
      endPos: end
    })

    start = end - charOverlap
    if (start <= chunks[chunks.length - 1].startPos && end >= text.length) break
    index++
  }

  return chunks
}

function semanticChunking(
  text: string,
  chunkSize: number,
  chunkOverlap: number
): TextChunk[] {
  const charOverlap = tokensToChars(chunkOverlap, text)
  const chunks: TextChunk[] = []
  const paragraphs = text.split(/\n\n+/).filter((p) => p.trim().length > 0)

  let currentChunk = ""
  let currentStartPos = 0
  let index = 0

  for (const paragraph of paragraphs) {
    const potentialChunk = currentChunk
      ? `${currentChunk}\n\n${paragraph}`
      : paragraph

    if (estimateTokens(potentialChunk) > chunkSize && currentChunk) {
      const endPos = currentStartPos + currentChunk.length
      chunks.push({
        text: currentChunk,
        index,
        startPos: currentStartPos,
        endPos
      })

      const overlapText = tail(currentChunk, charOverlap)
      currentChunk = overlapText ? `${overlapText}\n\n${paragraph}` : paragraph
      currentStartPos = endPos - overlapText.length
      index++
    } else {
      currentChunk = potentialChunk
    }
  }

  if (currentChunk) {
    chunks.push({
      text: currentChunk,
      index,
      startPos: currentStartPos,
      endPos: currentStartPos + currentChunk.length
    })
  }

  return chunks
}

/**
 * Split after sentence punctuation, keeping it and the space that follows so
 * the pieces join back into the original text. Chinese and Japanese put no
 * space after a full stop; Hindi ends sentences with a danda.
 */
const splitSentences = (paragraph: string): string[] =>
  paragraph
    .split(/(?<=[.!?।॥])(?=\s)|(?<=[。！？])(?![。！？])/u)
    .filter((sentence) => sentence.trim())

/** Cut text that has no sentence break, such as a log or a table row, at spaces. */
const splitLongSentence = (sentence: string, chunkSize: number): string[] => {
  if (estimateTokens(sentence) <= chunkSize) return [sentence]
  const size = tokensToChars(chunkSize, sentence)
  const pieces: string[] = []
  let start = 0
  while (start < sentence.length) {
    let end = Math.min(start + size, sentence.length)
    if (end < sentence.length) {
      const space = sentence.lastIndexOf(" ", end)
      if (space > start + size / 2) end = space
      else if (/[\ud800-\udbff]/.test(sentence[end - 1])) end += 1
    }
    pieces.push(sentence.slice(start, end))
    start = end
  }
  return pieces
}

const appendOversizedParagraph = ({
  paragraph,
  chunkSize,
  charOverlap,
  chunks,
  index,
  startPos
}: {
  paragraph: string
  chunkSize: number
  charOverlap: number
  chunks: TextChunk[]
  index: number
  startPos: number
}): { index: number; startPos: number } => {
  let sentenceChunk = ""
  let sentenceStartPos = startPos
  let nextIndex = index

  const sentences = splitSentences(paragraph).flatMap((sentence) =>
    splitLongSentence(sentence, chunkSize)
  )
  for (const sentence of sentences) {
    const potentialChunk = `${sentenceChunk}${sentence}`

    if (estimateTokens(potentialChunk) > chunkSize && sentenceChunk) {
      const endPos = sentenceStartPos + sentenceChunk.length
      chunks.push({
        text: sentenceChunk,
        index: nextIndex,
        startPos: sentenceStartPos,
        endPos
      })
      const overlapText = tail(sentenceChunk, charOverlap)
      sentenceChunk = `${overlapText}${sentence}`.trimStart()
      sentenceStartPos = endPos - overlapText.length
      nextIndex++
    } else {
      sentenceChunk = potentialChunk
    }
  }

  if (!sentenceChunk) return { index: nextIndex, startPos: sentenceStartPos }

  const endPos = sentenceStartPos + sentenceChunk.length
  chunks.push({
    text: sentenceChunk,
    index: nextIndex,
    startPos: sentenceStartPos,
    endPos
  })
  return { index: nextIndex + 1, startPos: endPos }
}

function hybridChunking(
  text: string,
  chunkSize: number,
  chunkOverlap: number
): TextChunk[] {
  const charOverlap = tokensToChars(chunkOverlap, text)
  const chunks: TextChunk[] = []
  const paragraphs = text.split(/\n\n+/).filter((p) => p.trim().length > 0)

  let currentChunk = ""
  let currentStartPos = 0
  let index = 0

  for (const paragraph of paragraphs) {
    if (estimateTokens(paragraph) > chunkSize) {
      if (currentChunk) {
        const endPos = currentStartPos + currentChunk.length
        chunks.push({
          text: currentChunk,
          index,
          startPos: currentStartPos,
          endPos
        })
        index++
        currentChunk = ""
      }

      const oversized = appendOversizedParagraph({
        paragraph,
        chunkSize,
        charOverlap,
        chunks,
        index,
        startPos: currentStartPos
      })
      index = oversized.index
      currentStartPos = oversized.startPos
      continue
    }

    const potentialChunk = currentChunk
      ? `${currentChunk}\n\n${paragraph}`
      : paragraph

    if (estimateTokens(potentialChunk) > chunkSize && currentChunk) {
      const endPos = currentStartPos + currentChunk.length
      chunks.push({
        text: currentChunk,
        index,
        startPos: currentStartPos,
        endPos
      })

      const overlapText = tail(currentChunk, charOverlap)
      currentChunk = overlapText ? `${overlapText}\n\n${paragraph}` : paragraph
      currentStartPos = endPos - overlapText.length
      index++
    } else {
      currentChunk = potentialChunk
    }
  }

  if (currentChunk) {
    chunks.push({
      text: currentChunk,
      index,
      startPos: currentStartPos,
      endPos: currentStartPos + currentChunk.length
    })
  }

  return chunks
}

function markdownChunking(
  text: string,
  chunkSize: number,
  chunkOverlap: number
): TextChunk[] {
  const charOverlap = tokensToChars(chunkOverlap, text)
  const chunks: TextChunk[] = []
  const codeBlocks: string[] = []
  const textWithPlaceholders = text.replace(/```[\s\S]*?```/g, (match) => {
    codeBlocks.push(match)
    return `__CODE_BLOCK_${codeBlocks.length - 1}__`
  })

  const sections = textWithPlaceholders.split(/^(#{1,6}\s+.+)$/m)
  let currentChunk = ""
  let currentStartPos = 0
  let index = 0

  for (const rawSection of sections) {
    if (!rawSection.trim()) continue
    const section = rawSection.replace(
      /__CODE_BLOCK_(\d+)__/g,
      (_, id) => codeBlocks[parseInt(id, 10)]
    )

    if (estimateTokens(section) > chunkSize) {
      if (currentChunk) {
        chunks.push({
          text: currentChunk,
          index,
          startPos: currentStartPos,
          endPos: currentStartPos + currentChunk.length
        })
        index++
        currentChunk = ""
        currentStartPos += chunks[chunks.length - 1].text.length
      }

      const subChunks = hybridChunking(section, chunkSize, chunkOverlap)
      for (const subChunk of subChunks) {
        chunks.push({
          ...subChunk,
          index,
          startPos: currentStartPos + subChunk.startPos
        })
        index++
      }
      currentStartPos += section.length
      continue
    }

    const potentialChunk = currentChunk
      ? `${currentChunk}\n${section}`
      : section

    if (estimateTokens(potentialChunk) > chunkSize && currentChunk) {
      chunks.push({
        text: currentChunk,
        index,
        startPos: currentStartPos,
        endPos: currentStartPos + currentChunk.length
      })

      const overlapText = tail(currentChunk, charOverlap)
      currentChunk = overlapText ? `${overlapText}\n${section}` : section
      currentStartPos +=
        chunks[chunks.length - 1].text.length - overlapText.length
      index++
    } else {
      currentChunk = potentialChunk
    }
  }

  if (currentChunk) {
    chunks.push({
      text: currentChunk,
      index,
      startPos: currentStartPos,
      endPos: currentStartPos + currentChunk.length
    })
  }

  return chunks
}

export function chunkText(text: string, options: ChunkOptions): TextChunk[] {
  const { strategy, chunkSize, chunkOverlap } = options

  if (chunkSize <= 0) {
    throw createAppError("Chunk size must be positive", { kind: "validation" })
  }
  if (chunkOverlap < 0 || chunkOverlap >= chunkSize) {
    throw createAppError("Overlap must be between 0 and chunk size", {
      kind: "validation"
    })
  }
  if (!text || text.trim().length === 0) return []
  if (estimateTokens(text) <= chunkSize) {
    return [{ text, index: 0, startPos: 0, endPos: text.length }]
  }

  switch (strategy) {
    case "fixed":
      return fixedSizeChunking(text, chunkSize, chunkOverlap)
    case "semantic":
      return semanticChunking(text, chunkSize, chunkOverlap)
    case "hybrid":
      return hybridChunking(text, chunkSize, chunkOverlap)
    case "markdown":
      return markdownChunking(text, chunkSize, chunkOverlap)
    default:
      return hybridChunking(text, chunkSize, chunkOverlap)
  }
}

export async function chunkTextAsync(
  text: string,
  options: ChunkOptions
): Promise<TextChunk[]> {
  await new Promise((resolve) => setTimeout(resolve, 0))
  return chunkText(text, options)
}

export async function chunkDocuments(
  documents: ChunkDocument[],
  options: ChunkOptions
): Promise<ChunkDocument[]> {
  const chunked: ChunkDocument[] = []

  for (const document of documents) {
    const chunks = await chunkTextAsync(document.pageContent, options)
    for (const chunk of chunks) {
      chunked.push({
        pageContent: chunk.text,
        metadata: {
          ...document.metadata,
          chunkIndex: chunked.length
        }
      })
    }
  }

  const totalChunks = chunked.length
  return chunked.map((document) => ({
    ...document,
    metadata: { ...document.metadata, totalChunks }
  }))
}

export function mergeChunks(chunks: TextChunk[]): string {
  return chunks.map((chunk) => chunk.text).join("\n\n---CHUNK---\n\n")
}

export function getChunkStats(chunks: TextChunk[]) {
  const totalChars = chunks.reduce((sum, chunk) => sum + chunk.text.length, 0)
  const avgChunkSize = totalChars / chunks.length
  const minChunkSize = Math.min(...chunks.map((chunk) => chunk.text.length))
  const maxChunkSize = Math.max(...chunks.map((chunk) => chunk.text.length))

  return {
    totalChunks: chunks.length,
    totalCharacters: totalChars,
    avgChunkSize: Math.round(avgChunkSize),
    minChunkSize,
    maxChunkSize,
    estimatedTokens: Math.ceil(totalChars / 4)
  }
}
