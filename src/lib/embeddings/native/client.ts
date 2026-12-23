import { RpcMethod } from "@ollama-client/contracts/rpc"
import { ensurePersistenceHost } from "@/lib/persistence/client"
import { extensionRpcClient } from "@/protocol/extension-client"
import {
  generateInNativeWorker,
  type NativeEmbeddingOptions
} from "./worker-client"

/** The existing offscreen document owns Chromium inference; Firefox uses its background page. */
export const generateBundledEmbedding = async (
  text: string,
  { signal, background }: NativeEmbeddingOptions = {}
): Promise<number[]> => {
  signal?.throwIfAborted()
  await ensurePersistenceHost()
  signal?.throwIfAborted()
  if (__FIREFOX_BG_OWNER__ && globalThis.__persistenceHostCall) {
    return generateInNativeWorker(text, { signal, background })
  }
  const result = await extensionRpcClient.call(
    RpcMethod.EmbeddingsNativeGenerate,
    { text, ...(background && { background }) },
    { signal }
  )
  return result.embedding
}
