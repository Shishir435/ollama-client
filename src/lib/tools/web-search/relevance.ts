import { subjectTerms, tokenizeForSearch } from "@/lib/embeddings/keyword-index"
import { isMostlyNonLatin } from "@/lib/embeddings/rank-fusion"
import type { WebSearchResult } from "./types"

/** Fewer results, or fewer words asked for, say too little to judge by. */
const MIN_RESULTS = 3
const MIN_WORDS = 3
/** Half the words, but a long query is not held to more than three. */
const wordsNeeded = (count: number): number =>
  Math.min(3, Math.max(2, Math.ceil(count / 2)))
/** "movie" and "movies", or "install" and "installing", are the same word. */
const MIN_STEM = 4

const isSameWord = (a: string, b: string): boolean =>
  a === b ||
  (a.length >= MIN_STEM && b.startsWith(a)) ||
  (b.length >= MIN_STEM && a.startsWith(b))

/**
 * Whether a provider answered another question. Some answer an automated search
 * with results for one of its words: "who won the 2026 World Cup" brings the
 * South Korean won. Then no result has even half of its words. A year
 * does not count, as it stands on every page.
 *
 * Other scripts are not judged: their words can be written in several ways.
 */
export const looksUnrelated = (
  query: string,
  results: WebSearchResult[]
): boolean => {
  if (results.length < MIN_RESULTS || isMostlyNonLatin(query)) return false
  const words = [...new Set(subjectTerms(query))].filter(
    (word) => word.length > 2 && !/^\d+$/.test(word)
  )
  if (words.length < MIN_WORDS) return false
  return results.every(({ title, url, snippet }) => {
    const terms = tokenizeForSearch(`${title} ${url} ${snippet}`.toLowerCase())
    const shared = words.filter((word) =>
      terms.some((term) => isSameWord(word, term))
    )
    return shared.length < wordsNeeded(words.length)
  })
}
