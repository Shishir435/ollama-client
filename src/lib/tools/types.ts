import type {
  PageDocument,
  RetrievalPolicy
} from "@ollama-client/contracts/context"

/**
 * Provider-agnostic tool-calling domain types.
 *
 * These normalize the wire formats of the different providers (Ollama returns a
 * whole `message.tool_calls` array with parsed-object arguments; OpenAI streams
 * `delta.tool_calls` fragments with string arguments) into one shape the tool
 * runtime understands. The same normalization is the seam future tool *sources*
 * plug into — internal tools today, MCP servers later — so nothing downstream of
 * the registry needs to know where a tool came from.
 */

/** JSON Schema for a tool's arguments. Kept loose; providers pass it through. */
export interface ToolParameterSchema {
  type: "object"
  properties: Record<string, unknown>
  required?: string[]
  /** Client-owned annotations. JSON Schema consumers ignore unknown keywords. */
  "x-ollama-client-web-search"?: {
    source: "auto" | "client" | "native"
    mode: "cached" | "indexed" | "live"
  }
}

export type ToolCategory =
  | "browser"
  | "knowledge"
  | "files"
  | "selection"
  | "web"
  | "system"
  | "external"

/**
 * Drives the approval policy (see `approval/approval-policy.ts`):
 * - low:      read-only — runs automatically
 * - medium:   leaves a trace (opens tabs, schedules) — confirm once per chat
 * - high:     mutates data — confirm each call, "always allow" available
 * - critical: submit/purchase/auth-adjacent — always confirm, never grantable
 */
export type ToolRiskLevel = "low" | "medium" | "high" | "critical"

/**
 * Trust assigned to content returned by a tool.
 *
 * `web-untrusted` covers page-, search-, history-, bookmark-, selection-, and
 * user-document-derived text. Once such content enters a turn, approval grants
 * created before that point must not authorize later egress-capable calls.
 */
export type ToolResultProvenance = "trusted" | "web-untrusted"

export type ToolRequirement =
  | "tabs"
  | "storage"
  | "selection"
  | "network"
  /** Tool returns image content; only offer it to vision-capable models. */
  | "vision"

export interface ToolRuntimePolicy {
  timeoutMs: number
  maxResultChars: number
  cacheable: boolean
  parallelizable: boolean
  enabled: boolean
}

export type ToolRuntimePolicyOverrides = Partial<ToolRuntimePolicy>

/** A tool the model may call, in normalized form. */
export interface ToolDefinition {
  /**
   * Provider-safe, registry-unique name. Must match `^[a-zA-Z0-9_-]{1,64}$`
   * (both Ollama and OpenAI constrain function names). For sources that can emit
   * arbitrary names (e.g. MCP), the source is responsible for sanitizing.
   */
  name: string
  description: string
  parameters: ToolParameterSchema
  displayNameKey?: string
  descriptionKey?: string
  /**
   * The MCP connector serving this tool. A chat can switch a connector off, and
   * that choice filters on this id when tools are offered and again when one is
   * called, so a name the model remembers or invents cannot reach it.
   */
  connectorId?: string
  category?: ToolCategory
  iconKey?: string
  risk?: ToolRiskLevel
  cacheable?: boolean
  requires?: ToolRequirement[]
  runtime?: ToolRuntimePolicyOverrides
  /**
   * Static trust classification for this tool's successful and error output.
   * Defaults to `trusted`; tools that return page-controlled or document text
   * must opt into `web-untrusted`.
   */
  resultProvenance?: ToolResultProvenance
  /**
   * Require an explicit per-call user approval before this tool runs. Set on
   * destructive/irreversible actions (deletes, cancels). The tool loop pauses
   * and surfaces an inline Allow/Deny prompt; a denial returns a declined result
   * to the model instead of executing.
   */
  requiresConfirmation?: boolean
  /**
   * Running this tool twice changes nothing, although its risk is not low. A
   * call cut short by a worker restart may then simply run again.
   */
  repeatable?: boolean
  /**
   * For site-acting tools: derive the normalized origin this call acts on
   * (`new URL(target).origin`) from the tool's OWN resolved target — the
   * actual tab URL, never model-provided text. Declaring a resolver makes
   * every approval grant for this tool origin-scoped: a wildcard `*` grant no
   * longer matches, and when the origin cannot be resolved no grant is
   * checked or persisted (fail closed — the call just re-prompts). Tools
   * without a resolver intentionally keep the wildcard (they act on no
   * specific site).
   */
  /**
   * `chat` keys this tool's "Allow for this chat" grant by chat and tool
   * alone: neither the site nor a later page read withdraws it. Only for a
   * tool whose `confirmation` asks with `always` whenever its input could
   * carry page text, since that is what the taint generation stood for.
   */
  sessionGrantScope?: "chat"
  grantScopeResolver?: (
    args: Record<string, unknown>,
    ctx: ToolContext
  ) => Promise<string | undefined> | string | undefined
  /**
   * What this particular call's approval must be. `always` asks even where a
   * grant would have covered the call — a grant was given for the input the
   * turn had then, and some inputs change what the call can carry. `summary`
   * and `notes` are shown in the prompt. Never lowers a risk: a call that
   * needs no approval by its risk is not asked about because of this.
   */
  confirmation?: (
    args: Record<string, unknown>,
    ctx: ToolContext
  ) => Promise<ToolConfirmationDemand> | ToolConfirmationDemand
}

export interface ToolConfirmationDemand {
  always?: boolean
  summary?: string
  /** Translation keys, rendered in the prompt as they are. */
  notes?: string[]
}

/** A model's request to invoke a tool, normalized across providers. */
export interface ToolCall {
  /** Provider-supplied id when present, else synthesized by the adapter. */
  id: string
  name: string
  /** Parsed argument object (never a raw JSON string). */
  arguments: Record<string, unknown>
  /** What the model sent was not an argument object, so `arguments` is empty. */
  argumentsUnreadable?: boolean
  /**
   * The app's own id for this call, unique across the turn. Some servers reuse
   * `id` in every round (`call_0`), which is right on the wire and wrong for
   * telling an approval or an interrupted run from an earlier one.
   */
  runId?: string
}

export interface ToolResultSource {
  /** Stable per-run source id for UI lookup. */
  id?: string | number
  title: string
  url?: string
  excerpt?: string
  /** Publication date/age when the backend reports it (helps judge recency). */
  publishedAt?: string
  /** Search engine / site label the backend reports. */
  source?: string
  /** Relevance score from the backend, when provided. */
  score?: number
  /** Result category, when provided. */
  category?: string
  /**
   * Whether this source was included in the content handed to the model.
   * Search tools may surface more results than they feed the model (capped),
   * so the UI can show "used" vs "also found" — false/undefined = not sent.
   */
  used?: boolean
  /** The excerpt is from the page itself, not the search engine's summary. */
  read?: boolean
}

/** An image a tool produced, to be shown to a vision model. */
export interface ToolResultImage {
  /** Raw base64, no `data:` prefix (matches `ImageAttachment.base64`). */
  base64: string
  mimeType: string
}

/** The outcome of executing a tool, fed back to the model as a `tool` message. */
export interface ToolResult {
  /** Plain-text content handed back to the model. */
  content: string
  /** Trust classification applied before the result re-enters model context. */
  provenance?: ToolResultProvenance
  /** True when the tool failed; the content carries the error explanation. */
  isError?: boolean
  /** Provenance shown in the reasoning trace (what the tool looked at). */
  sources?: ToolResultSource[]
  /**
   * Images the tool produced (e.g. a screenshot). The tool loop forwards these
   * to the model as a follow-up user message, since `tool`-role messages can't
   * carry images on Ollama / OpenAI-compatible providers.
   */
  images?: ToolResultImage[]
}

/** Ambient context handed to a tool at call time. */
export interface ToolContext {
  /**
   * Connector ids this chat switched off. Read by the background from the
   * stored session, never from the request, and consulted at call time as well
   * as when tools are listed.
   */
  disabledConnectorIds?: readonly string[]
  retrievalPolicy?: RetrievalPolicy
  signal?: AbortSignal
  sessionId?: string
  model?: string
  /**
   * Monotonic per-turn generation. It advances whenever untrusted content
   * enters model context, invalidating grants created against earlier input.
   */
  taintGeneration?: number
  /**
   * The normalized origin the user's approval (or standing grant) was
   * resolved against, for origin-scoped tools. The target can change between
   * approval and execution (e.g. the user switches tabs while the prompt is
   * open), so the tool MUST re-check its actual target against this value and
   * refuse to act when they differ — the approval named this origin, not
   * whatever is active by the time the tool runs.
   */
  approvedOrigin?: string
  /** Set when the user approved this very call in a prompt. */
  userConfirmed?: boolean
  /**
   * The notes that prompt showed, when there was one. A tool that widens
   * what it does on a note's say-so reads it here, not from a second look
   * at settings that may have changed while the prompt was open.
   */
  confirmedNotes?: readonly string[]
  /** The id of the call being run, stable across a checkpointed restart. */
  toolCallId?: string
  /** The provider the turn is answered by. */
  providerId?: string
  /** The tab the side panel showed when the message was sent. */
  browserTabId?: number
  /** What the user typed, to pick the passages of a page too long to return. */
  question?: string
  /** Pages just read for this message, so a tab tool need not read them again. */
  pages?: PageDocument[]
}

/**
 * A source of tools. The internal source is one implementation; each future MCP
 * server is another. The registry treats them uniformly — it only needs to list
 * a source's tools and route a call to it.
 */
export interface ToolSource {
  /** Stable id, e.g. `"internal"` or `"mcp:<server>"`. */
  id: string
  /**
   * The source's list follows state that changes while the worker lives — a
   * setting the user can flip — so the registry must ask it every time rather
   * than reuse the first answer.
   */
  volatile?: boolean
  listTools(): Promise<ToolDefinition[]> | ToolDefinition[]
  callTool(
    name: string,
    args: Record<string, unknown>,
    ctx: ToolContext
  ): Promise<ToolResult>
}

/** A registered tool paired with the source that owns it. */
export interface RegisteredTool {
  definition: ToolDefinition
  sourceId: string
}
