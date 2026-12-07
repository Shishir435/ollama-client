import {
  MODEL_DISCOVERY_FAILURE,
  type ProviderDraftInput,
  type ProvidersIconsResult,
  type ProvidersListModelsRequest,
  type ProvidersListModelsResult,
  type ProvidersListRequest,
  type ProvidersListResult,
  type ProvidersProbeModelCapabilitiesRequest,
  type ProvidersProbeModelCapabilitiesResult,
  type ProvidersRemoveRequest,
  type ProvidersRemoveResult,
  type ProvidersSetEnabledRequest,
  type ProvidersSetEnabledResult,
  type ProvidersUpsertRequest,
  type ProvidersUpsertResult,
  type ProviderTestConnectionRequest,
  type ProviderTestConnectionResult,
  type PublicProviderConfig
} from "@ollama-client/contracts/provider-rpc"
import { supportsDNR } from "@/lib/browser-api"
import { ensureProviderOriginRule } from "@/lib/dnr-rules"
import { resolveEmbeddingPlan } from "@/lib/embeddings/embedding-strategy"
import { createAppError, isAbortError, isAppError } from "@/lib/error-utils"
import {
  addStrippedProviderOrigin,
  supportsOriginStripListener
} from "@/lib/firefox-origin-guard"
import { chatModelsOnly } from "@/lib/onboarding/chat-models"
import { diagnoseProviderConnectionFailure } from "@/lib/onboarding/provider-connection"
import type { ChatStreamMessage } from "@/types/chat"
import type { ProviderModel } from "@/types/model"
import { configuredEndpoint, resolveProviderBaseUrl } from "./base-url"
import { prepareBrowserModelHost } from "./browser-built-in/bridge"
import { browserModelError } from "./browser-built-in/errors"
import {
  probeReasoning,
  probeToolCalling,
  probeVision,
  setCapabilityProbe
} from "./capability-probe"
import { ProviderFactory } from "./factory"
import { ProviderManager } from "./manager"
import {
  clearModelCatalogSupport,
  isCatalogAbsentStatus
} from "./model-catalog-support"
import { discoverModels } from "./model-discovery"
import { resolveProviderBrand } from "./provider-brand"
import {
  clearAllProviderFavicons,
  clearProviderFavicon,
  isFaviconLookupEnabled,
  resolveProviderFavicon
} from "./provider-favicon"
import {
  resolveReasoningEffortSupport,
  withReasoningEffortSupport
} from "./reasoning-effort"
import {
  type LLMProvider,
  type ProviderConfig,
  ProviderId,
  ProviderServiceProfile,
  ProviderType
} from "./types"

/**
 * A draft's base URL is not saved yet, so the reconciled Origin rules do not
 * cover it, and an unsaved Ollama behind a proxy would answer the test's chat
 * probe with 403 that saving would then fix. Best effort: a test that runs
 * without the rule is still a test.
 *
 * Returns the release the caller runs once the test settles, so a URL the
 * user tried and never saved does not keep a rule. A configured provider's
 * origin keeps its rule; the guard decides that, not this caller.
 */
const coverDraftOrigin = async (
  config: ProviderConfig
): Promise<() => Promise<void>> => {
  const nothingToRelease = async () => undefined
  try {
    if (supportsDNR()) {
      return await ensureProviderOriginRule(resolveProviderBaseUrl(config))
    }
    if (supportsOriginStripListener()) {
      const release = addStrippedProviderOrigin(resolveProviderBaseUrl(config))
      return async () => release()
    }
  } catch {
    return nothingToRelease
  }
  return nothingToRelease
}

const releaseDraftOrigin = async (
  release: (() => Promise<void>) | undefined
): Promise<void> => {
  try {
    await release?.()
  } catch {
    /** The next reconcile replaces the whole set anyway. */
  }
}

/**
 * A provider id that no longer names a stored config. The RPC boundary reports
 * only this as `not_found`; an upstream 404 is the provider's answer, not ours.
 */
const PROVIDER_CONFIG_NOT_FOUND_KEY = "errors.rpc.not_found"
const PROVIDER_CONFIG_NOT_FOUND_TEXT =
  "That provider isn't set up any more. Choose it again in settings."

const providerTypeFromDraft = (
  type: ProviderDraftInput["type"]
): ProviderType => {
  switch (type) {
    case "browser":
      return ProviderType.BROWSER
    case "ollama":
      return ProviderType.OLLAMA
    case "openai":
      return ProviderType.OPENAI
    case "anthropic":
      return ProviderType.ANTHROPIC
    case "custom":
      return ProviderType.CUSTOM
  }
}

const serviceProfileFromDraft = (
  profile: ProviderDraftInput["serviceProfile"]
): ProviderServiceProfile | undefined => {
  switch (profile) {
    case "generic":
      return ProviderServiceProfile.GENERIC
    case "openai":
      return ProviderServiceProfile.OPENAI
    case "anthropic":
      return ProviderServiceProfile.ANTHROPIC
    case "openrouter":
      return ProviderServiceProfile.OPENROUTER
    case undefined:
      return undefined
  }
}

const providerConfigFromDraft = (
  draft: ProviderDraftInput,
  stored?: ProviderConfig
): ProviderConfig => ({
  id: draft.id,
  type: providerTypeFromDraft(draft.type),
  enabled: draft.enabled,
  name: draft.name,
  ...(draft.baseUrl !== undefined ? { baseUrl: draft.baseUrl } : {}),
  ...(draft.modelId !== undefined ? { modelId: draft.modelId } : {}),
  ...(draft.customModels !== undefined
    ? { customModels: draft.customModels }
    : {}),
  ...(serviceProfileFromDraft(draft.serviceProfile) !== undefined
    ? { serviceProfile: serviceProfileFromDraft(draft.serviceProfile) }
    : {}),
  ...(draft.compatibility !== undefined
    ? { compatibility: draft.compatibility }
    : {}),
  ...(draft.apiKey.state === "replaced"
    ? { apiKey: draft.apiKey.value }
    : draft.apiKey.state === "cleared"
      ? { apiKey: "" }
      : stored?.apiKey !== undefined
        ? { apiKey: stored.apiKey }
        : {})
})

const toPublicConfig = (config: ProviderConfig): PublicProviderConfig => {
  return {
    id: String(config.id),
    type: config.type,
    enabled: config.enabled,
    ...(config.baseUrl !== undefined && { baseUrl: config.baseUrl }),
    ...(config.modelId !== undefined && { modelId: config.modelId }),
    name: config.name,
    ...(config.customModels !== undefined && {
      customModels: config.customModels
    }),
    ...(config.serviceProfile !== undefined && {
      serviceProfile: config.serviceProfile
    }),
    ...(config.compatibility !== undefined && {
      compatibility: {
        ...(config.compatibility.maxTokensField !== undefined && {
          maxTokensField: config.compatibility.maxTokensField
        }),
        ...(config.compatibility.sendStreamOptions !== undefined && {
          sendStreamOptions: config.compatibility.sendStreamOptions
        })
      }
    }),
    hasApiKey: Boolean(config.apiKey?.trim())
  }
}

const customModel = (name: string, config: ProviderConfig): ProviderModel => {
  const reasoning = resolveReasoningEffortSupport(config, name)
  return {
    name,
    model: name,
    modified_at: new Date().toISOString(),
    size: 0,
    digest: String(config.id),
    providerId: String(config.id),
    providerName: config.name,
    declared: true,
    details: {
      parent_model: "",
      format: "gguf",
      family: config.type,
      families: [],
      parameter_size: "",
      quantization_level: ""
    },
    ...(reasoning && { capabilityHints: { reasoning } })
  }
}

/**
 * Confirm a catalog-less endpoint by asking it to generate one token.
 *
 * A 404 from `/models` is ambiguous: it is what a chat-only gateway answers,
 * and it is also what a mistyped base URL answers. Treating both as "reachable"
 * would report a broken configuration as a working provider and then hide the
 * mistake behind a remembered answer. The chat endpoint is the one the user
 * actually needs, so that is what gets checked.
 *
 * Runs only on an explicit connection test, and only when the user has declared
 * a model id to send — never on the background health check, which must not
 * spend inference on someone's metered endpoint.
 */
const CHAT_PROBE_TIMEOUT_MS = 20_000

/**
 * Model output, as opposed to the stream's own bookkeeping. Every stream ends
 * with a `done` chunk, including the one an HTTP 200 with an empty body
 * produces — and a proxy or a login page answers 200 as readily as a chat
 * route does. Only something the model generated says a completion happened
 * here.
 */
const isModelOutput = (chunk: ChatStreamMessage): boolean =>
  Boolean(chunk.delta || chunk.thinkingDelta || chunk.toolCalls?.length)

const emptyChatResponse = (provider: LLMProvider) =>
  createAppError("The chat endpoint answered without generating anything", {
    kind: "provider",
    status: 502,
    providerId: String(provider.id),
    code: "OLC-PROVIDER-UNREACHABLE",
    recoveryAction: "test-connection",
    userMessage:
      "Something answered at that address, but it produced no output — so it is not a chat endpoint, or the model id is not one it serves. Check the base URL and the model IDs you added."
  })

const probeChatEndpoint = async (
  provider: LLMProvider,
  model: string,
  signal?: AbortSignal
): Promise<void> => {
  const controller = new AbortController()
  const abortFromCaller = () => controller.abort(signal?.reason)
  if (signal?.aborted) abortFromCaller()
  else signal?.addEventListener("abort", abortFromCaller, { once: true })
  let answered = false
  let timedOut = false
  const timeout = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, CHAT_PROBE_TIMEOUT_MS)

  try {
    await provider.streamChat(
      {
        model,
        messages: [{ role: "user", content: "ping" }],
        max_tokens: 1,
        num_predict: 1,
        think: false
      },
      // The first token proves the route exists; nothing is gained by paying
      // for the rest of the answer.
      (chunk) => {
        if (!isModelOutput(chunk)) return
        answered = true
        controller.abort()
      },
      controller.signal
    )
    // A stream that ended without generating anything is not a confirmation.
    // An endpoint that is not a chat route at all answers 200 and closes, and
    // that arrives here looking exactly like a completed request.
    if (!answered) throw emptyChatResponse(provider)
  } catch (error) {
    // The caller's cancellation is theirs. Ours means the probe got what it
    // came for — but only the abort the first chunk fired. The timeout aborts
    // an endpoint that never answered at all, and reporting that as a working
    // provider is the mistake this probe exists to prevent.
    if (signal?.aborted) throw error
    if (answered) return
    if (timedOut) {
      throw createAppError(
        `No response from the chat endpoint within ${
          CHAT_PROBE_TIMEOUT_MS / 1000
        }s`,
        {
          kind: "provider",
          status: 504,
          providerId: String(provider.id),
          code: "OLC-PROVIDER-TIMEOUT",
          recoveryAction: "retry",
          userMessage: `The chat endpoint accepted the request but sent nothing back within ${
            CHAT_PROBE_TIMEOUT_MS / 1000
          } seconds. The server may be loading the model, or the model id may not be one it serves.`,
          cause: error
        }
      )
    }
    if (isAbortError(error)) return
    throw error
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener("abort", abortFromCaller)
  }
}

/**
 * Run {@link probeChatEndpoint} and turn its verdict into the one thing the
 * caller wants to know: is there a usable provider at this base URL?
 *
 * A chat route that is missing as well means the base URL is wrong, not that
 * the provider is catalog-less — so it says so, and drops the remembered
 * catalog answer that was recorded on the way here. Anything else (a refused
 * key, a rate limit, a server error) is reported as itself.
 */
const confirmChatEndpoint = async (
  provider: LLMProvider,
  config: ProviderConfig | undefined,
  model: string,
  signal?: AbortSignal
): Promise<boolean> => {
  try {
    await probeChatEndpoint(provider, model, signal)
    return true
  } catch (error) {
    if (signal?.aborted) throw error
    if (!isAppError(error) || !isCatalogAbsentStatus(error.status)) throw error
    if (config) {
      await clearModelCatalogSupport(String(config.id)).catch(() => undefined)
    }
    const endpoint = config?.baseUrl?.trim()
    throw createAppError(
      `Neither the model list nor the chat endpoint exists at ${endpoint ?? "the configured base URL"}`,
      {
        kind: "provider",
        status: error.status,
        providerId: String(provider.id),
        providerName: config?.name,
        baseUrl: endpoint,
        code: "OLC-PROVIDER-UNREACHABLE",
        recoveryAction: "test-connection",
        userMessage: `Nothing answered at ${
          endpoint ?? "the configured base URL"
        }: neither a model list nor a chat endpoint is there. Check the base URL — hosted providers usually need the version suffix, such as /v1.`,
        cause: error
      }
    )
  }
}

const mergeProviderModels = (
  models: ProviderModel[],
  config: ProviderConfig
): ProviderModel[] => {
  const byName = new Map(models.map((model) => [model.name, model]))
  for (const name of config.type === ProviderType.BROWSER
    ? []
    : (config.customModels ?? [])) {
    if (!byName.has(name)) byName.set(name, customModel(name, config))
  }
  /*
   * The vendor mark is resolved here, not in the UI: it is read off the base
   * URL and service profile, and neither crosses the RPC boundary with a model
   * row. Every model a provider contributes therefore carries the brand its
   * configuration implies.
   */
  const brand = resolveProviderBrand({
    id: String(config.id),
    baseUrl: config.baseUrl,
    name: config.name,
    serviceProfile: config.serviceProfile
  })
  return [...byName.values()].map((rawModel) => {
    const model = withReasoningEffortSupport(rawModel, config)
    return {
      ...model,
      providerId: model.providerId || String(config.id),
      providerName: model.providerName || config.name,
      ...(brand && { providerBrand: brand })
    }
  })
}

/** Bind a disclosed destination to the same config used to instantiate the adapter. */
const checkEndpoint = (
  config: ProviderConfig | undefined,
  expectedEndpoint: string
) => {
  if (!config || configuredEndpoint(config) !== expectedEndpoint) {
    throw createAppError("Provider destination changed", { kind: "validation" })
  }
  return config
}

/** Only the latest browser enable/disable intent may pass its persistence lock. */
let browserEnableIntent: AbortController | undefined

const listEmbeddingDestinations = async (routes: "all" | "preferred") => {
  const { attempts } = await resolveEmbeddingPlan(undefined, true)
  const providers = attempts.flatMap(({ provider }) =>
    provider?.embed ? [provider.config] : []
  )
  const selected = routes === "preferred" ? providers.slice(0, 1) : providers
  return selected.flatMap((provider) => {
    const endpoint = configuredEndpoint(provider)
    if (!endpoint) return []
    try {
      return [
        {
          id: provider.id,
          name: provider.name,
          origin: new URL(endpoint).origin
        }
      ]
    } catch {
      return []
    }
  })
}

export const ProviderRpcService = {
  async list({
    embeddingRoutes
  }: ProvidersListRequest = {}): Promise<ProvidersListResult> {
    const providers = await ProviderManager.getProviders()
    return {
      providers: providers
        .filter(
          (provider) =>
            provider.id !== ProviderId.BROWSER ||
            (!__FIREFOX_BG_OWNER__ && provider.enabled)
        )
        .map(toPublicConfig),
      ...(embeddingRoutes && {
        embeddingDestinations: await listEmbeddingDestinations(embeddingRoutes)
      })
    }
  },

  /**
   * Site icons for providers that have no curated mark. Only those are asked:
   * a recognized vendor already has a better icon than its own favicon, and
   * spending a request to fetch a worse one would be pure cost.
   */
  async icons(
    _request: unknown,
    signal?: AbortSignal
  ): Promise<ProvidersIconsResult> {
    /*
     * Turning the lookup off drops what was already fetched, so the setting
     * means "do not keep provider icons" rather than only "do not fetch more".
     * The purge is idempotent and re-derivable, so it is safe in a query.
     */
    if (!(await isFaviconLookupEnabled())) {
      await clearAllProviderFavicons().catch(() => undefined)
      return { icons: [] }
    }

    const providers = await ProviderManager.getProviders()
    const candidates = providers.filter(
      (config) =>
        config.type !== ProviderType.BROWSER &&
        config.enabled &&
        !resolveProviderBrand({
          id: String(config.id),
          baseUrl: config.baseUrl,
          name: config.name,
          serviceProfile: config.serviceProfile
        })
    )

    const resolved = await Promise.all(
      candidates.map(async (config) => ({
        providerId: String(config.id),
        dataUrl: await resolveProviderFavicon(config, signal).catch(() => null)
      }))
    )

    return {
      icons: resolved.filter(
        (icon): icon is { providerId: string; dataUrl: string } =>
          typeof icon.dataUrl === "string"
      )
    }
  },

  async testConnection(
    request: ProviderTestConnectionRequest,
    signal?: AbortSignal
  ): Promise<ProviderTestConnectionResult> {
    const startedAt = performance.now()
    let releaseDraft: (() => Promise<void>) | undefined
    try {
      let config: ProviderConfig | undefined
      let provider: LLMProvider
      if (request.target === "draft") {
        const stored =
          request.config.apiKey.state === "unchanged"
            ? await ProviderManager.getProviderConfig(request.config.id)
            : undefined
        config = providerConfigFromDraft(request.config, stored)
        releaseDraft = await coverDraftOrigin(config)
        provider = await ProviderFactory.getProviderWithConfig(config)
      } else {
        config = await ProviderManager.getProviderConfig(request.providerId)
        provider = request.expectedEndpoint
          ? await ProviderFactory.getProviderWithConfig(
              checkEndpoint(config, request.expectedEndpoint)
            )
          : await ProviderFactory.getProvider(request.providerId)
      }
      /*
       * A draft test is the user pressing Test, usually right after editing the
       * config, so it always goes to the network. A stored test is the background
       * health check, which honours the remembered answer — that is what stops a
       * chat-only endpoint from collecting a 404 every few seconds forever.
       */
      const { models, catalog, error } = await discoverModels(
        config,
        async () => provider,
        signal,
        { force: request.target === "draft" }
      )
      /*
       * The catalog request's own failure is a fetch TypeError or a bare status,
       * and the RPC boundary would report either as "the background request
       * failed". Classify it here, where the config says what was asked of whom.
       */
      if (catalog === "failed") {
        throw await diagnoseProviderConnectionFailure(
          error,
          config,
          String(provider.id),
          signal
        )
      }

      /*
       * A catalog that answers proves the base URL, not the key: OpenRouter
       * serves its model list to anyone, so a missing or revoked key passed
       * this test and failed every chat with a 401. The adapter knows whether
       * its catalog is public and checks the key itself.
       */
      if (catalog === "present") await provider.verifyCredentials?.(signal)

      const merged = config ? mergeProviderModels(models, config) : models
      /*
       * Declared model ids count toward what this endpoint can be used with,
       * exactly as they do in `listModels`. A hosted router that only implements
       * `/chat/completions` is not broken — it just has nothing to discover.
       *
       * "Nothing to discover" is not the same as "works", though, and the
       * catalog request cannot tell the difference: a mistyped base URL answers
       * 404 exactly like a chat-only gateway does. So an explicit test confirms
       * the endpoint the user actually needs before reporting it reachable, and
       * a test that cannot confirm it does not claim to have.
       */
      const reachable =
        catalog === "present" ||
        (request.target === "draft" &&
          merged.length > 0 &&
          (await confirmChatEndpoint(provider, config, merged[0].name, signal)))

      return {
        providerId: String(provider.id),
        reachable,
        modelCount: merged.length,
        chatModelCount: chatModelsOnly(merged).length,
        modelListSupported: catalog === "present",
        latencyMs: Math.max(0, performance.now() - startedAt)
      }
    } finally {
      await releaseDraftOrigin(releaseDraft)
    }
  },

  async upsert(
    request: ProvidersUpsertRequest,
    signal?: AbortSignal
  ): Promise<ProvidersUpsertResult> {
    if (request.target === "new") {
      const config = await ProviderManager.addCustomProvider(
        request.provider as Parameters<
          typeof ProviderManager.addCustomProvider
        >[0]
      )
      return { provider: toPublicConfig(config) }
    }

    const id = String(request.config.id)
    const existing = await ProviderManager.getProviderConfig(id)
    if (!existing) {
      throw createAppError(`Provider ${id} not found`, {
        kind: "provider",
        status: 404,
        providerId: id,
        messageKey: PROVIDER_CONFIG_NOT_FOUND_KEY,
        userMessage: PROVIDER_CONFIG_NOT_FOUND_TEXT
      })
    }
    if (existing.id === ProviderId.BROWSER) {
      return ProviderRpcService.setEnabled(
        {
          providerId: ProviderId.BROWSER,
          enabled: request.config.enabled
        },
        signal
      )
    }
    if (request.config.type !== existing.type) {
      throw createAppError("A provider's wire protocol cannot be changed", {
        kind: "validation",
        status: 400,
        providerId: id,
        userMessage:
          "Provider protocol cannot be changed. Add a new provider instead."
      })
    }
    await ProviderManager.updateProviderConfig(
      id,
      providerConfigFromDraft(request.config, existing)
    )
    const saved = await ProviderManager.getProviderConfig(id)
    if (!saved) {
      throw createAppError(`Provider ${id} disappeared after update`, {
        kind: "provider",
        status: 500,
        providerId: id,
        userMessage: "Provider configuration could not be saved"
      })
    }
    return { provider: toPublicConfig(saved) }
  },

  async setEnabled(
    request: ProvidersSetEnabledRequest,
    signal?: AbortSignal
  ): Promise<ProvidersSetEnabledResult> {
    const { providerId, enabled } = request
    signal?.throwIfAborted()
    const controller =
      providerId === ProviderId.BROWSER ? new AbortController() : undefined
    const abort = () => controller?.abort(signal?.reason)
    if (controller) {
      browserEnableIntent?.abort()
      browserEnableIntent = controller
      signal?.addEventListener("abort", abort, { once: true })
      if (signal?.aborted) abort()
    }
    const operationSignal = controller?.signal ?? signal
    try {
      if (controller && enabled) await prepareBrowserModelHost(operationSignal)
      operationSignal?.throwIfAborted()
      const existing = await ProviderManager.getProviderConfig(providerId)
      if (!existing) {
        throw createAppError(`Provider ${providerId} not found`, {
          kind: "provider",
          status: 404,
          providerId,
          messageKey: PROVIDER_CONFIG_NOT_FOUND_KEY,
          userMessage: PROVIDER_CONFIG_NOT_FOUND_TEXT
        })
      }
      // Partial update: everything except `enabled` — including the API key the
      // caller never receives — stays exactly as stored.
      await ProviderManager.updateProviderConfig(
        providerId,
        { enabled },
        operationSignal
      )
      const saved = await ProviderManager.getProviderConfig(providerId)
      if (!saved) {
        throw createAppError(
          `Provider ${providerId} disappeared after update`,
          {
            kind: "provider",
            status: 500,
            providerId,
            userMessage: "Provider configuration could not be saved"
          }
        )
      }
      return { provider: toPublicConfig(saved) }
    } finally {
      signal?.removeEventListener("abort", abort)
      if (browserEnableIntent === controller) browserEnableIntent = undefined
    }
  },

  async remove(
    request: ProvidersRemoveRequest
  ): Promise<ProvidersRemoveResult> {
    await ProviderManager.removeCustomProvider(request.providerId)
    // The cached icon outlives the provider otherwise, and a later provider
    // reusing the id would inherit it.
    await clearProviderFavicon(request.providerId).catch(() => undefined)
    return { removedProviderId: request.providerId }
  },

  async listModels(
    request: ProvidersListModelsRequest,
    signal?: AbortSignal
  ): Promise<ProvidersListModelsResult> {
    const providers = await ProviderManager.getProviders()
    const selected = providers.filter((provider) => {
      if (request.providerId) {
        return String(provider.id) === request.providerId
      }
      return request.enabledOnly === false || provider.enabled
    })
    if (request.providerId && selected.length === 0) {
      throw createAppError(`Provider ${request.providerId} not found`, {
        kind: "provider",
        status: 404,
        providerId: request.providerId,
        messageKey: PROVIDER_CONFIG_NOT_FOUND_KEY,
        userMessage: PROVIDER_CONFIG_NOT_FOUND_TEXT
      })
    }

    const models: ProviderModel[] = []
    const failures: ProvidersListModelsResult["failures"] = []
    await Promise.all(
      selected.map(async (config) => {
        if (request.expectedEndpoint)
          checkEndpoint(config, request.expectedEndpoint)
        const { models: discovered, catalog } = await discoverModels(
          config,
          () =>
            request.expectedEndpoint
              ? ProviderFactory.getProviderWithConfig(config)
              : ProviderFactory.getProvider(String(config.id)),
          signal
        )
        /*
         * Declared model ids are configuration, not discovery. Merging them
         * only on the success path meant a provider without a `/models`
         * endpoint contributed nothing at all — its ids were typed in, stored,
         * and then dropped on the floor, so the model menu never showed the
         * provider and the user had no way to reach it.
         */
        const merged = mergeProviderModels(discovered, config)
        models.push(...merged)
        const report = (code: string) =>
          failures.push({
            providerId: String(config.id),
            providerName: config.name,
            code
          })
        if (catalog === "failed") {
          report(
            merged.length > 0
              ? MODEL_DISCOVERY_FAILURE.DISCOVERY_UNAVAILABLE
              : MODEL_DISCOVERY_FAILURE.REQUEST_FAILED
          )
          return
        }
        // A catalog-less provider carrying its own declared ids is a normal,
        // working setup. It is only worth reporting when it has none, because
        // then it contributes nothing and the user has to add some.
        if (catalog === "absent" && merged.length === 0) {
          report(MODEL_DISCOVERY_FAILURE.MODEL_LIST_UNSUPPORTED)
        }
      })
    )

    /*
     * Only a set of providers that all genuinely failed is an error. An
     * endpoint that simply publishes no catalog has not failed at anything —
     * throwing there would replace "add model IDs for this provider" with a
     * network error, which is neither true nor actionable.
     */
    const hardFailures = failures.filter(
      ({ code }) => code !== MODEL_DISCOVERY_FAILURE.MODEL_LIST_UNSUPPORTED
    )
    if (
      models.length === 0 &&
      selected.length > 0 &&
      hardFailures.length === selected.length
    ) {
      throw createAppError(
        "Failed to fetch models from every selected provider",
        {
          kind: "provider",
          retryable: true,
          userMessage: "Failed to fetch models from the configured providers",
          debug: failures.map(({ providerId }) => providerId)
        }
      )
    }

    models.sort((left, right) => left.name.localeCompare(right.name))
    failures.sort((left, right) =>
      left.providerId.localeCompare(right.providerId)
    )
    return { models, failures }
  },

  async probeModelCapabilities(
    request: ProvidersProbeModelCapabilitiesRequest,
    signal?: AbortSignal
  ): Promise<ProvidersProbeModelCapabilitiesResult> {
    const provider = await ProviderFactory.getProvider(request.providerId)
    if (provider.id === ProviderId.BROWSER)
      throw browserModelError("unsupported")

    /*
     * One probe at a time, on purpose.
     *
     * These ran concurrently, which is self-defeating against a local
     * single-model server: three generations arrive at once, the server serializes
     * them behind a cold model load anyway, and the later ones burn their 30s
     * timeout waiting in that queue. The symptom was a first Detect reporting
     * tool calling and vision while reasoning timed out, then a second Detect
     * finding reasoning because the model was warm by then.
     *
     * Sequential pays the model load once, on the first probe, and each check
     * then gets its full timeout for its own work.
     */
    const tool = await Promise.allSettled([
      probeToolCalling(provider, request.modelName, signal)
    ]).then(([outcome]) => outcome)
    const reasoning = await Promise.allSettled([
      probeReasoning(provider, request.modelName, signal)
    ]).then(([outcome]) => outcome)
    const vision = await Promise.allSettled([
      probeVision(provider, request.modelName, signal)
    ]).then(([outcome]) => outcome)

    if (
      tool.status === "rejected" &&
      reasoning.status === "rejected" &&
      vision.status === "rejected"
    ) {
      throw tool.reason
    }

    const result: ProvidersProbeModelCapabilitiesResult = {
      probedAt: Date.now()
    }
    const incomplete: Array<"toolCalling" | "reasoning" | "vision"> = []
    if (tool.status === "fulfilled") {
      result.toolCalling = tool.value.toolCalling
      result.toolCallingMode = tool.value.toolCallingMode
    } else {
      incomplete.push("toolCalling")
    }
    if (reasoning.status === "fulfilled") {
      result.reasoning = reasoning.value.reasoning
    } else {
      incomplete.push("reasoning")
    }
    if (
      vision.status === "fulfilled" &&
      typeof vision.value.vision === "boolean"
    ) {
      result.vision = vision.value.vision
    } else if (vision.status === "rejected") {
      incomplete.push("vision")
    }
    // A check that never returned is not the same as one that returned "no";
    // without this the sheet shows an unsupported toggle either way.
    if (incomplete.length > 0) result.incomplete = incomplete
    signal?.throwIfAborted()
    // `incomplete` describes this run, not the model, so it is reported to the
    // caller but never merged into the stored evidence.
    const { incomplete: _incomplete, ...persisted } = result
    await setCapabilityProbe(request.providerId, request.modelName, persisted)
    return result
  }
}
