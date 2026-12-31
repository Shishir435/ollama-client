import type { EmbeddingsReadPageResult } from "@ollama-client/contracts/model-rpc"
import { generateEmbeddingsBatch } from "@/application/embeddings/embedding-service"
import {
  onThisComputer,
  resolveEmbeddingPlan
} from "@/lib/embeddings/embedding-strategy"
import { isMultilingualModel } from "@/lib/embeddings/rank-fusion"

/**
 * Reads passages of the open page with the search model the user chose, when
 * it knows many languages. The page is promised to stay on this computer, so a
 * model anywhere else is never asked, and neither is any other model instead.
 */
export const readPagePassages = async (
  texts: string[],
  signal?: AbortSignal
): Promise<EmbeddingsReadPageResult> => {
  const plan = onThisComputer(await resolveEmbeddingPlan())
  const model = plan.attempts[0]?.model
  const route = plan.cacheFingerprint
  if (!route || !model || !isMultilingualModel(model)) return { ok: false }
  const results = await generateEmbeddingsBatch(
    texts,
    undefined,
    undefined,
    signal,
    plan
  )
  const embeddings = results.flatMap((result) =>
    "embedding" in result ? [result.embedding] : []
  )
  return embeddings.length === texts.length
    ? { ok: true, route, embeddings }
    : { ok: false }
}
