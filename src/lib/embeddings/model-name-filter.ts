/**
 * Heuristics for "is this model name likely an embedding model?"
 *
 * Pulled out of the embedding-settings UI so the same filter can be
 * reused by other surfaces (model picker dropdowns, status indicators,
 * future model-suggestion flows) without duplicating the keyword list.
 *
 * The implementation is intentionally permissive — we'd rather show a
 * non-embedding model in the embedding picker than hide a legitimate
 * one — because the runtime check (the `embeddings.checkModel` RPC)
 * is the authoritative gate.
 */

/**
 * Family-name keywords that strongly suggest "this is an embedding model".
 */
const EMBEDDING_NAME_KEYWORDS = [
  "embed",
  "embedding",
  "bge",
  "e5",
  "gte",
  "jina",
  "minilm",
  "paraphrase",
  "sentence-transformers"
] as const

/** True if `modelName` looks like an embedding model by name alone. */
export const isLikelyEmbeddingModelName = (modelName: string): boolean => {
  const normalized = modelName.toLowerCase()
  return EMBEDDING_NAME_KEYWORDS.some((keyword) => normalized.includes(keyword))
}
