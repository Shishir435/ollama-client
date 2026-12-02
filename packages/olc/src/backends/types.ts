/**
 * The backend port.
 *
 * Purpose: everything OpenAI-shaped — the HTTP surface, the tool-call correlation
 * ids, the parked-call registry, the suspend/resume handshake with the client —
 * belongs to the core and is the same for any agent runtime behind it. A backend
 * supplies only what is genuinely runtime-specific: how to reach it, what models it
 * has, how to make it able to call the client's tools, and how to read one turn.
 *
 * Contract for a new backend:
 *
 * - `startTurn` begins generation and returns a handle. It must not block until the
 *   turn finishes; `run` streams it.
 * - A backend that wants the client to execute a tool calls
 *   `context.callClientTool`. That promise resolves with the client's output, or
 *   rejects when the client never answers — it is the only channel, and the core
 *   decides how the call reaches the client.
 * - `run`/`resume` resolve `suspended` when `signals.suspended` settles, which is how
 *   the core says "a tool call is parked; hand this leg back to the client".
 * - `resume` must call `signals.releaseToolResults` once it is ready to receive
 *   continued output. Releasing earlier can let a continuation arrive before the
 *   backend is listening.
 */
import type { ProxyOptions } from "../config.js"
import type { Router } from "../core/http.js"
import type {
  OpenAIMessage,
  ProxyConfig,
  ProxyLogger,
  ReasoningEffort,
  RetryAsync,
  ToolResultMessage
} from "../types.js"

/** One model, in the shape an OpenAI-compatible catalog publishes. */
export interface CatalogModel {
  id: string
  object: "model"
  created: number
  owned_by: string
  name: string
  context_length?: number
  max_tokens?: number
  input_modalities: string[]
  /** Output modalities the backend can return through its public API. */
  output_modalities?: string[]
  supported_parameters: string[]
  capabilities: {
    function_calling: boolean
    vision: boolean
    reasoning: boolean
    image_generation?: boolean
  }
  reasoning?: {
    supported_efforts: ReasoningEffort[]
    default_effort?: ReasoningEffort
  }
  status?: string
}

export interface ClientToolInvocation {
  /** The backend's own turn id, as returned by `startTurn`. */
  turnId: string
  tool: string
  args: unknown
  signal?: AbortSignal
}

export interface BackendContext {
  config: ProxyConfig
  /** Command-line options, for a backend to resolve its own settings from. */
  options: ProxyOptions
  /** Config-file options, ranked below the environment by convention. */
  fileOptions: ProxyOptions
  log: ProxyLogger
  retryAsync: RetryAsync
  /** Ask the connected client to run one of its own tools and await the result. */
  callClientTool: (invocation: ClientToolInvocation) => Promise<string>
}

/**
 * Token counts for a whole turn, as the runtime reported them.
 *
 * Sent once, with the answer that completes the turn. A leg that parks on a
 * client tool carries none: both runtimes report a model call's tokens only
 * after its tools answer, so a parked leg could only offer a partial count.
 */
export interface TurnUsage {
  /** Every input token, cached ones included, as OpenAI counts `prompt_tokens`. */
  promptTokens: number
  /** Every output token, reasoning included, as OpenAI counts `completion_tokens`. */
  completionTokens: number
  cachedPromptTokens?: number
  reasoningTokens?: number
  /** The runtime's own cost estimate in USD, when it prices the model. */
  cost?: number
}

/** A web page the runtime's own search consulted while answering. */
export interface TurnSource {
  url: string
  title?: string
}

export interface TurnStreamHandlers {
  onText: (delta: string) => void
  onReasoning: (delta: string) => void
  /** A complete base64 image produced by the runtime. */
  onImage?: (image: GeneratedImage) => void
  /** Backend-specific extras a client may ignore, such as OpenCode patches. */
  onAuxiliary?: (payload: unknown) => void
}

/**
 * A failure the runtime classified. `status` is the HTTP status the upstream
 * service answered with, when it said; a client that reads 429 backs off where
 * a bare 502 told it nothing.
 */
export interface TurnError {
  message: string
  type: string
  status?: number
  retryAfterSeconds?: number
  /**
   * A machine-readable reason a client can act on without reading `message`.
   * `upstream_auth_required`: the backend the proxy relays to is not signed
   * in, so nothing the client sends can fix it.
   */
  code?: string
}

export interface TurnRunSignals {
  /** Settles when the core parks a client tool call for this turn. */
  suspended: Promise<void>
  /** Whether a call is already parked but not yet announced to the client. */
  hasUnannouncedToolCalls: () => boolean
  /** Hand the client's tool results to the parked calls. Resume only. */
  releaseToolResults?: () => void
  /**
   * Aborted when the core has ended this request — its deadline passed or its
   * caller left. A backend must stop reading the turn when it fires: the core
   * holds its single-flight slot until `run`/`resume` settles, so a read that
   * ignores this is what turns one stuck turn into a proxy that serves nobody.
   */
  abort?: AbortSignal
}

export type TurnResult =
  | {
      status: "completed"
      content: string
      reasoning: string
      images?: GeneratedImage[]
      /** Pages the runtime's native web search consulted, most relevant first. */
      sources?: TurnSource[]
      /** The whole turn's usage, across every leg it took. */
      usage?: TurnUsage
      finish?: string | null
    }
  | { status: "suspended" }
  | { status: "failed"; error: TurnError }

export interface BackendTurn {
  readonly id: string
  run: (
    handlers: TurnStreamHandlers,
    signals: TurnRunSignals
  ) => Promise<TurnResult>
  resume: (
    results: ToolResultMessage[],
    handlers: TurnStreamHandlers,
    signals: TurnRunSignals
  ) => Promise<TurnResult>
  abort: () => Promise<void>
  dispose: () => Promise<void>
}

export interface StartTurnInput {
  requestId: string
  model: { providerId: string; modelId: string }
  messages: OpenAIMessage[]
  /** The request's OpenAI `tools` array, unmodified. */
  tools: unknown
  /** Canonical explicit effort. Undefined means use the runtime default. */
  reasoningEffort?: ReasoningEffort
}

export interface GeneratedImage {
  /** Raw base64 bytes, without a data-URL prefix. */
  b64Json: string
  revisedPrompt?: string
}

export interface GenerateImageInput {
  requestId: string
  model: { providerId: string; modelId: string }
  prompt: string
  signal?: AbortSignal
}

/** A caller-controlled option was valid JSON but invalid for this backend. */
export class BackendInputError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "BackendInputError"
  }
}

export type ResolvedModel =
  | { providerId: string; modelId: string }
  | { error: string }

/**
 * What a backend can say about itself for the proxy's `/health` body.
 *
 * `/health` is authentication-exempt, so this may carry counts, flags and
 * codes only — never session ids, prompt text or credentials.
 */
export interface BackendHealth {
  /** Whether this proxy started the runtime rather than adopting a running one. */
  managed: boolean
  /** Whether the client-tool bridge is usable for this runtime right now. */
  bridge: {
    enabled: boolean
    /** Whether the plugin runtime this proxy's plugin needs was linked. */
    pluginLinked: boolean
    /**
     * Whether the running runtime is known to have loaded this proxy's plugin
     * entry. `null` means it could not be determined.
     */
    pluginConfirmed: boolean | null
  }
}

export interface AgentBackend {
  readonly id: string
  /** Start or adopt the runtime. Called before the first turn of a request. */
  ensureReady: () => Promise<void>
  listModels: () => Promise<CatalogModel[]>
  /** Turn a client-supplied model id into a routable provider and model. */
  resolveModel: (requested: unknown) => Promise<ResolvedModel>
  startTurn: (input: StartTurnInput) => Promise<BackendTurn>
  /** Generate images through a runtime-native image operation, when available. */
  generateImage?: (input: GenerateImageInput) => Promise<GeneratedImage[]>
  /** The live turn with this id, if the backend still holds it. */
  findTurn: (turnId: string) => BackendTurn | undefined
  /** Routes only this backend needs, such as a callback its runtime posts to. */
  registerRoutes?: (router: Router) => void
  /** Liveness details for `/health`. Reported as-is; nothing is inferred. */
  inspect?: () => BackendHealth
  shutdown: () => Promise<void>
}

export type BackendFactory = (context: BackendContext) => AgentBackend
