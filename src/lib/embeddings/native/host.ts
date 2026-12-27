import {
  EmbeddingsNativeGenerateRequestSchema,
  EmbeddingsNativeGenerateResultSchema,
  EmbeddingsNativeRankRequestSchema,
  EmbeddingsNativeRankResultSchema
} from "@ollama-client/contracts/model-rpc"
import {
  RPC_PROTOCOL_VERSION,
  RPC_RESPONSE_MESSAGE_TYPE,
  RpcCancellationEnvelopeSchema,
  RpcErrorCode,
  RpcMethod,
  RpcRequestEnvelopeSchema
} from "@ollama-client/contracts/rpc"
import { isTrustedPersistenceSender } from "@/lib/persistence/host-authorization"
import { BUNDLED_MODEL_METHODS } from "./constants"
import { chooseBundledWorkers } from "./pool-size"
import { generateInNativeWorker, rankInNativeWorker } from "./worker-client"

/** Checks a request, then returns the work that answers it. */
const prepare = (
  method: string,
  request: unknown
): ((signal: AbortSignal) => Promise<unknown>) | undefined => {
  if (method === RpcMethod.EmbeddingsNativeRank) {
    const { data } = EmbeddingsNativeRankRequestSchema.safeParse(request)
    return (
      data &&
      (async (signal) => {
        chooseBundledWorkers(data.workers ?? 0)
        const { query, passages, budgetMs } = data
        return EmbeddingsNativeRankResultSchema.parse({
          scores: await rankInNativeWorker(query, passages, {
            signal,
            budgetMs
          })
        })
      })
    )
  }
  const { data } = EmbeddingsNativeGenerateRequestSchema.safeParse(request)
  return (
    data &&
    (async (signal) => {
      chooseBundledWorkers(data.workers ?? 0)
      const { text, background } = data
      return EmbeddingsNativeGenerateResultSchema.parse({
        embedding: await generateInNativeWorker(text, { signal, background })
      })
    })
  )
}

/** The offscreen RPC methods. Content scripts cannot invoke inference. */
export const registerNativeEmbeddingHost = () => {
  const active = new Map<string, AbortController>()
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (
      !isTrustedPersistenceSender(
        sender,
        chrome.runtime.id,
        chrome.runtime.getURL("")
      )
    )
      return false
    const cancel = RpcCancellationEnvelopeSchema.safeParse(message)
    if (cancel.success) {
      active.get(cancel.data.requestId)?.abort()
      return false
    }
    const envelope = RpcRequestEnvelopeSchema.safeParse(message)
    if (!envelope.success || !BUNDLED_MODEL_METHODS.has(envelope.data.method))
      return false
    const { requestId, request, method } = envelope.data
    const work = prepare(method, request)
    const base = {
      type: RPC_RESPONSE_MESSAGE_TYPE,
      version: RPC_PROTOCOL_VERSION,
      requestId
    }
    if (!work || active.has(requestId)) {
      respond({
        ...base,
        ok: false,
        error: {
          code: RpcErrorCode.InvalidRequest,
          status: 400,
          fallbackMessage: "Invalid embedding request",
          messageKey: "errors.rpc.invalid_request",
          supportCode: requestId
        }
      })
      return false
    }
    const controller = new AbortController()
    active.set(requestId, controller)
    void work(controller.signal)
      .then((result) => respond({ ...base, ok: true, result }))
      .catch(() => {
        respond({
          ...base,
          ok: false,
          error: {
            code: RpcErrorCode.Internal,
            status: 503,
            fallbackMessage:
              "Bundled embeddings could not start. Please retry.",
            messageKey: "errors.rpc.internal",
            retryable: true,
            supportCode: requestId
          }
        })
      })
      .finally(() => active.delete(requestId))
    return true
  })
}
