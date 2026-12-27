import { rankWithBundledModel } from "@/lib/embeddings/native/client"
import { BUNDLED_MODEL } from "@/lib/embeddings/native/constants"
import {
  fuseRankings,
  isMostlyNonLatin,
  understandsQuery
} from "@/lib/embeddings/rank-fusion"
import { logger } from "@/lib/logger"
import type { EnhancedSearchResult } from "./rag-pipeline"

/** Reading 20 finds nearly all that 40 does, in half the time. */
const PASSAGES_READ = 20
/**
 * Two workers read 20 passages in about 0.8 s on a fast computer. A slow one
 * stops here, with the best candidates read first.
 */
const BUDGET_MS = 2_000
/** Search keeps a say, for exact names and the questions the model misreads. */
const MODEL_WEIGHT = 0.7
/** Lower than for search: the lead of the first places is meant to count. */
const RANK_SOFTENING = 10

/**
 * Puts the passages that answer the question first. Search has one vector for
 * a whole passage, which blurs its details; here the bundled model compares
 * word by word, which is too slow for a whole page but not for the best
 * candidates.
 *
 * The order stays as it was when there is nothing to choose, when the question
 * or the passages are not in English (Hindi and Hinglish results got worse),
 * and when the model fails.
 */
export const rerank = async (
  query: string,
  results: EnhancedSearchResult[],
  places: number,
  signal?: AbortSignal
): Promise<EnhancedSearchResult[]> => {
  if (results.length <= places) return results
  const passages = results
    .slice(0, PASSAGES_READ)
    .map(({ document }) => document.content)
  if (
    !understandsQuery(query, BUNDLED_MODEL) ||
    isMostlyNonLatin(passages.join("\n"))
  )
    return results
  let scores: number[]
  try {
    scores = await rankWithBundledModel(query, passages, {
      signal,
      budgetMs: BUDGET_MS
    })
  } catch (error) {
    signal?.throwIfAborted()
    logger.warn("Passages keep their search order", "Rerank", { error })
    return results
  }
  signal?.throwIfAborted()
  if (!scores.length) return results
  const fused = fuseRankings(
    [
      { ranked: [...results.keys()], weight: 1 - MODEL_WEIGHT },
      {
        ranked: [...scores.keys()].sort((a, b) => scores[b] - scores[a]),
        weight: MODEL_WEIGHT
      }
    ],
    RANK_SOFTENING
  )
  return [...fused].map(([index, score]) => ({ ...results[index], score }))
}
