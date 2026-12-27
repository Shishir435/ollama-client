/** Standard constant for reciprocal rank fusion: softens the lead of rank one. */
const RRF_K = 60

/**
 * Merge ranked lists by position, so keyword scores and cosine similarities
 * never have to share a scale. The best entry scores 1.
 */
export const fuseRankings = <T>(
  lists: Array<{ ranked: T[]; weight: number }>,
  softening = RRF_K
): Map<T, number> => {
  const scores = new Map<T, number>()
  for (const { ranked, weight } of lists)
    ranked.forEach((id, rank) => {
      scores.set(id, (scores.get(id) ?? 0) + weight / (softening + rank + 1))
    })
  const best = Math.max(...scores.values(), Number.EPSILON)
  return new Map(
    [...scores]
      .map(([id, score]) => [id, score / best] as const)
      .sort((a, b) => b[1] - a[1])
  )
}

/**
 * Learned from English text: weaker elsewhere, near noise outside Latin script.
 * Names as Ollama and LM Studio write them. Trusted with Hindi pages, two of
 * them sent the right passage for 75 and 79% of questions, wording for 95%.
 */
const ENGLISH_ONLY_MODEL =
  /all-minilm|all-mpnet|all-distilroberta|mxbai-embed|nomic-embed-text(?!-v2)|arctic-embed(?!2|-[a-z]+-v2)|bge-(small|base|large)(?!-zh)|(?<!multilingual-)e5-(small|base|large)|gte-(small|base|large)(?!-zh)|granite-embedding[:-]30m/i

/** Learned from many languages at once, so a question can be in another one. */
const MULTILINGUAL_MODEL =
  /embeddinggemma|qwen3-embedding|bge-m3|multilingual|nomic-embed-text-v2|arctic-embed(2|-[a-z]+-v2)|jina-embeddings-v[3-9]|granite-embedding[:-]278m/i

export const isMultilingualModel = (embeddingModel: string): boolean =>
  MULTILINGUAL_MODEL.test(embeddingModel)

/** Everyday English words that other Latin-script languages do not share. */
const ENGLISH_WORD =
  /\b(the|what|how|who|which|when|where|why|is|are|does|did|do|of|and|to|for|with|that|this|can|should)\b/i

export const isMostlyNonLatin = (text: string): boolean => {
  const letters = text.match(/\p{L}/gu) ?? []
  const latin = text.match(/\p{Script=Latin}/gu) ?? []
  return latin.length * 2 < letters.length
}

/** Whether closeness in meaning says anything about a question in this language. */
export const understandsQuery = (
  query: string,
  embeddingModel: string
): boolean =>
  !ENGLISH_ONLY_MODEL.test(embeddingModel) ||
  (!isMostlyNonLatin(query) && ENGLISH_WORD.test(query))

/**
 * How much wording counts against meaning when a question meets a passage.
 *
 * The bundled model only knows English. Weighing its guesses as usual buried
 * the exact matches: the right passage reached the top three for 40% of Hindi
 * questions, and for 94% once wording led.
 *
 * A multilingual model leads instead for the other Latin-script languages:
 * they share short words with English that mean something else, which put the
 * right passage of an English page first for 65% of German questions, not 75%.
 */
export const fusionWeights = (
  query: string,
  embeddingModel: string
): { keywordWeight: number; semanticWeight: number } => {
  if (ENGLISH_ONLY_MODEL.test(embeddingModel)) {
    if (isMostlyNonLatin(query))
      return { keywordWeight: 0.95, semanticWeight: 0.05 }
    if (!ENGLISH_WORD.test(query))
      return { keywordWeight: 0.8, semanticWeight: 0.2 }
  } else if (
    isMultilingualModel(embeddingModel) &&
    !isMostlyNonLatin(query) &&
    !ENGLISH_WORD.test(query)
  )
    return { keywordWeight: 0.2, semanticWeight: 0.8 }
  return { keywordWeight: 0.6, semanticWeight: 0.4 }
}
