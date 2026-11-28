import type { AppFailure } from "@ollama-client/contracts/app-failure"
import type { ChatMessage } from "./chat"
import type { ChromeResponse } from "./messaging"

export type ReasoningEffortLevel =
  | "minimal"
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "max"

export type ReasoningEffort = "auto" | "enabled" | "none" | ReasoningEffortLevel

export interface ReasoningEffortSupport {
  supportedEfforts: ReasoningEffortLevel[]
  canEnable: boolean
  canDisable: boolean
  mandatory?: boolean
  defaultEffort?: ReasoningEffortLevel | "none"
  defaultEnabled?: boolean
  source: "model-metadata" | "provider-profile"
}

export type ProviderModel = {
  name: string
  model: string
  modified_at: string
  size: number
  digest: string
  providerId?: string
  providerName?: string
  /**
   * Vendor mark for the provider serving this model, resolved in the
   * background where the provider's base URL lives. Display only.
   */
  providerBrand?: string
  /**
   * Set on a row that exists only because the user declared its id in the
   * provider's settings; a model the server itself listed never carries it.
   */
  declared?: boolean
  /** Supplemental metadata reported by Ollama for a hosted `:cloud` model. */
  cloud?: {
    description?: string
    requiredPlan?: string
    maxOutputTokens?: number
  }
  details: {
    parent_model: string
    format: string
    family: string
    families: string[]
    parameter_size: string
    quantization_level: string
  }
  // Best-effort capability signals a provider can surface at list time, fed
  // into capability detection. Only populated by providers whose list endpoint
  // reports them (e.g. LM Studio model `type`); absent means "unknown".
  capabilityHints?: {
    /** LM Studio model type: "llm" | "vlm" | "embeddings". */
    modelType?: string
    /** Context window in tokens, when the list endpoint reports it. */
    contextLength?: number
    /**
     * Capability tags the list endpoint reports for the model itself, e.g. LM
     * Studio's `["tool_use"]`. Reported support, not inferred.
     */
    capabilityTags?: string[]
    /** Input modalities reported by hosted model catalogs. */
    modalities?: string[]
    /** Output modalities reported by hosted model catalogs. */
    outputModalities?: string[]
    /** Request parameters explicitly supported by the served model. */
    supportedParameters?: string[]
    /** Exact reasoning controls reported or conservatively resolved. */
    reasoning?: ReasoningEffortSupport
  }
}

export interface SelectedModelRef {
  providerId: string
  modelId: string
}

/** @deprecated Use the provider-neutral `ProviderModel` name. */
export type OllamaModel = ProviderModel

export type ModelConfig = {
  temperature: number
  top_k: number
  top_p: number
  repeat_penalty: number
  stop: string[]
  system: string
  num_ctx: number
  repeat_last_n: number
  seed: number
  num_predict: number
  min_p: number
  num_thread?: number
  num_gpu?: number
  num_batch?: number
  keep_alive?: string | number
  warm_on_select?: boolean
  unload_on_switch?: boolean
  reasoning_effort: ReasoningEffort
}

export type ModelConfigMap = Record<string, ModelConfig>

export interface OllamaChatRequest {
  model: string
  messages: ChatMessage[]
  stream?: boolean
  think?: boolean | ReasoningEffortLevel
  format?: string
  keep_alive?: string | number
  options?: {
    temperature?: number
    top_k?: number
    top_p?: number
    repeat_penalty?: number
    stop?: string[]
    num_ctx?: number
    repeat_last_n?: number
    seed?: number
    num_predict?: number
    min_p?: number
    num_thread?: number
    num_gpu?: number
    num_batch?: number
  }
}

/** Default-provider request alias; currently backed by Ollama's wire shape. */
export type DefaultProviderChatRequest = OllamaChatRequest

export interface OllamaPullRequest {
  name: string
  insecure?: boolean
  stream?: boolean
}

/** Default-provider pull alias; currently backed by Ollama's wire shape. */
export type DefaultProviderPullRequest = OllamaPullRequest

export interface OllamaShowRequest {
  name: string
  verbose?: boolean
}

export type DefaultProviderShowRequest = OllamaShowRequest

export type OllamaTagsRequest = Record<string, never>

export type DefaultProviderTagsRequest = OllamaTagsRequest

export interface OllamaChatResponse {
  model: string
  created_at: string
  message?: {
    role: "assistant" | "user" | "system"
    content: string
    images?: string[]
    thinking?: string
    reasoning?: string
    reasoning_content?: string
  }
  done: boolean
  total_duration?: number
  load_duration?: number
  prompt_eval_count?: number
  prompt_eval_duration?: number
  eval_count?: number
  eval_duration?: number
  sample_count?: number
  sample_duration?: number
  context?: number[]
}

export type DefaultProviderChatResponse = OllamaChatResponse

export interface OllamaPullResponse {
  status: string
  digest?: string
  total?: number
  completed?: number
  error?: string
}

export type DefaultProviderPullResponse = OllamaPullResponse

export interface OllamaShowResponse {
  license?: string
  modelfile?: string
  parameters?: string
  template?: string
  system?: string
  details?: {
    parent_model: string
    format: string
    family: string
    families: string[]
    parameter_size: string
    quantization_level: string
  }
  model_info?: {
    [key: string]: unknown
  }
  // Ollama /api/show capability tags, e.g. "completion", "vision", "tools",
  // "embedding", "thinking". Present on recent Ollama versions; absent on older
  // ones (treat missing as "unknown", never as "false").
  capabilities?: string[]
  /**
   * The `think` values the model accepts and its default, on current Ollama.
   * Unvalidated server data: read it through `resolveOllamaReasoningSupport`.
   */
  thinking?: { values?: unknown[]; default?: unknown }
}

export type DefaultProviderShowResponse = OllamaShowResponse

export interface OllamaTagsResponse {
  models: OllamaModel[]
}

export type DefaultProviderTagsResponse = OllamaTagsResponse

export interface OllamaErrorResponse {
  error: string
}

export type DefaultProviderErrorResponse = OllamaErrorResponse

export type ProviderModelDetails = DefaultProviderShowResponse & {
  /** Controls resolved by the provider from its model details. */
  capabilityHints?: Pick<
    NonNullable<ProviderModel["capabilityHints"]>,
    "reasoning"
  >
}
export type ProviderModelListResponse = DefaultProviderTagsResponse

export interface ModelCheckResponse extends ChromeResponse {
  data?: {
    exists: boolean
  }
}

export interface PullStreamMessage {
  status?: string
  progress?: number
  done?: boolean
  error?: string | AppFailure
}
