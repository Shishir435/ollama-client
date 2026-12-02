import type { LoadedModel } from "@ollama-client/contracts/model-rpc"
import type { ToolDefinition } from "@/lib/tools/types"
import type {
  ChatMessage,
  ChatStreamMessage,
  ProviderModel,
  ProviderModelDetails,
  ReasoningEffort
} from "@/types"

export enum ProviderType {
  BROWSER = "browser",
  OLLAMA = "ollama",
  OPENAI = "openai",
  ANTHROPIC = "anthropic",
  CUSTOM = "custom"
}

export enum ProviderId {
  BROWSER = "browser-built-in",
  OLLAMA = "ollama",
  LM_STUDIO = "lm studio",
  LLAMA_CPP = "llamacpp",
  /**
   * Stored-data compatibility only. Removal is gated by the
   * compatibility-provider-ids entry in compatibility-ledger.json.
   */
  VLLM = "vllm",
  LOCALAI = "localai",
  KOBOLDCPP = "koboldcpp",
  OPENAI = "openai"
}

export enum ProviderServiceProfile {
  GENERIC = "generic",
  OPENAI = "openai",
  ANTHROPIC = "anthropic",
  OPENROUTER = "openrouter"
}

export type OpenAIOutputTokenField = "max_tokens" | "max_completion_tokens"

export interface OpenAICompatibilityOptions {
  maxTokensField?: OpenAIOutputTokenField
  sendStreamOptions?: "always" | "never"
}

/**
 * User-added providers get ids of the form `custom:<wire>:<random>`, where
 * `<wire>` is the wire protocol ("openai" | "ollama" | "anthropic"). Encoding
 * the protocol in the id lets synchronous call sites (capability defaults,
 * factory) resolve it without an async config lookup. The protocol is immutable
 * per provider — a different protocol is a different provider.
 */
export const CUSTOM_PROVIDER_PREFIX = "custom:"

export type CustomProviderWire = "openai" | "ollama" | "anthropic"

export const isCustomProviderId = (id: string): boolean =>
  id.startsWith(CUSTOM_PROVIDER_PREFIX)

export const makeCustomProviderId = (wire: CustomProviderWire): string =>
  `${CUSTOM_PROVIDER_PREFIX}${wire}:${crypto.randomUUID().slice(0, 8)}`

/** Wire protocol for a custom provider id; null when not a custom id. */
export const customProviderWireFromId = (
  id: string
): CustomProviderWire | null => {
  if (!isCustomProviderId(id)) return null
  const wire = id.slice(CUSTOM_PROVIDER_PREFIX.length).split(":")[0]
  if (wire === "ollama" || wire === "openai" || wire === "anthropic") {
    return wire
  }
  return null
}

/**
 * Storage keys used specifically for provider configurations and mappings.
 */
export enum ProviderStorageKey {
  CONFIG = "llm_providers_config_v1",
  /** Legacy flat map `modelName → providerId` (collision-lossy). Migrated to V2. */
  MODEL_MAPPINGS = "model_provider_mappings",
  /** Scoped map keyed `providerId::modelName` → providerId; collision-safe. */
  MODEL_MAPPINGS_V2 = "model_provider_mappings_v2"
}

export interface ProviderConfig {
  id: string | ProviderId
  type: ProviderType
  enabled: boolean
  baseUrl?: string
  apiKey?: string
  modelId?: string
  name: string
  customModels?: string[]
  serviceProfile?: ProviderServiceProfile
  compatibility?: OpenAICompatibilityOptions
}

export interface ChatRequest {
  model: string
  messages: ChatMessage[]
  temperature?: number
  top_p?: number
  top_k?: number
  repeat_penalty?: number
  repeat_last_n?: number
  seed?: number
  num_ctx?: number
  num_predict?: number
  min_p?: number
  stop?: string[]
  num_thread?: number
  num_gpu?: number
  num_batch?: number
  keep_alive?: string | number
  max_tokens?: number
  stream?: boolean
  /**
   * Ollama thinking toggle. Used for short internal utility calls where hidden
   * reasoning would waste time and never be shown to the user.
   */
  think?: boolean | "low" | "medium" | "high" | "max"
  /** Provider-neutral user-selected reasoning control. `auto` is omitted. */
  reasoningEffort?: ReasoningEffort
  /**
   * Tool definitions offered to the model. Only set for tool-capable models
   * (gated on resolved `toolCalling`); when absent the request is identical to
   * the pre-tool-calling wire shape, so non-tool models are unaffected.
   */
  tools?: ToolDefinition[]
  /**
   * Tool-call policy. "none" forbids new tool calls while keeping the `tools`
   * array in the payload, so strict OpenAI-compatible endpoints that reject a
   * message history with tool turns but no `tools` field do not 400. Used by the
   * synthesis pass after the tool loop hits its iteration cap. Ollama has no such
   * param, so its adapter expresses "none" by omitting tools (it accepts tool
   * history without them).
   */
  tool_choice?: "auto" | "none" | "required"
}

export interface ImageGenerationRequest {
  model: string
  prompt: string
  /** Optional reference images for providers that support editing. */
  images?: ChatMessage["images"]
}

export interface EmbeddingSupport {
  supported: boolean
  mode: "native" | "openai-compatible" | "none"
  notes?: string
}

export interface ProviderCapabilities {
  chat: boolean
  embeddings: boolean
  modelDiscovery: boolean
  modelDetails: boolean
  modelPull: boolean
  modelUnload: boolean
  modelDelete: boolean
  providerVersion: boolean
  toolCalling: boolean
}

/**
 * The request fields that decide how a server loads a model, as opposed to
 * how it samples. A warmup must send the same values the chat request will,
 * or the server loads the model once for the warmup and again for the first
 * chat (#315).
 */
export type ModelLoadOptions = Pick<
  ChatRequest,
  "num_ctx" | "num_gpu" | "num_batch" | "num_thread" | "keep_alive"
>

export interface ProviderModelLifecycle {
  listLoadedModels?(signal?: AbortSignal): Promise<LoadedModel[]>
  unloadModel?(model: string, signal?: AbortSignal): Promise<boolean>
  deleteModel?(model: string, signal?: AbortSignal): Promise<boolean>
  warmModel?(
    model: string,
    load: ModelLoadOptions,
    signal?: AbortSignal
  ): Promise<void>
}

export interface LLMProvider {
  id: string
  config: ProviderConfig
  capabilities: ProviderCapabilities
  modelLifecycle?: ProviderModelLifecycle
  /** The actual output allowance sent by adapters with mandatory limits. */
  getOutputTokenLimit?(request: ChatRequest): number
  /**
   * Prove the configured credentials are accepted, for a provider whose model
   * list answers without them. Resolves when the key is good or the provider
   * has no such check; throws the provider's own auth error otherwise.
   */
  verifyCredentials?(signal?: AbortSignal): Promise<void>

  streamChat(
    request: ChatRequest,
    onChunk: (chunk: ChatStreamMessage) => void,
    signal?: AbortSignal
  ): Promise<void>

  /** Optional provider-native image generation operation. */
  generateImage?(
    request: ImageGenerationRequest,
    onChunk: (chunk: ChatStreamMessage) => void,
    signal?: AbortSignal
  ): Promise<void>

  getModels(signal?: AbortSignal): Promise<ProviderModel[]>
  getModelDetails?(
    model: string,
    signal?: AbortSignal
  ): Promise<ProviderModelDetails | null>
  getEmbeddingSupport?(): Promise<EmbeddingSupport>
  embed?(text: string, model?: string, signal?: AbortSignal): Promise<number[]>
  embedBatch?(
    texts: string[],
    model?: string,
    signal?: AbortSignal
  ): Promise<number[][]>
}
