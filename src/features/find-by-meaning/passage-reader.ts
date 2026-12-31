import { RpcMethod } from "@ollama-client/contracts/rpc"
import {
  generateBundledEmbedding,
  loadBundledWorkers
} from "@/lib/embeddings/native/client"
import { bundledConcurrency } from "@/lib/embeddings/native/pool-size"
import { extensionRpcClient } from "@/protocol/extension-client"
import {
  BUNDLED_LIMITS,
  type Limits,
  MULTILINGUAL_LIMITS
} from "./rank-passages"

/** Turns passages into what they mean, a few at a time, as asked. */
export interface PassageReader {
  /** Vectors of two models can never be compared. */
  model: string
  limits: Limits
  query: number[]
  /** How many calls to `read` run at once, and how many texts each takes. */
  lanes: number
  texts: number
  read: (texts: string[], signal: AbortSignal) => Promise<ArrayLike<number>[]>
}

const unit = (vector: number[]): number[] => {
  const length = Math.hypot(...vector) || 1
  return vector.map((value) => value / length)
}

/** The model that comes with the extension. It knows English only. */
export const bundledReader = async (
  query: string,
  signal: AbortSignal
): Promise<PassageReader> => {
  await loadBundledWorkers()
  return {
    model: "",
    limits: BUNDLED_LIMITS,
    query: await generateBundledEmbedding(query, { signal }),
    lanes: bundledConcurrency(),
    texts: 1,
    read: ([text]) =>
      generateBundledEmbedding(text, { signal, background: true }).then(
        (vector) => [vector]
      )
  }
}

/** The user's own search model, if it knows many languages and runs here. */
export const multilingualReader = async (
  query: string,
  signal: AbortSignal
): Promise<PassageReader | undefined> => {
  const ask = async (texts: string[], during: AbortSignal) => {
    const reply = await extensionRpcClient.call(
      RpcMethod.EmbeddingsReadPage,
      { texts },
      { signal: during }
    )
    return reply.ok
      ? { model: reply.model, vectors: reply.embeddings.map(unit) }
      : undefined
  }
  const asked = await ask([query], signal)
  if (!asked) return undefined
  return {
    model: asked.model,
    limits: MULTILINGUAL_LIMITS,
    query: asked.vectors[0],
    lanes: 1,
    texts: 8,
    read: async (texts, during) => {
      const reply = await ask(texts, during)
      /** Another model was chosen meanwhile. */
      if (reply?.model !== asked.model) throw new Error("Search model changed")
      return reply.vectors
    }
  }
}
