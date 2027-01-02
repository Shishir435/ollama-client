/**
 * Shared tool-execution primitives used by both the native tool loop
 * (`stream-chat-with-tools.ts`) and the non-native prompt-based fallback
 * (`stream-chat-with-non-native-tools.ts`).
 *
 * These cover the parts that must behave identically regardless of how the model
 * requested the tool: timeout/abort racing, result trimming, image extraction,
 * and finalizing the `ToolRun` trace entry. Message formatting differs between
 * the two paths (native `tool`-role replies vs `<tool_response>` user turns), so
 * that is intentionally left to each caller.
 */

import { logger } from "@/lib/logger"
import { pageSummaryStyle } from "@/lib/page-summary/summary-request"
import { clipToTokens, IMAGE_TOKENS, textTokens } from "@/lib/prompt-budget"
import type {
  ToolCall,
  ToolContext,
  ToolRegistry,
  ToolResult,
  ToolResultProvenance,
  ToolRuntimePolicy
} from "@/lib/tools"
import { resolveToolRuntimePolicy } from "@/lib/tools"
import { hasAlwaysGrant } from "@/lib/tools/approval/approval-grants"
import {
  confirmationRequired,
  effectiveRisk
} from "@/lib/tools/approval/approval-policy"
import { isHiddenByConnectorScope } from "@/lib/tools/connector-scope"
import { splitBrowserRead } from "@/lib/tools/internal/browser-read-provenance"
import type { ChatMessage, ImageAttachment, ToolRun } from "@/types"
import { awaitToolConfirmation } from "./tool-confirmation-registry"
import { hasSessionGrant } from "./tool-session-grants"

export interface PreparedToolCall {
  call: ToolCall
  run: ToolRun
  policy: ToolRuntimePolicy
  /**
   * Whether this call can depend on a standing approval grant. Low-risk tools
   * are authorization-independent and may be prepared together; every other
   * risk level must be prepared only after preceding tool results have updated
   * the turn's taint generation.
   */
  authorizationSensitive: boolean
  /**
   * Pause for explicit user approval before running. Resolved from the tool's
   * risk level and any standing grants (see `approval-policy.ts`), not a
   * per-tool boolean.
   */
  requiresConfirmation: boolean
  /** The "Allow for this chat" grant is keyed by chat and tool alone. */
  chatScopedGrant?: boolean
  /**
   * Normalized origin this call acts on, produced by the definition's own
   * `grantScopeResolver` (from the resolved target, never model text).
   * Undefined for tools without a resolver — their grants use the wildcard.
   */
  origin?: string
  /**
   * The definition declared a `grantScopeResolver`, so grants for this call
   * are origin-scoped: without a resolved origin, no grant is checked here
   * and none may be persisted on approval (fail closed).
   */
  originScoped: boolean
  /** Static fallback used when the tool result does not classify itself. */
  resultProvenance: ToolResultProvenance
  /** Running the call twice does nothing a single run would not. */
  repeatable: boolean
  /** The worker died while this call ran; see `wasInterrupted`. */
  interrupted?: boolean
  /** A connector may finish a remote action after its request is aborted. */
  isConnector: boolean
}

/** The id a call's approval and trace entry go by; see `ToolCall.runId`. */
export const runIdOf = (call: ToolCall): string => call.runId ?? call.id

/** Copies of a round's calls, so the message sent back keeps only `id`. */
export const withRunIds = (calls: ToolCall[]): ToolCall[] =>
  calls.map((call) => ({ ...call, runId: crypto.randomUUID() }))

/** Raw fallback label when the reasoning trace has no translated tool id. */
export const labelForTool = (name: string): string => name

/**
 * Check whether a call may join an in-flight parallel group without consulting
 * approval grants. This intentionally inspects only static definition policy;
 * authorization-sensitive calls are prepared after preceding results have
 * advanced the durable taint generation.
 */
export const isAuthorizationIndependentParallelCall = async (
  registry: ToolRegistry,
  call: ToolCall,
  toolResultMaxChars?: number
): Promise<boolean> => {
  const definition = await registry.getDefinition(call.name)
  const policy = resolveToolRuntimePolicy(
    definition,
    toolResultMaxChars !== undefined
      ? { maxResultChars: toolResultMaxChars }
      : undefined
  )
  return policy.parallelizable && effectiveRisk(definition) === "low"
}

/** Bound the call and let a connector's transport share that deadline. */
const callWithTimeout = (
  run: (signal: AbortSignal) => Promise<ToolResult>,
  name: string,
  timeoutMs: number,
  isConnector: boolean,
  signal?: AbortSignal
): Promise<ToolResult> => {
  const stopped = `Tool "${name}" was stopped by the user.`
  if (signal?.aborted)
    return Promise.resolve({ content: stopped, isError: true })

  const controller = new AbortController()
  const outcomeWarning = isConnector
    ? " It may already have run. Check with the user before retrying."
    : ""
  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined
  const interrupted = new Promise<ToolResult>((resolve) => {
    const stop = (content: string) => {
      resolve({ content: content + outcomeWarning, isError: true })
      controller.abort(signal?.reason)
    }
    timer = setTimeout(
      () => stop(`Tool "${name}" timed out after ${timeoutMs / 1000}s.`),
      timeoutMs
    )
    onAbort = () => stop(stopped)
    signal?.addEventListener("abort", onAbort, { once: true })
  })

  return Promise.race([run(controller.signal), interrupted]).finally(() => {
    clearTimeout(timer)
    if (onAbort) signal?.removeEventListener("abort", onAbort)
  })
}

/** Under this a result says too little to be worth its place. */
const MIN_RESULT_TOKENS = 100
/** Kept back for the note that says a result was cut. */
const NOTE_TOKENS = 60
const NO_ROOM_NOTE =
  "[The conversation has filled the model's context window, so this result was left out. Answer from what is already here and tell the user that a new chat or a larger context size would make room.]"

/** Trim a tool result to its caps, appending a model-visible note. */
const trimToolResult = (
  content: string,
  maxChars: number,
  maxTokens: number
): string => {
  const capped = content.slice(0, maxChars)
  const kept =
    maxTokens === Infinity
      ? capped
      : clipToTokens(capped, maxTokens - NOTE_TOKENS)
  const reason =
    kept.length < capped.length
      ? "which is what the model's context window has room for."
      : "to keep responses fast. The user can change this limit in Settings → Context."
  return `${kept}\n\n[Tool result trimmed to ${kept.length} characters${kept.length < capped.length ? "," : ""} ${reason}]`
}

/** Fit a result into the characters the user allows and the tokens left. */
const fitToolResult = async (
  toolName: string,
  result: ToolResult,
  { maxChars, maxTokens }: { maxChars: number; maxTokens: number },
  ctx: ToolContext
): Promise<{ content: string; truncated: boolean }> => {
  const { content } = result
  const tokens = maxTokens === Infinity ? 0 : textTokens(content)
  if (content.length <= maxChars && tokens <= maxTokens)
    return { content, truncated: false }
  if (maxTokens < MIN_RESULT_TOKENS)
    return { content: NO_ROOM_NOTE, truncated: true }
  /**
   * Characters say little about tokens outside English, so how many passages
   * fit is worked out from this very page. A passage can still be denser.
   */
  const passages = await matchingPassages(
    toolName,
    result,
    tokens > maxTokens
      ? Math.min(maxChars, Math.floor((content.length * maxTokens) / tokens))
      : maxChars,
    ctx
  )
  if (passages === undefined)
    return {
      content: trimToolResult(content, maxChars, maxTokens),
      truncated: true
    }
  return {
    content:
      maxTokens === Infinity ? passages : clipToTokens(passages, maxTokens),
    truncated: true
  }
}

/** A passage of the page search is up to about this long. */
const PASSAGE_CHARS = 900
const GAP = "\n\n[…]\n\n"

/**
 * The first pages of a long read rarely hold what was asked. When the question
 * is known, its passages go to the model instead, in the order of the page.
 */
const matchingPassages = async (
  toolName: string,
  result: ToolResult,
  maxChars: number,
  { question, signal }: ToolContext
): Promise<string | undefined> => {
  const page = splitBrowserRead(toolName, result.content)
  /** A summary has no passages of its own. */
  if (!page || !question || result.isError || pageSummaryStyle(question, true))
    return undefined
  const intro = `${page.note}\n\n[The page is longer than one result may be. These are its passages closest to the question, in page order; the rest was left out.]\n\n`
  const room = maxChars - intro.length
  const topK = Math.floor(room / PASSAGE_CHARS)
  if (topK < 2) return undefined
  try {
    const { retrieveContextFromSources } =
      await import("@/application/context/rag")
    const { sources } = await retrieveContextFromSources(
      question,
      [
        {
          id: "page",
          title: result.sources?.[0]?.title ?? "",
          content: page.text
        }
      ],
      { topK, maxTokens: room, ...(signal ? { signal } : {}) }
    )
    const passages: typeof sources = []
    let used = 0
    for (const source of sources) {
      const size = source.content.length + GAP.length
      if (used + size > room) continue
      used += size
      passages.push(source)
    }
    return passages.length
      ? intro +
          passages
            .sort((a, b) => (a.chunkIndex ?? 0) - (b.chunkIndex ?? 0))
            .map(({ content }) => content)
            .join(GAP)
      : undefined
  } catch (error) {
    signal?.throwIfAborted()
    logger.debug("Searching a long page read failed", "toolExecution", {
      error
    })
    return undefined
  }
}

/** Decoded byte size of a base64 string (no decoding), accounting for padding. */
const base64ByteSize = (base64: string): number => {
  if (!base64) return 0
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0
  return Math.floor((base64.length * 3) / 4) - padding
}

/**
 * Turn a tool result's images into a follow-up user message, the only role that
 * carries images on Ollama / OpenAI-compatible providers. Returns undefined when
 * the tool produced no images.
 */
export const buildImageMessage = (
  call: ToolCall,
  result: ToolResult
): ChatMessage | undefined => {
  if (!result.images?.length) return undefined
  const images: ImageAttachment[] = result.images.map((image, index) => ({
    imageId: `${runIdOf(call)}:image:${index}`,
    fileName: `${call.name}-${index}.${image.mimeType === "image/png" ? "png" : "jpg"}`,
    mimeType: image.mimeType,
    // Decoded byte size — `base64.length` would overstate it by ~33%.
    size: base64ByteSize(image.base64),
    base64: image.base64
  }))
  return {
    role: "user",
    content: `Image result from the "${call.name}" tool:`,
    images
  }
}

/** Build a running trace entry + resolved policy for a requested tool call. */
export const prepareToolCall = async (
  registry: ToolRegistry,
  call: ToolCall,
  toolResultMaxChars?: number,
  ctx?: ToolContext
): Promise<PreparedToolCall> => {
  const registered = await registry.getDefinition(call.name)
  /**
   * A tool the chat switched off is treated as unknown: it carries no risk, so
   * the user is never asked to approve a call that cannot run.
   */
  const definition = isHiddenByConnectorScope(registered, ctx)
    ? undefined
    : registered
  const policy = resolveToolRuntimePolicy(
    definition,
    toolResultMaxChars !== undefined
      ? { maxResultChars: toolResultMaxChars }
      : undefined
  )
  // Low risk never prompts — skip the grant lookup (a storage read) entirely,
  // which is the hot path for read-only tools.
  // A call whose arguments can't be read never runs, so there is nothing to ask.
  const risk = call.argumentsUnreadable ? "low" : effectiveRisk(definition)
  const taintGeneration = ctx?.taintGeneration ?? 0
  const originScoped = Boolean(definition?.grantScopeResolver)
  let origin: string | undefined
  if (risk !== "low" && definition?.grantScopeResolver) {
    try {
      origin = await definition.grantScopeResolver(call.arguments, ctx ?? {})
    } catch {
      // Resolution failure must not widen the grant to the wildcard — leave
      // origin undefined so no standing grant matches and the call re-prompts.
      origin = undefined
    }
  }
  // An origin-scoped tool without a resolved origin matches no grant at all;
  // checking the wildcard key here would resurrect exactly the over-broad
  // grants this scoping exists to prevent.
  const grantsApply = !originScoped || origin !== undefined
  const chatScoped = definition?.sessionGrantScope === "chat"
  const demand =
    risk !== "low" && definition?.confirmation
      ? await definition.confirmation(call.arguments, ctx ?? {})
      : undefined
  const requiresConfirmation =
    risk === "low"
      ? false
      : demand?.always === true ||
        confirmationRequired(definition, {
          hasSessionGrant:
            (chatScoped || grantsApply) &&
            (await hasSessionGrant(
              ctx?.sessionId,
              call.name,
              chatScoped ? { chat: true } : { origin, taintGeneration }
            )),
          hasAlwaysGrant:
            taintGeneration === 0 &&
            grantsApply &&
            (await hasAlwaysGrant(call.name, origin))
        })
  return {
    call,
    policy,
    authorizationSensitive: risk !== "low",
    requiresConfirmation,
    origin,
    originScoped,
    ...(chatScoped ? { chatScopedGrant: true } : {}),
    resultProvenance: definition?.resultProvenance ?? "trusted",
    repeatable: risk === "low" || definition?.repeatable === true,
    isConnector: definition?.connectorId !== undefined,
    run: {
      toolId: call.name,
      callId: runIdOf(call),
      label: labelForTool(call.name),
      displayNameKey: definition?.displayNameKey,
      iconKey: definition?.iconKey,
      category: definition?.category,
      risk: definition?.risk,
      taintGeneration,
      origin,
      status: "running",
      startedAt: Date.now(),
      args:
        call.arguments && Object.keys(call.arguments).length > 0
          ? call.arguments
          : undefined,
      ...(demand?.summary ? { confirmationSummary: demand.summary } : {}),
      ...(demand?.notes?.length ? { confirmationNotes: demand.notes } : {})
    }
  }
}

/**
 * Execute a prepared tool call and finalize its trace entry. Runs the tool with
 * a timeout/abort race (or short-circuits when the policy disables it), trims
 * the result to the policy cap, and mutates `prepared.run` with the outcome
 * (status, preview, sources, truncation). Returns the raw result plus the
 * trimmed, model-visible content; the caller decides how to format it back into
 * the conversation.
 */
export const runPreparedToolCall = async (
  prepared: PreparedToolCall,
  registry: ToolRegistry,
  ctx: ToolContext,
  signal?: AbortSignal,
  /** Re-emit the trace so the UI reflects awaiting/running transitions live. */
  emitTrace?: () => void,
  /**
   * Force-persist resumable loop state after the trace enters
   * `awaiting-confirmation`, before the in-memory promise starts waiting.
   */
  persistAwaitingConfirmation?: () => Promise<void>,
  /** Force-persist that the call has begun, before it can have any effect. */
  persistStarted?: () => Promise<void>,
  /** Tokens the window has left for this result, asked once it is known. */
  tokenLimit: () => number = () => Infinity
): Promise<{ result: ToolResult; content: string }> => {
  const { call, policy, run } = prepared
  if (prepared.interrupted && !prepared.repeatable) {
    run.status = "error"
    run.executed = true
    run.completedAt = Date.now()
    run.error = `"${call.name}" was interrupted. It may already have run, so it was not run again. Check with the user before repeating it.`
    return { result: { content: run.error, isError: true }, content: run.error }
  }
  if (call.argumentsUnreadable) {
    run.status = "error"
    run.completedAt = Date.now()
    run.error = `The arguments for "${call.name}" were not a complete JSON object, so it was not run. Call it again with valid arguments.`
    return { result: { content: run.error, isError: true }, content: run.error }
  }
  /**
   * A repeated call can reuse an earlier run under the same fallback id, so a
   * past refusal must not outlive the call it described.
   */
  delete run.declined

  // Confirmation-gated tools pause for explicit user approval before running.
  // A denial (or an abort while waiting) returns a declined result to the model
  // instead of executing — the tool never runs without a yes.
  if (prepared.requiresConfirmation) {
    run.status = "awaiting-confirmation"
    emitTrace?.()
    await persistAwaitingConfirmation?.()
    const approved = await awaitToolConfirmation(
      runIdOf(call),
      {
        toolName: call.name,
        sessionId: ctx.sessionId,
        origin: prepared.origin,
        originScoped: prepared.originScoped,
        ...(prepared.chatScopedGrant ? { chatScoped: true } : {}),
        taintGeneration: run.taintGeneration
      },
      signal
    )
    if (!approved) {
      run.status = "error"
      run.completedAt = Date.now()
      run.error = "Declined by the user."
      run.declined = true
      emitTrace?.()
      const declined = "The user declined this action, so it was not performed."
      return { result: { content: declined, isError: true }, content: declined }
    }
    run.status = "running"
    emitTrace?.()
  }

  // Origin-scoped calls run with the origin the approval/grant named, so the
  // tool can verify its actual target still matches before acting.
  const runCtx: ToolContext = {
    ...ctx,
    toolCallId: runIdOf(call),
    ...(prepared.originScoped && prepared.origin
      ? { approvedOrigin: prepared.origin }
      : {}),
    ...(prepared.requiresConfirmation
      ? {
          userConfirmed: true,
          confirmedNotes: run.confirmationNotes ?? []
        }
      : {})
  }

  if (policy.enabled && !prepared.repeatable && persistStarted) {
    run.executed = true
    await persistStarted()
  }

  const rawResult = policy.enabled
    ? await callWithTimeout(
        (callSignal) => {
          run.executed = true
          return registry.call(
            call.name,
            call.arguments,
            prepared.isConnector ? { ...runCtx, signal: callSignal } : runCtx
          )
        },
        call.name,
        policy.timeoutMs,
        prepared.isConnector,
        signal ?? ctx.signal
      )
    : { content: `Tool "${call.name}" is disabled.`, isError: true }
  const result: ToolResult = {
    ...rawResult,
    provenance: rawResult.provenance ?? prepared.resultProvenance
  }

  let maxTokens = tokenLimit()
  const imageTokens = (result.images?.length ?? 0) * IMAGE_TOKENS
  if (imageTokens && maxTokens < imageTokens + MIN_RESULT_TOKENS) {
    delete result.images
    result.content = NO_ROOM_NOTE
  } else maxTokens -= imageTokens
  const { content, truncated } = await fitToolResult(
    call.name,
    result,
    { maxChars: policy.maxResultChars, maxTokens },
    runCtx
  )

  run.status = result.isError ? "error" : "done"
  run.completedAt = Date.now()
  // Use the trimmed content for the trace too, so the UI and the model see
  // the same capped payload.
  if (result.isError) run.error = content
  else run.resultPreview = content.slice(0, 240)
  if (result.sources?.length) {
    run.sources = result.sources.map((source, index) => ({
      ...source,
      id: `${runIdOf(call)}:${source.id ?? index}`
    }))
  }
  if (truncated) run.truncated = true

  return { result, content }
}
