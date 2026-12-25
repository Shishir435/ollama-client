/**
 * OpenCode backend adapter.
 *
 * What is OpenCode-specific and therefore lives here: starting or adopting the
 * server, its catalog shape, the plugin that registers the client's tools, the
 * per-turn tool enable/disable map, and reading a turn from its event feed. The
 * OpenAI wire format, the parked-call registry and the suspend/resume handshake
 * belong to the core and are shared with any other backend.
 *
 * Lifecycle of a tool call here: OpenCode's agent calls a plugin tool, the plugin
 * posts to this adapter's bridge route, and the adapter hands it to
 * `context.callClientTool`. That promise stays pending — with the OpenCode turn
 * blocked on it — until the core releases it with the client's result.
 */

import { createOpencodeClient } from "@opencode-ai/sdk"
import { createOpencodeClient as createOpencodeV2Client } from "@opencode-ai/sdk/v2"
import { bindRequestAbort, type Router, sendJson } from "../../core/http.js"
import {
  buildPromptParts,
  buildToolFlags,
  type PromptPart
} from "../../core/openai-wire.js"
import { hasUsage } from "../../core/usage.js"
import type { ToolResultMessage } from "../../types.js"
import { isRecord, withTimeout } from "../../util.js"
import {
  type AgentBackend,
  type BackendContext,
  type BackendHealth,
  BackendInputError,
  type BackendTurn,
  type CatalogModel,
  type StartTurnInput,
  type TurnResult,
  type TurnRunSignals,
  type TurnSource,
  type TurnStreamHandlers,
  type TurnUsage
} from "../types.js"
import {
  collectModels,
  collectV2Models,
  mergeReasoningMetadata,
  resolveModelId,
  resolveReasoningVariant
} from "./catalog.js"
import { resolveOpencodeConfig } from "./config.js"
import {
  collectOpencodeSources,
  readOpencodeFailureStatus,
  readOpencodeUsage
} from "./evidence.js"
import {
  FREE_TIER_REFUSAL_TYPE,
  freeTierRefusalMessage,
  isFreeTierRefusal
} from "./free-tier-refusal.js"
import { createBackendSupervisor } from "./server.js"
import { ToolManifest } from "./tool-manifest.js"
import {
  createTurnReader,
  type MessageFailure,
  type TurnOutcome
} from "./turn-events.js"
import { routeOpencodeWebSearch } from "./web-search.js"

const TOOL_IDS_CACHE_TTL_MS = 60_000
const MODEL_CATALOG_CACHE_TTL_MS = 30_000
/** How long reading a settled leg's usage and sources may take; loopback. */
const EVIDENCE_READ_TIMEOUT_MS = 5_000
/**
 * How long a session's own control calls may take. Aborting or deleting a
 * session is a loopback request; one that has not answered by now is a wait
 * with nothing behind it, and it happens on the path that frees the proxy's
 * single-flight slot.
 */
const SESSION_CONTROL_TIMEOUT_MS = 5_000
/** How long the running server's config is trusted before it is read again. */
const SERVER_CONFIG_CACHE_TTL_MS = 30_000

interface PromptBody {
  model: { providerID: string; modelID: string }
  system?: string
  agent?: string
  variant?: string
  tools: Record<string, boolean>
  parts: PromptPart[]
}

/**
 * The SDK client returns an HTTP refusal as `{ error }` instead of throwing,
 * so a refused delete used to log "Session cleaned up" and leave the session
 * on the server — the blind spot that hid the Codex backend's leak, where a
 * cleanup call was refused on every turn and nothing said so.
 */
export const assertSessionControl = (result: unknown, action: string): void => {
  if (!result || typeof result !== "object" || !("error" in result)) return
  const { error, response } = result as {
    error?: unknown
    response?: { status?: number }
  }
  if (error === undefined || error === null) return
  throw new Error(
    `OpenCode refused session ${action}${response?.status ? ` (HTTP ${response.status})` : ""}`
  )
}

/**
 * A failed turn as the core answers it. Zen's free-tier gate keeps its own
 * 403 and a message naming the model, so it is not reported as a proxy that
 * is down; anything else carries whatever status OpenCode reported.
 */
const failedTurn = (failure: MessageFailure, model: string): TurnResult =>
  isFreeTierRefusal(failure)
    ? {
        status: "failed",
        error: {
          message: freeTierRefusalMessage(model),
          type: FREE_TIER_REFUSAL_TYPE,
          status: 403
        }
      }
    : {
        status: "failed",
        error: {
          message:
            failure.data?.message ??
            failure.message ??
            "OpenCode provider error",
          type: failure.name ?? "OpenCodeError",
          ...readOpencodeFailureStatus(failure)
        }
      }

export const createOpencodeBackend = (
  context: BackendContext
): AgentBackend => {
  const { config, log, retryAsync } = context
  const opencode = resolveOpencodeConfig({
    options: context.options,
    fileOptions: context.fileOptions,
    port: config.PORT
  })
  const client = createOpencodeClient({
    baseUrl: opencode.OPENCODE_SERVER_URL
  })
  const v2Client = createOpencodeV2Client({
    baseUrl: opencode.OPENCODE_SERVER_URL
  })
  const turnReader = createTurnReader({ client, log, retryAsync })
  const manifest = new ToolManifest({
    directory: opencode.PLUGIN_DIR,
    ownsDirectory: opencode.PLUGIN_DIR_IS_GENERATED,
    endpoint: config.BRIDGE_ENDPOINT,
    token: config.BRIDGE_TOKEN,
    log: (message) => console.warn(`[Proxy] ${message}`)
  })
  const supervisor = createBackendSupervisor({
    config,
    opencode,
    manifest,
    log
  })
  const turns = new Map<string, OpencodeTurn>()

  let toolIdsCache: { ids: string[]; expiresAt: number } | null = null
  let catalogCache: { models: CatalogModel[]; expiresAt: number } | null = null
  let serverConfigCache: {
    confirmed: boolean
    pluginEntry: string
    expiresAt: number
  } | null = null
  let bridgeConfirmed: boolean | null = null
  let warnedAboutAdoptedServer = false

  const loadModels = async ({ force = false } = {}): Promise<
    CatalogModel[]
  > => {
    if (!force && catalogCache && catalogCache.expiresAt > Date.now()) {
      return catalogCache.models
    }
    let models: CatalogModel[] | null = null
    try {
      const response = await retryAsync(() => v2Client.v2.model.list(), {
        label: "v2.model.list"
      })
      const data = (response as { data?: { data?: unknown } })?.data?.data
      if (Array.isArray(data)) models = collectV2Models(data)
    } catch (error) {
      log("OpenCode v2 model catalog unavailable; using legacy catalog", {
        message: (error as Error).message
      })
    }

    if (models === null) {
      const response = await retryAsync(() => client.config.providers(), {
        label: "config.providers"
      })
      const providers = (response as { data?: { providers?: unknown } })?.data
        ?.providers
      models = collectModels(providers)
    } else {
      try {
        const response = await retryAsync(() => client.config.providers(), {
          label: "config.providers.reasoning"
        })
        const providers = (response as { data?: { providers?: unknown } })?.data
          ?.providers
        models = mergeReasoningMetadata(models, collectModels(providers))
      } catch (error) {
        log("OpenCode legacy reasoning metadata unavailable", {
          message: (error as Error).message
        })
      }
    }
    /**
     * An empty catalog is not an answer, so it is never cached.
     *
     * A backend that is up has not necessarily finished discovering its
     * providers — reading auth, loading config — and until it has,
     * `config.providers()` answers with nothing. Storing that for the TTL
     * turned one unlucky read into thirty seconds of a proxy confidently
     * reporting that its runtime has no models, which is what the extension's
     * model menu then shows: a provider that lists nothing. Every later
     * request inside the window was served the same empty answer from memory
     * without asking again, which is why the catalog appeared to fix itself
     * only after something else had spent the window.
     *
     * It is the rule the extension already keeps for provider metadata —
     * empty means unknown, never a reported no — applied to the proxy's own
     * cache. Nothing is retried here and nothing waits: the empty answer is
     * returned as it stands, and the next caller asks the runtime again.
     */
    if (models.length > 0) {
      catalogCache = {
        models,
        expiresAt: Date.now() + MODEL_CATALOG_CACHE_TTL_MS
      }
    }
    return models
  }

  const loadToolIds = async ({ force = false } = {}): Promise<string[]> => {
    if (!force && toolIdsCache && toolIdsCache.expiresAt > Date.now()) {
      return toolIdsCache.ids
    }
    try {
      const response = await retryAsync(() => client.tool.ids(), {
        label: "tool.ids"
      })
      const data = (response as { data?: unknown })?.data
      const ids = Array.isArray(data) ? (data as string[]) : []
      toolIdsCache = { ids, expiresAt: Date.now() + TOOL_IDS_CACHE_TTL_MS }
      return ids
    } catch (error) {
      log("Could not read OpenCode's tool ids", {
        message: (error as Error).message
      })
      return toolIdsCache?.ids ?? []
    }
  }

  /**
   * Whether the running server is known to have loaded *this* proxy's plugin.
   *
   * A server this proxy spawned was told to load it, so nothing needs asking.
   * A server that was already running was told nothing by us: it may have been
   * started by another proxy, whose plugin is still loaded and still points at
   * that proxy's bridge endpoint and token. `tool.ids()` cannot tell the two
   * apart — the stale plugin registers the same tool names — so the running
   * server's own config is asked whether our plugin entry is among its
   * plugins. Anything other than a clear yes is a no.
   *
   * Follow-up: a nonce would answer this without trusting the config endpoint
   * — register a uniquely named tool in the manifest and look for it in
   * `tool.ids()` after a reload — at the cost of a plugin reload per proxy
   * start. Worth doing only if a runtime is found whose config omits plugins
   * supplied through `OPENCODE_CONFIG_CONTENT`.
   */
  const confirmPluginEntryLoaded = async (): Promise<boolean> => {
    if (supervisor.managedServer) return true
    if (
      serverConfigCache &&
      serverConfigCache.expiresAt > Date.now() &&
      serverConfigCache.pluginEntry === manifest.pluginEntry
    ) {
      return serverConfigCache.confirmed
    }
    let confirmed = false
    try {
      const response = await retryAsync(() => client.config.get(), {
        label: "config.get"
      })
      const plugins = (response as { data?: { plugin?: unknown } })?.data
        ?.plugin
      confirmed =
        Array.isArray(plugins) && plugins.includes(manifest.pluginEntry)
    } catch (error) {
      log("Could not read the running OpenCode server's config", {
        message: (error as Error).message
      })
    }
    serverConfigCache = {
      confirmed,
      pluginEntry: manifest.pluginEntry,
      expiresAt: Date.now() + SERVER_CONFIG_CACHE_TTL_MS
    }
    return confirmed
  }

  /**
   * Whether client tools may be offered to the model at all.
   *
   * Offering a tool whose every result is an error string is worse than
   * offering none: the model calls it, the stale plugin posts to whichever
   * proxy wrote the manifest it loaded, that proxy answers "no client is
   * attached to this session", and the model narrates the refusal as prose.
   * Saying so once, loudly, is the actionable answer.
   */
  const bridgeIsUsable = async (): Promise<boolean> => {
    if (!config.BRIDGE_ENABLED) return false
    const confirmed = await confirmPluginEntryLoaded()
    bridgeConfirmed = confirmed
    if (confirmed) return true
    if (!warnedAboutAdoptedServer) {
      warnedAboutAdoptedServer = true
      console.warn(
        `[Proxy] The OpenCode server at ${opencode.OPENCODE_SERVER_URL} was already running and does not report this proxy's bridge plugin (${manifest.pluginEntry}) among its plugins, so client tools cannot reach this proxy and will not be offered to the model. Stop that server and let olc start its own, or restart it with this plugin entry in its config.`
      )
    }
    return false
  }

  /**
   * Publish the request's tools to the bridge plugin and report which of them
   * OpenCode actually registered. A tool OpenCode never registered is dropped from
   * the enabled set, so the model is never told about a tool it cannot call.
   */
  const syncBridgeTools = async (
    tools: unknown,
    requestId: string
  ): Promise<string[]> => {
    if (!(await bridgeIsUsable())) return []
    const { changed, names, installed } = manifest.sync(tools)
    if (changed && installed) {
      log("Bridge tool manifest changed", { requestId, names })
      try {
        await retryAsync(() => client.instance.dispose(), {
          label: "instance.dispose"
        })
      } catch (error) {
        console.warn(
          `[Proxy] Could not ask OpenCode to reload its plugins: ${(error as Error).message}`
        )
      }
    }
    if (names.length === 0) return []

    const registered = await loadToolIds({ force: changed })
    const missing = manifest.missingRegistrations(registered)
    if (missing.length > 0) {
      console.warn(
        `[Proxy] OpenCode did not register client tool(s): ${missing.join(", ")}. They will not be offered to the model.`
      )
    }
    return names.filter((name) => !missing.includes(name))
  }

  /**
   * One OpenCode session, driven leg by leg.
   *
   * A leg ends either with the assistant message settled or with a parked client
   * tool call. The session survives a parked call — that is what lets the client's
   * next request continue the same turn instead of replaying it.
   */
  class OpencodeTurn implements BackendTurn {
    readonly id: string
    /**
     * The prompt, until OpenCode has it. Released once sent: a parked agent
     * step would otherwise hold its screenshots for as long as it stays
     * parked.
     */
    private promptBody: PromptBody | null
    /** The model asked for, kept past the prompt so a refusal can name it. */
    private readonly model: string

    constructor(id: string, promptBody: PromptBody) {
      this.id = id
      this.promptBody = promptBody
      this.model = `${promptBody.model.providerID}/${promptBody.model.modelID}`
    }

    async run(
      handlers: TurnStreamHandlers,
      signals: TurnRunSignals
    ): Promise<TurnResult> {
      const promptBody = this.promptBody
      if (promptBody) {
        this.promptBody = null
        await retryAsync(
          () =>
            v2Client.session.promptAsync({
              sessionID: this.id,
              ...promptBody
            }),
          { label: "session.promptAsync", idempotent: false }
        )
      }
      return await this.readLeg(handlers, signals)
    }

    async resume(
      _results: ToolResultMessage[],
      handlers: TurnStreamHandlers,
      signals: TurnRunSignals
    ): Promise<TurnResult> {
      // The turn is already generating inside OpenCode, blocked on the parked tool
      // call. Nothing is re-prompted: the results are released once the event feed
      // is live again, and generation simply continues.
      return await this.readLeg(handlers, signals)
    }

    async abort(): Promise<void> {
      try {
        assertSessionControl(
          await withTimeout(
            client.session.abort({ path: { id: this.id } }),
            SESSION_CONTROL_TIMEOUT_MS,
            `session.abort(${this.id})`
          ),
          "abort"
        )
      } catch (error) {
        log("Session abort failed", {
          sessionId: this.id,
          message: (error as Error).message
        })
      }
    }

    async dispose(): Promise<void> {
      turns.delete(this.id)
      try {
        assertSessionControl(
          await withTimeout(
            client.session.delete({ path: { id: this.id } }),
            SESSION_CONTROL_TIMEOUT_MS,
            `session.delete(${this.id})`
          ),
          "delete"
        )
        log("Session cleaned up", { sessionId: this.id })
      } catch (error) {
        console.error(
          "[Proxy] Failed to clean up session:",
          (error as Error).message
        )
      }
    }

    /**
     * The whole session's usage and the pages its web tools read, for the
     * answer that completes the turn.
     *
     * Read once, after the turn settled, from the record the event feed and
     * the poll both agree on. Not read for a leg that parks: OpenCode writes a
     * step's tokens only once its tools answer, so a parked leg would report
     * the steps before it and not the one it is waiting in. Best effort and
     * bounded: a missing count must never cost the client its answer.
     */
    private async readEvidence(
      abortSignal?: AbortSignal
    ): Promise<{ usage?: TurnUsage; sources: TurnSource[] }> {
      if (abortSignal?.aborted) return { sources: [] }
      try {
        const entries = await withTimeout(
          turnReader.fetchSessionMessages(this.id),
          EVIDENCE_READ_TIMEOUT_MS,
          `session evidence(${this.id})`
        )
        const usage = readOpencodeUsage(entries)
        return {
          ...(hasUsage(usage) ? { usage } : {}),
          sources: collectOpencodeSources(entries)
        }
      } catch (error) {
        log("Session usage and sources unavailable", {
          sessionId: this.id,
          message: (error as Error).message
        })
        return { sources: [] }
      }
    }

    private async readLeg(
      handlers: TurnStreamHandlers,
      signals: TurnRunSignals
    ): Promise<TurnResult> {
      const abortSignal = signals.abort
      const pollOptions = {
        timeoutMs: config.REQUEST_TIMEOUT_MS,
        requireFinalOrContent: true,
        onProgress: (content: string, reasoning: string) => {
          if (reasoning) handlers.onReasoning(reasoning)
          if (content) handlers.onText(content)
        },
        onPatch: (payload: unknown) => handlers.onAuxiliary?.(payload),
        isSuspended: () => suspended,
        ...(abortSignal ? { abortSignal } : {})
      }
      let suspended = false
      void signals.suspended.then(() => {
        suspended = true
      })

      const stream = await turnReader.openEventStream(this.id, {
        timeoutMs: config.REQUEST_TIMEOUT_MS,
        firstDeltaTimeoutMs: opencode.EVENT_FIRST_DELTA_TIMEOUT_MS,
        idleTimeoutMs: opencode.EVENT_IDLE_TIMEOUT_MS,
        onDelta: (text, isReasoning) => {
          if (isReasoning) handlers.onReasoning(text)
          else handlers.onText(text)
        },
        onPatch: (payload) => handlers.onAuxiliary?.(payload),
        suspendPromise: signals.suspended,
        ...(abortSignal ? { abortSignal } : {})
      })

      try {
        signals.releaseToolResults?.()

        const collected = await stream.done.catch(
          (error: unknown) =>
            ({ streamError: error }) as { streamError: unknown }
        )

        let final: TurnOutcome
        if ("streamError" in collected) {
          log("Falling back to polling for this turn", {
            sessionId: this.id,
            reason: `error: ${(collected.streamError as Error).message}`
          })
          final = await turnReader.pollForAssistantResponseWithRetries(
            this.id,
            { ...pollOptions, alreadyStreamed: stream.streamed() },
            opencode.POLL_TIMEOUT_RETRIES
          )
        } else if (collected.suspended) {
          return { status: "suspended" }
        } else if (collected.noData || collected.idleTimeout) {
          log("Falling back to polling for this turn", {
            sessionId: this.id,
            reason: collected.noData ? "no event data" : "idle timeout"
          })
          final = await turnReader.pollForAssistantResponseWithRetries(
            this.id,
            { ...pollOptions, alreadyStreamed: stream.streamed() },
            opencode.POLL_TIMEOUT_RETRIES
          )
        } else {
          final = collected
        }

        if (final.suspended) return { status: "suspended" }

        if (final.error && !final.content && !final.reasoning) {
          return failedTurn(final.error, this.model)
        }

        const { usage, sources } = await this.readEvidence(abortSignal)
        return {
          status: "completed",
          content: final.content,
          reasoning: final.reasoning,
          ...(sources.length > 0 ? { sources } : {}),
          ...(usage ? { usage } : {}),
          finish: final.finish ?? null
        }
      } finally {
        stream.controller.abort()
      }
    }
  }

  return {
    id: "opencode",
    ensureReady: () => supervisor.ensureReady(),
    listModels: () => loadModels(),
    resolveModel: (requested) => resolveModelId(requested, () => loadModels()),

    startTurn: async (input: StartTurnInput): Promise<BackendTurn> => {
      const { parts, system } = buildPromptParts(input.messages)
      if (parts.length === 0) {
        throw new Error(
          "messages must include at least one non-system text message"
        )
      }

      const discoveredIds = await loadToolIds()
      const webSearch = routeOpencodeWebSearch({
        tools: input.tools,
        discoveredIds,
        operatorAllowedTools: opencode.ALLOW_OPENCODE_TOOLS
      })
      const bridgeNames = await syncBridgeTools(
        webSearch.bridgeTools,
        input.requestId
      )
      const flags = buildToolFlags({
        discoveredIds,
        bridgeNames,
        allowedNativeTools: webSearch.allowedNativeTools
      })

      let variant: string | undefined
      if (input.reasoningEffort) {
        const resolved = resolveReasoningVariant(
          await loadModels(),
          input.model,
          input.reasoningEffort
        )
        if ("error" in resolved) throw new BackendInputError(resolved.error)
        variant = resolved.variant
      }

      const created = await retryAsync(() => client.session.create(), {
        label: "session.create",
        idempotent: false
      })
      const sessionId = (created as { data?: { id?: string } })?.data?.id
      if (!sessionId) throw new Error("Failed to create an OpenCode session")

      const turn = new OpencodeTurn(sessionId, {
        model: {
          providerID: input.model.providerId,
          modelID: input.model.modelId
        },
        system: config.SYSTEM_PROMPT || system || undefined,
        agent: opencode.OPENCODE_AGENT || undefined,
        ...(variant ? { variant } : {}),
        tools: flags,
        parts
      })
      turns.set(sessionId, turn)
      log("Session created", {
        requestId: input.requestId,
        sessionId,
        model: `${input.model.providerId}/${input.model.modelId}`,
        nativeWebSearch: webSearch.native,
        bridgeTools: bridgeNames,
        parts: parts.length
      })
      return turn
    },

    findTurn: (turnId) => turns.get(turnId),

    inspect: (): BackendHealth => ({
      managed: supervisor.managedServer,
      bridge: {
        enabled: config.BRIDGE_ENABLED,
        pluginLinked: supervisor.pluginLinked,
        pluginConfirmed: config.BRIDGE_ENABLED
          ? supervisor.managedServer || bridgeConfirmed
          : null
      }
    }),

    registerRoutes: (router: Router) => {
      router.post(config.BRIDGE_PATH, async (request, response) => {
        if (!config.BRIDGE_ENABLED) {
          sendJson(response, 404, { error: "The tool bridge is disabled" })
          return
        }
        if (request.headers["x-olc-token"] !== config.BRIDGE_TOKEN) {
          sendJson(response, 401, { error: "Invalid bridge token" })
          return
        }

        const body = isRecord(request.body) ? request.body : {}
        const tool = typeof body.tool === "string" ? body.tool : ""
        const turnId = typeof body.sessionID === "string" ? body.sessionID : ""
        if (!tool) {
          sendJson(response, 400, { error: "A tool name is required" })
          return
        }
        if (!turns.has(turnId)) {
          sendJson(response, 409, {
            error: `No client is attached to session ${turnId}; the tool call cannot be delivered`
          })
          return
        }

        /**
         * The plugin's connection, read from the response: a request's own
         * `close` fires once its body is consumed, before this handler runs,
         * so a call OpenCode cancelled stayed parked for the whole bridge
         * deadline and could still be handed to the client.
         */
        const controller = bindRequestAbort(request, response)

        try {
          const output = await context.callClientTool({
            turnId,
            tool,
            args: body.arguments,
            signal: controller.signal
          })
          sendJson(response, 200, { output })
        } catch (error) {
          sendJson(response, 200, { error: (error as Error).message })
        }
      })
    },

    shutdown: async () => {
      for (const turn of turns.values()) await turn.dispose()
      supervisor.kill()
    }
  }
}
