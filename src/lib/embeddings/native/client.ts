import { RpcMethod } from "@ollama-client/contracts/rpc"
import { ensurePersistenceHost } from "@/lib/persistence/client"
import { readSetting } from "@/lib/storage/setting-access"
import { SETTINGS } from "@/lib/storage/settings"
import { extensionRpcClient } from "@/protocol/extension-client"
import { type BundledWorkers, chooseBundledWorkers } from "./pool-size"
import {
  generateInNativeWorker,
  type NativeEmbeddingOptions
} from "./worker-client"

/** Read before pacing a batch, or its first texts go out at the automatic size. */
export const loadBundledWorkers = async (): Promise<BundledWorkers> => {
  const workers = await readSetting(SETTINGS.BUNDLED_EMBEDDING_WORKERS)
  chooseBundledWorkers(workers)
  return workers
}

/** The existing offscreen document owns Chromium inference; Firefox uses its background page. */
export const generateBundledEmbedding = async (
  text: string,
  { signal, background }: NativeEmbeddingOptions = {}
): Promise<number[]> => {
  signal?.throwIfAborted()
  await ensurePersistenceHost()
  const workers = await loadBundledWorkers()
  signal?.throwIfAborted()
  if (__FIREFOX_BG_OWNER__ && globalThis.__persistenceHostCall) {
    return generateInNativeWorker(text, { signal, background })
  }
  const result = await extensionRpcClient.call(
    RpcMethod.EmbeddingsNativeGenerate,
    {
      text,
      ...(background && { background }),
      ...(workers && { workers })
    },
    { signal }
  )
  return result.embedding
}
