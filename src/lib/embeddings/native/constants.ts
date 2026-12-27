import { RpcMethod } from "@ollama-client/contracts/rpc"

/** Pinned weights and pooling semantics form a distinct vector space. */
export const BUNDLED_MODEL = "bundled:all-MiniLM-L6-v2:751bff37:mean-windows-v1"
export const BUNDLED_PROVIDER = "bundled"

/** Answered where the bundled model runs: Chromium's offscreen document. */
export const BUNDLED_MODEL_METHODS: ReadonlySet<unknown> = new Set([
  RpcMethod.EmbeddingsNativeGenerate,
  RpcMethod.EmbeddingsNativeRank
])
