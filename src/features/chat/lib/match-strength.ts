export type MatchStrength = "strong" | "good" | "weak"

/**
 * Lower bounds for "strong" and "good", per kind of score. A bare 0.83 or 72%
 * says nothing to a reader, and the two scores are not on one scale.
 *
 * - `source`: the fused keyword and vector score a retrieved passage is ranked
 *   by. It rarely reaches 1 even for an exact passage, so the bands sit low.
 * - `similarity`: raw cosine similarity between a query and a stored message,
 *   which spreads wider for near-paraphrases.
 */
const MATCH_THRESHOLDS = {
  source: { strong: 0.7, good: 0.5 },
  similarity: { strong: 0.75, good: 0.55 }
} as const

export type MatchScoreKind = keyof typeof MATCH_THRESHOLDS

export const matchStrength = (
  score: number,
  kind: MatchScoreKind
): MatchStrength => {
  const { strong, good } = MATCH_THRESHOLDS[kind]
  if (score >= strong) return "strong"
  if (score >= good) return "good"
  return "weak"
}

export const MATCH_STRENGTH_LABEL_KEYS: Record<MatchStrength, string> = {
  strong: "chat.match.strong",
  good: "chat.match.good",
  weak: "chat.match.weak"
}
