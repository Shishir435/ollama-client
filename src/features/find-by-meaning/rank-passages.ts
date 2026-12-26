import { matchByWording, rankByKeyword } from "@/lib/embeddings/keyword-index"
import { fuseRankings } from "@/lib/embeddings/rank-fusion"
import type { PagePassage } from "./page-script"

/** A list by meaning stops here. Passages with the search itself never do. */
const SHOWN = 8
/** Below this a search such as "AI" must be a whole word, or "aim" has it. */
const MIN_WORD_START = 3
/**
 * Set on 47 English searches. It keeps 27 of 29 right passages, and shows
 * nothing for 15 of 18 searches the page has no answer to. 0.32 raises that to
 * 17, but then vague searches ("putting it in the fridge") find nothing at all.
 */
const CLOSE_ENOUGH = 0.28
/** A passage that shares the search's words still has to be a little related. */
const RELATED = 0.18
/**
 * The heading counts on its own. Embedded together with the passage, a short
 * one such as "Shaping" hid what the passage says.
 */
const HEADING_SHARE = 0.2
/**
 * How near the best match a result must score. On the same searches this took
 * the list from about six results to four.
 */
const NEAR_BEST = 0.7

export interface FindItem extends PagePassage {
  key: string
  frameId: number
  /** The passage without its heading. */
  embedText: string
}

export interface FindMatch {
  item: FindItem
  similarity?: number
  /** Shares the search's own words, and not only its meaning. */
  worded: boolean
}

const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  let sum = 0
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i]
  return sum
}

/** Scripts that put no spaces between words, so a word can start anywhere. */
const UNSPACED =
  /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u
const LETTER = "[\\p{L}\\p{N}\\p{M}]"

/** Finds the search as it was typed, at the start of a word. */
const phraseTest = (phrase: string): ((text: string) => boolean) => {
  if (!/[\p{L}\p{N}]/u.test(phrase)) return () => false
  if (UNSPACED.test(phrase)) return (text) => text.includes(phrase)
  const starts = /^[\p{L}\p{N}]/u.test(phrase) ? `(?<!${LETTER})` : ""
  const ends = Array.from(phrase).length < MIN_WORD_START ? `(?!${LETTER})` : ""
  const pattern = new RegExp(
    `${starts}${phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}${ends}`,
    "u"
  )
  return (text) => pattern.test(text)
}

type Vectors = ReadonlyMap<string, ArrayLike<number>>

/**
 * Orders the passages that fit the search. The words are compared once, since
 * the returned function runs again and again while the page is read. Without
 * `queryVector` only wording counts; passages without a vector yet are judged
 * by their words until then.
 *
 * Passages that hold the search as typed come first and all of them, in the
 * page's order, as a browser's own search has them. Those that only fit follow,
 * best first.
 */
export const passageRanker = (query: string, items: FindItem[]) => {
  const phrase = query.toLowerCase()
  const texts = items.map((item) => `${item.heading} ${item.embedText}`)
  const shares = matchByWording(query, texts)
  const exact = items.map((item) => item.text.toLowerCase().includes(phrase))
  const hasPhrase = phraseTest(phrase)
  const literal = items.flatMap((item, index) =>
    exact[index] && hasPhrase(item.text.toLowerCase()) ? [index] : []
  )
  const isLiteral = new Set(literal)
  /** A menu at the top is not where a search should land first. */
  const inPageOrder = [
    ...literal.filter((index) => !items[index].minor),
    ...literal.filter((index) => items[index].minor)
  ]
  const worded = (index: number) => exact[index] || shares[index]
  const all = items.map((_, index) => index)
  /** One stray shared word would otherwise outrank a passage that fits. */
  const byWords = [
    ...new Set([
      ...rankByKeyword(query, texts).filter(worded),
      ...all.filter((index) => exact[index])
    ])
  ]

  return (vectors: Vectors, queryVector?: ArrayLike<number>): FindMatch[] => {
    const closeness = (text: string): number | undefined => {
      const vector = queryVector && vectors.get(text)
      return vector && queryVector ? dot(vector, queryVector) : undefined
    }
    const similarity = items.map(({ embedText, heading }) => {
      const own = closeness(embedText)
      return own === undefined
        ? undefined
        : own + HEADING_SHARE * (closeness(heading) ?? 0)
    })
    const near = all
      .filter((index) => similarity[index] !== undefined)
      .sort((a, b) => (similarity[b] ?? 0) - (similarity[a] ?? 0))
    const fits = (index: number) => {
      if (exact[index]) return true
      const score = similarity[index]
      if (score !== undefined)
        return score >= (shares[index] ? RELATED : CLOSE_ENOUGH)
      /** Menus are never embedded, so beside real matches they are noise. */
      return shares[index] && !(queryVector && items[index].minor)
    }
    const kept = [
      ...fuseRankings([
        { ranked: byWords, weight: 0.6 },
        { ranked: near, weight: 0.4 }
      ]).keys()
    ].filter(fits)
    const best = Math.max(0, ...kept.map((index) => similarity[index] ?? 0))
    const others = kept
      .filter(
        (index) =>
          !isLiteral.has(index) &&
          (exact[index] || (similarity[index] ?? best) >= best * NEAR_BEST)
      )
      .slice(0, Math.max(0, SHOWN - literal.length))
    return [...inPageOrder, ...others].map((index) => ({
      item: items[index],
      similarity: similarity[index],
      worded: worded(index)
    }))
  }
}
