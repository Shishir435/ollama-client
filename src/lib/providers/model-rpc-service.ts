import type {
  ModelsGetDetailsRequest,
  ModelsGetDetailsResult,
  ModelsGetLibraryVariantsRequest,
  ModelsGetLibraryVariantsResult,
  ModelsDeleteRequest,
  ModelsDeleteResult,
  ModelsListLoadedRequest,
  ModelsListLoadedResult,
  ModelsSearchLibraryRequest,
  ModelsSearchLibraryResult,
  ModelsUnloadRequest,
  ModelsUnloadResult,
  ModelsWarmupRequest,
  ModelsWarmupResult
} from "@ollama-client/contracts/model-rpc"
import { DEFAULT_MODEL_LIBRARY_BASE_URL } from "@/lib/constants"
import { createAppError } from "@/lib/error-utils"
import { logger } from "@/lib/logger"
import { resolveProviderNumCtx } from "@/lib/providers/effective-context"
import { ProviderFactory } from "@/lib/providers/factory"
import { ModelWarmupCache } from "@/lib/providers/model-warmup-cache"
import { assertProviderEnabled } from "@/lib/providers/provider-policy"
import { ProviderId } from "@/lib/providers/types"
import { getResolvedModelConfig } from "@/lib/repositories/model-configs"
import { isLocalModel } from "@/lib/workspaces/policy"
import type { ProviderModelDetails } from "@/types"

/**
 * Background-owned model lifecycle and catalog operations behind the RPC
 * boundary, the counterpart to `ProviderRpcService` for provider config.
 *
 * Everything here used to live in `background/handlers/handle-*.ts` behind
 * untyped `MESSAGE_KEYS` messages. Errors are thrown as `AppError` so the RPC
 * server maps them to a code and a safe message; nothing here formats a
 * response envelope.
 */

const providerRequestFailed = (
  operation: string,
  status: number,
  statusText: string,
  providerId?: string
) =>
  createAppError(`${operation} failed with ${status}`, {
    kind: "provider",
    status,
    userMessage: statusText || `The provider rejected the ${operation} request`,
    providerId,
    retryable: status >= 500
  })

/**
 * `/api/show` may include large license, tensor, template, and Modelfile
 * fields. Select the fields consumers need to keep the RPC
 * payload small and consistently serializable.
 */
const compactModelDetails = (
  data: ProviderModelDetails | null
): ModelsGetDetailsResult["details"] => {
  if (!data) return null
  return {
    ...(data.details && { details: data.details }),
    ...(data.model_info && { model_info: data.model_info }),
    ...(data.capabilities && { capabilities: data.capabilities }),
    ...(data.capabilityHints && { capabilityHints: data.capabilityHints })
  }
}

/** Warmup */

const warmupCache = new ModelWarmupCache()
/** Loads still running; the cooldown starts only once one finishes. */
const pendingWarmups = new Set<string>()

export const parseKeepAliveMs = (
  value?: string | number
): number | undefined => {
  if (value === undefined || value === null) return undefined
  /** Ollama never unloads a model kept for a negative time: no expiry to plan by. */
  if (typeof value === "number") return value < 0 ? undefined : value * 1000

  const trimmed = value.trim()
  if (!trimmed) return undefined
  if (/^\d+$/.test(trimmed)) return Number.parseInt(trimmed, 10) * 1000

  const match = trimmed.match(/^(\d+)(ms|s|m|h)$/i)
  if (!match) return undefined
  const amount = Number.parseInt(match[1], 10)
  if (Number.isNaN(amount) || amount < 0) return undefined
  const unit = match[2].toLowerCase()
  if (unit === "ms") return amount
  if (unit === "s") return amount * 1000
  if (unit === "m") return amount * 60 * 1000
  return amount * 60 * 60 * 1000
}

const getModelConfig = (model: string, providerId?: string) =>
  getResolvedModelConfig(model, providerId)

const buildWarmupKey = (model: string, providerId?: string) =>
  `${providerId || ProviderId.OLLAMA}:${model}`

export const ModelRpcService = {
  async getDetails(
    request: ModelsGetDetailsRequest,
    signal?: AbortSignal
  ): Promise<ModelsGetDetailsResult> {
    const provider = await ProviderFactory.getProviderForModel(
      request.model,
      request.providerId
    )

    signal?.throwIfAborted()
    if (!provider.capabilities.modelDetails || !provider.getModelDetails) {
      /**
       * A legitimate "no details": the resolved provider cannot self-report.
       * Say so explicitly so the caller does not read null as a failure.
       */
      return { providerId: provider.id, supportsDetails: false, details: null }
    }

    return {
      providerId: provider.id,
      supportsDetails: true,
      details: compactModelDetails(
        await provider.getModelDetails(request.model, signal)
      )
    }
  },

  async listLoaded(
    request: ModelsListLoadedRequest,
    signal?: AbortSignal
  ): Promise<ModelsListLoadedResult> {
    const provider = await ProviderFactory.getProvider(
      request.providerId ?? ProviderId.OLLAMA
    )
    const listLoadedModels = provider.modelLifecycle?.listLoadedModels
    return { models: listLoadedModels ? await listLoadedModels(signal) : [] }
  },

  async unload(
    request: ModelsUnloadRequest,
    signal?: AbortSignal
  ): Promise<ModelsUnloadResult> {
    const provider = await ProviderFactory.getProviderForModel(
      request.model,
      request.providerId
    )
    const unloadModel = provider.modelLifecycle?.unloadModel
    if (!provider.capabilities.modelUnload || !unloadModel) {
      return { unloaded: false }
    }
    return { unloaded: await unloadModel(request.model, signal) }
  },

  /**
   * Removes a model from the server's disk. A provider without the operation
   * answers `deleted: false` rather than receiving another server's request.
   */
  async delete(
    request: ModelsDeleteRequest,
    signal?: AbortSignal
  ): Promise<ModelsDeleteResult> {
    const provider = await ProviderFactory.getProviderForModel(
      request.model,
      request.providerId
    )
    const deleteModel = provider.modelLifecycle?.deleteModel
    if (!provider.capabilities.modelDelete || !deleteModel) {
      return { deleted: false }
    }
    return { deleted: await deleteModel(request.model, signal) }
  },

  /**
   * `contextLengthHint` names the window the model's capabilities report. The
   * background passes the resolver it gives every chat request, so a warmup
   * asks for the same `num_ctx` and the answer does not reload the model.
   */
  async warmup(
    request: ModelsWarmupRequest,
    signal?: AbortSignal,
    contextLengthHint?: () => Promise<number | undefined>
  ): Promise<ModelsWarmupResult> {
    const config = await getModelConfig(request.model, request.providerId)
    const keepAliveMs = parseKeepAliveMs(config.keep_alive)
    const warmupKey = buildWarmupKey(request.model, request.providerId)

    let warmed = false
    const drafting = request.reason === "draft"
    if (
      (drafting || config.warm_on_select) &&
      warmupCache.shouldWarmup(warmupKey, keepAliveMs)
    ) {
      const provider = await ProviderFactory.getProviderForModel(
        request.model,
        request.providerId
      )
      assertProviderEnabled(provider, request.model)
      const warmModel =
        drafting && !isLocalModel(provider.config, request.model)
          ? undefined
          : provider.modelLifecycle?.warmModel
      if (warmModel && !pendingWarmups.has(warmupKey)) {
        pendingWarmups.add(warmupKey)
        try {
          await warmModel(
            request.model,
            {
              num_ctx: await resolveProviderNumCtx(
                provider,
                request.model,
                config.num_ctx,
                { signal, hint: await contextLengthHint?.() }
              ),
              num_gpu: config.num_gpu,
              num_batch: config.num_batch,
              num_thread: config.num_thread,
              keep_alive: config.keep_alive
            },
            signal
          )
        } finally {
          pendingWarmups.delete(warmupKey)
        }
        warmupCache.record(warmupKey, keepAliveMs)
        warmed = true
        logger.info("Model warmup triggered", "ModelRpcService", {
          model: request.model
        })
      }
    }

    let unloadedPrevious = false
    if (request.previousModel && request.previousModel !== request.model) {
      const previousConfig = await getModelConfig(
        request.previousModel,
        request.previousProviderId
      )
      if (previousConfig.unload_on_switch) {
        const previous = await ProviderFactory.getProviderForModel(
          request.previousModel,
          request.previousProviderId
        )
        const unloadModel = previous.modelLifecycle?.unloadModel
        if (previous.capabilities.modelUnload && unloadModel) {
          unloadedPrevious = await unloadModel(request.previousModel, signal)
          logger.info("Model unloaded on switch", "ModelRpcService", {
            model: request.previousModel
          })
        }
      }
    }

    return { warmed, unloadedPrevious }
  },

  async searchLibrary(
    request: ModelsSearchLibraryRequest,
    signal?: AbortSignal
  ): Promise<ModelsSearchLibraryResult> {
    const res = await fetch(
      `${DEFAULT_MODEL_LIBRARY_BASE_URL}/search?q=${encodeURIComponent(request.query)}`,
      { signal }
    )
    if (!res.ok) {
      throw providerRequestFailed("model search", res.status, res.statusText)
    }
    return { html: await res.text() }
  },

  async getLibraryVariants(
    request: ModelsGetLibraryVariantsRequest,
    signal?: AbortSignal
  ): Promise<ModelsGetLibraryVariantsResult> {
    const res = await fetch(
      `${DEFAULT_MODEL_LIBRARY_BASE_URL}/library/${encodeURIComponent(request.name)}`,
      { signal }
    )
    if (!res.ok) {
      throw providerRequestFailed("model variants", res.status, res.statusText)
    }
    return { html: await res.text() }
  }
}
