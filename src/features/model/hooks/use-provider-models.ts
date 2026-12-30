import {
  MODEL_DISCOVERY_FAILURE,
  type ProvidersListModelsResult
} from "@ollama-client/contracts/provider-rpc"
import { RpcMethod } from "@ollama-client/contracts/rpc"
import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient
} from "@tanstack/react-query"
import { useCallback, useEffect, useMemo, useRef } from "react"
import { useTranslation } from "react-i18next"
import {
  useWorkspace,
  useWorkspaceStore,
  setWorkspaceModel
} from "@/features/workspaces/store"
import { useOnboardingState } from "@/hooks/use-onboarding-state"
import { useSetting } from "@/hooks/use-setting"
import { DEFAULT_PROVIDER_ID } from "@/lib/constants"
import { createAppError, isAppError } from "@/lib/error-utils"
import { logger } from "@/lib/logger"
import { isChatModel } from "@/lib/onboarding/chat-models"
import { resolveProviderBaseUrl } from "@/lib/providers/base-url"
import {
  configuredEndpoint,
  providerEndpointScope
} from "@/lib/providers/base-url"
import { getProviderCapabilities } from "@/lib/providers/capabilities"
import { ProviderFactory } from "@/lib/providers/factory"
import { ProviderManager } from "@/lib/providers/manager"
import { isLocalProviderBaseUrl } from "@/lib/providers/provider-errors"
import {
  isSelectedModelRef,
  readSelectedModelRef,
  resolveModelRefFromModels,
  saveSelectedModelRef
} from "@/lib/providers/selected-model"
import { type ProviderCapabilities, ProviderId } from "@/lib/providers/types"
import { queryKeys } from "@/lib/query-keys"
import {
  readSetting,
  removeSetting,
  writeSetting
} from "@/lib/storage/setting-access"
import { SETTINGS } from "@/lib/storage/settings"
import { extensionRpcClient } from "@/protocol/extension-client"
import {
  catalogStaleTimeMs,
  normalizeCatalogRefreshMs
} from "../lib/catalog-refresh"
import { isEmbeddingModel } from "../lib/model-utils"
import { UNVERIFIED_PROVIDER_CODE } from "../lib/provider-catalog-codes"
import { useStoredProviderConfig } from "./use-stored-provider-config"

/**
 * Stable identities: a fresh literal on every render would restart the effects
 * and memos that take `models`.
 */
const EMPTY_MODELS: ProvidersListModelsResult["models"] = []
const EMPTY_FAILURES: ProvidersListModelsResult["failures"] = []

/**
 * What one enabled provider's own catalog query has established. Each status
 * is about that provider alone: a failure elsewhere never moves it.
 *
 * - `checking` — no answer yet.
 * - `unverified` — the question never reached the provider (an extension
 *   transport failure or timeout), so nothing is known about it.
 * - `request_failed` — the background asked and nothing answered.
 * - `listed` — the background answered; `failureCode` carries a partial
 *   failure the answer reported, `modelNames` what it listed (declared ids
 *   included) and `discoveredNames` the subset the server itself returned.
 */
export type ProviderCatalogState =
  | { status: "checking" }
  | { status: "unverified" }
  | { status: "request_failed" }
  | {
      status: "listed"
      failureCode: string | null
      /** Every id listed, declared ones included. */
      modelNames: ReadonlySet<string>
      /** Only the ids the server itself returned. */
      discoveredNames: ReadonlySet<string>
    }

const isMissingFromCatalog = (
  state: ProviderCatalogState | undefined,
  modelId: string
) => state?.status === "listed" && !state.modelNames.has(modelId)

export interface ProviderCatalog {
  providerId: string
  providerName: string
  state: ProviderCatalogState
}

/**
 * Whether a catalog query's error is the background's own verdict that the
 * provider did not answer. `ProvidersListModels` for one provider throws only
 * when discovery failed and nothing covered for it; a transport failure or
 * timeout is `network`, and a vanished config is a 404 — neither says
 * anything about the provider's server.
 */
const isConfirmedDiscoveryFailure = (error: unknown): boolean =>
  isAppError(error) && error.kind === "provider" && error.status !== 404

const catalogState = (query: {
  data?: ProvidersListModelsResult
  error: unknown
}): ProviderCatalogState => {
  if (query.error) {
    return isConfirmedDiscoveryFailure(query.error)
      ? { status: "request_failed" }
      : { status: "unverified" }
  }
  if (!query.data) return { status: "checking" }
  return {
    status: "listed",
    failureCode: query.data.failures[0]?.code ?? null,
    modelNames: new Set(query.data.models.map((model) => model.name)),
    discoveredNames: new Set(
      query.data.models
        .filter((model) => !model.declared)
        .map((model) => model.name)
    )
  }
}

/**
 * Merge the per-provider queries into the one list the UI consumes.
 *
 * Declared at module scope so its identity is stable: `useQueries` re-runs
 * `combine` whenever the function changes, and an inline closure would rebuild
 * the model array on every render, restarting every effect that takes it.
 */
const combineProviderModels = (
  results: ReadonlyArray<{
    data?: ProvidersListModelsResult
    isFetching: boolean
    error: unknown
  }>
) => {
  /** Per query, in the order the queries were declared. */
  const catalogs = results.map(catalogState)
  const models: ProvidersListModelsResult["models"] = []
  const failures: ProvidersListModelsResult["failures"] = []
  let isFetching = false
  let error: unknown = null

  for (const result of results) {
    if (result.data) {
      models.push(...result.data.models)
      failures.push(...result.data.failures)
    }
    if (result.isFetching) isFetching = true
    if (!error && result.error) error = result.error
  }

  return {
    models: models.length > 0 ? models : EMPTY_MODELS,
    failures: failures.length > 0 ? failures : EMPTY_FAILURES,
    isFetching,
    error,
    catalogs
  }
}

const fetchProviderVersion = async (providerId: string): Promise<string> => {
  const provider = await ProviderFactory.getProvider(providerId)
  if (!provider.capabilities.providerVersion) {
    throw createAppError("Version endpoint is not supported by this provider", {
      kind: "provider"
    })
  }

  const baseUrl = resolveProviderBaseUrl(provider.config)

  if (provider.id === ProviderId.OLLAMA) {
    const response = await fetch(`${baseUrl}/api/version`)
    if (!response.ok) {
      throw createAppError("Failed to fetch version", {
        kind: "network",
        retryable: true
      })
    }
    const data = await response.json()
    return data.version as string
  }

  throw createAppError(
    "Version endpoint is not implemented for this provider",
    {
      kind: "provider"
    }
  )
}

/**
 * Bring the saved choice of model into order: keep the legacy name in step
 * with the ref, and with no ref, find one for the legacy name or start with
 * the first chat model. It goes by what is stored now, not by what a
 * component last rendered, so it never replaces a choice made meanwhile.
 */
const settleSelectedModel = async (
  models: ProvidersListModelsResult["models"]
): Promise<void> => {
  const [ref, legacyModelId, conflict] = await Promise.all([
    readSelectedModelRef(),
    readSetting(SETTINGS.SELECTED_MODEL),
    readSetting(SETTINGS.SELECTION_CONFLICT_MODEL)
  ])
  if (ref) {
    if (legacyModelId !== ref.modelId)
      await writeSetting(SETTINGS.SELECTED_MODEL, ref.modelId)
    if (conflict) await removeSetting(SETTINGS.SELECTION_CONFLICT_MODEL)
    return
  }

  if (!legacyModelId) {
    const first = models.find(
      (model) =>
        isChatModel(model) &&
        !isEmbeddingModel(model.name, model.details?.families || [])
    )
    if (first?.providerId)
      await saveSelectedModelRef({
        providerId: first.providerId,
        modelId: first.name
      })
    return
  }

  const resolved = resolveModelRefFromModels(legacyModelId, models)
  if (resolved.ref) return saveSelectedModelRef(resolved.ref)
  if (resolved.ambiguous) {
    if (conflict !== legacyModelId)
      await writeSetting(SETTINGS.SELECTION_CONFLICT_MODEL, legacyModelId)
    return
  }

  const mapping = await ProviderManager.getModelMapping(legacyModelId)
  if (mapping?.providerId)
    await saveSelectedModelRef({
      providerId: mapping.providerId,
      modelId: legacyModelId
    })
}

/**
 * A dozen components use this hook at once. Settling one at a time lets the
 * first do the work and the rest find it done. When each saved on its own, a
 * first run used up Chrome's 120 synced writes a minute, and the user's own
 * choice of model was then refused.
 */
let settling: Promise<void> = Promise.resolve()
const settleInTurn = (models: ProvidersListModelsResult["models"]) => {
  settling = settling
    .then(() => settleSelectedModel(models))
    .catch((error) => {
      logger.error(
        "Failed to migrate selected model reference",
        "useProviderModels",
        { error }
      )
    })
}

/**
 * Hook for managing provider models, including fetching, selecting, and deleting.
 */
export const useProviderModels = () => {
  const { t } = useTranslation()
  const queryClientInstance = useQueryClient()

  const [legacyModel, , { isLoading: isLegacyModelLoading }] = useSetting(
    SETTINGS.SELECTED_MODEL
  )
  const [storedModelRef, , { isLoading: isModelRefLoading }] = useSetting(
    SETTINGS.SELECTED_MODEL_REF
  )
  const [selectionConflictModel, setSelectionConflictModel] = useSetting(
    SETTINGS.SELECTION_CONFLICT_MODEL
  )
  const onboarding = useOnboardingState()
  const onboardingStage = onboarding?.stage
  const onboardingProviderId = onboarding?.providerId
  const providerConfig = useStoredProviderConfig()
  /**
   * Model details are keyed by model and provider, not by where the provider
   * points. Re-pointing one at another server must not leave the previous
   * server's thinking controls on screen while chat talks to the new one.
   */
  const endpointSignature = (providerConfig ?? [])
    .map((provider) => `${provider.id}=${provider.baseUrl ?? ""}`)
    .join("\n")
  const seenEndpoints = useRef(endpointSignature)
  useEffect(() => {
    if (seenEndpoints.current === endpointSignature) return
    seenEndpoints.current = endpointSignature
    /** Reset, not invalidate: invalidation keeps showing the old answer. */
    void queryClientInstance.resetQueries({
      queryKey: queryKeys.model.infoAll()
    })
  }, [endpointSignature, queryClientInstance])
  const [storedCatalogRefreshMs] = useSetting(
    SETTINGS.PROVIDER_CATALOG_REFRESH_MS
  )
  const catalogRefreshMs = normalizeCatalogRefreshMs(storedCatalogRefreshMs)

  /*
   * Who to ask, from the background rather than from `providerConfig` directly:
   * `getProviders` merges the built-ins into stored configuration, so a profile
   * whose storage has not been written yet would otherwise fan out to nobody.
   * The stored array stays in the key as the change signal — a storage-only
   * read, so re-running it costs nothing.
   */
  const {
    data: providerList,
    isFetching: isLoadingProviders,
    error: providersError
  } = useQuery({
    queryKey: [...queryKeys.model.providerConfigs(), providerConfig],
    queryFn: () => extensionRpcClient.call(RpcMethod.ProvidersList, {}),
    staleTime: 1000 * 30
  })

  // Catalogs load behind the first-run dialog. Give it the first contact
  // with a non-loopback endpoint, including an Ollama configured over sync.
  const enabledProviders = useMemo(
    () =>
      (providerList?.providers ?? []).filter(
        (provider) =>
          provider.enabled &&
          (onboardingStage === "complete" ||
            (onboardingStage === "test-chat" &&
              onboardingProviderId === provider.id) ||
            provider.id === ProviderId.BROWSER ||
            providerEndpointScope(provider) === "loopback")
      ),
    [providerList, onboardingStage, onboardingProviderId]
  )

  /*
   * One query per provider, keyed by that provider's own configuration. Editing
   * one provider therefore re-discovers that provider only: everyone else's key
   * is unchanged and answers from cache. A single list keyed by the whole config
   * array meant adding one model id to one provider re-ran discovery against
   * every endpoint, which for a hosted router is a real request against someone
   * else's rate limit.
   */
  const {
    models,
    failures,
    isFetching: isLoadingModels,
    error: modelQueryError,
    catalogs
  } = useQueries({
    queries: enabledProviders.map((provider) => ({
      queryKey: [...queryKeys.model.providerModels(provider.id), provider],
      queryFn: () =>
        extensionRpcClient.call(RpcMethod.ProvidersListModels, {
          providerId: provider.id,
          ...(onboardingStage !== "complete" && {
            expectedEndpoint: configuredEndpoint(provider)
          })
        }),
      staleTime: catalogStaleTimeMs(catalogRefreshMs),
      /**
       * Only a provider on this machine is polled: a pulled model shows up
       * without a click. A remote catalog refreshes when stale on open and on
       * demand, never on a timer against someone else's rate limit.
       */
      refetchInterval:
        catalogRefreshMs > 0 &&
        (provider.id === ProviderId.BROWSER ||
          isLocalProviderBaseUrl(provider.baseUrl))
          ? catalogRefreshMs
          : (false as const)
    })),
    combine: combineProviderModels
  })

  const isLoading = isLoadingProviders || isLoadingModels
  const modelsError = providersError ?? modelQueryError

  const providerCatalogs = useMemo(
    () =>
      Object.fromEntries(
        enabledProviders.map((provider, index): [string, ProviderCatalog] => [
          provider.id,
          {
            providerId: provider.id,
            providerName: provider.name,
            state: catalogs[index] ?? { status: "checking" }
          }
        ])
      ) as Record<string, ProviderCatalog>,
    [enabledProviders, catalogs]
  )

  /**
   * A provider whose discovery failed outright throws instead of answering,
   * so it never appears in `failures`; it is added here so the menu can still
   * name it, show it in the rail and offer a retry.
   */
  const unavailableProviders = useMemo(
    () => [
      /*
       * A failed refetch keeps the previous answer's data, and with it a
       * failure entry that no longer describes the provider; the current
       * catalog state wins over it.
       */
      ...failures.filter(
        (failure) =>
          failure.code !== MODEL_DISCOVERY_FAILURE.DISCOVERY_UNAVAILABLE &&
          providerCatalogs[failure.providerId]?.state.status !==
            "request_failed"
      ),
      ...Object.values(providerCatalogs)
        .filter((catalog) => catalog.state.status === "request_failed")
        .map((catalog) => ({
          providerId: catalog.providerId,
          providerName: catalog.providerName,
          code: MODEL_DISCOVERY_FAILURE.REQUEST_FAILED as string
        }))
    ],
    [failures, providerCatalogs]
  )

  /**
   * Providers whose question never got an answer (a timeout or transport
   * failure). Nothing is known about them, so they are not failures, but one
   * with no cached models would otherwise vanish from the menu with no retry.
   */
  const unverifiedProviders = useMemo(
    () =>
      Object.values(providerCatalogs)
        .filter((catalog) => catalog.state.status === "unverified")
        .map((catalog) => ({
          providerId: catalog.providerId,
          providerName: catalog.providerName,
          code: UNVERIFIED_PROVIDER_CODE as string
        })),
    [providerCatalogs]
  )

  const activeWorkspace = useWorkspace()
  // Model preferences edited in Options always apply to the device.
  const workspace = globalThis.location?.pathname.endsWith("/options.html")
    ? undefined
    : activeWorkspace
  const deviceModel = isSelectedModelRef(storedModelRef) ? storedModelRef : null
  /** A removed or disabled provider or model falls back to the device choice. */
  const workspaceModel =
    workspace?.model &&
    !(
      (providerList !== undefined &&
        !enabledProviders.some((p) => p.id === workspace.model?.providerId)) ||
      isMissingFromCatalog(
        providerCatalogs[workspace.model.providerId]?.state,
        workspace.model.modelId
      )
    )
      ? workspace.model
      : undefined
  const staleModelFor =
    workspace?.model && !workspaceModel && !isLoadingProviders
      ? workspace.id
      : ""
  useEffect(() => {
    if (useWorkspaceStore.getState().staleModelFor !== staleModelFor)
      useWorkspaceStore.setState({ staleModelFor })
  }, [staleModelFor])
  const selectedModelRef = workspaceModel ?? deviceModel
  const selectedModel =
    selectedModelRef?.modelId ?? (isModelRefLoading ? "" : legacyModel)
  const selectedModelData = models.find((m) => m.name === selectedModel)
  const selectedProviderId =
    selectedModelRef?.providerId ||
    selectedModelData?.providerId ||
    DEFAULT_PROVIDER_ID

  const selectedProvider = enabledProviders.find(
    (provider) => provider.id === selectedProviderId
  )

  const persistSelectedModel = useCallback(
    async (modelId: string, providerId?: string) => {
      const provider =
        providerId ||
        models.find((m) => m.name === modelId)?.providerId ||
        DEFAULT_PROVIDER_ID
      if (workspace)
        return setWorkspaceModel(workspace.id, {
          providerId: provider,
          modelId
        })
      await saveSelectedModelRef({ providerId: provider, modelId })
    },
    [models, workspace]
  )

  useEffect(() => {
    // The empty chat mounts fresh observers. A cached catalog and the legacy
    // string can arrive before the ref, which is the authoritative selection.
    if (
      workspace ||
      isLegacyModelLoading ||
      isModelRefLoading ||
      models.length === 0
    )
      return

    const settled =
      selectedModelRef !== null &&
      selectedModelRef.modelId === legacyModel &&
      !selectionConflictModel
    if (settled) return
    settleInTurn(models)
  }, [
    isLegacyModelLoading,
    isModelRefLoading,
    legacyModel,
    models,
    workspace,
    selectedModelRef,
    selectionConflictModel
  ])

  const { data: version = null, error: versionRawError } = useQuery({
    queryKey: [...queryKeys.model.providerVersion(), selectedProviderId],
    queryFn: () => fetchProviderVersion(selectedProviderId),
    enabled:
      selectedProviderId === ProviderId.OLLAMA &&
      selectedProvider !== undefined,
    staleTime: 1000 * 60 * 5,
    retry: false
  })

  const refresh = useCallback(async () => {
    await queryClientInstance.invalidateQueries({
      queryKey: queryKeys.model.providerConfigs()
    })
    await queryClientInstance.refetchQueries({
      queryKey: queryKeys.model.providerList()
    })
    await queryClientInstance.invalidateQueries({
      queryKey: queryKeys.model.infoAll()
    })
  }, [queryClientInstance])

  /** One provider's catalog, for a change only that provider reads. */
  const refreshProvider = useCallback(
    (providerId: string) =>
      queryClientInstance.refetchQueries({
        queryKey: queryKeys.model.providerModels(providerId)
      }),
    [queryClientInstance]
  )

  /** Save through the shared owner, then let the catalog query own its result or error. */
  const toggleCloudModels = useCallback(async () => {
    await extensionRpcClient.call(RpcMethod.ProvidersToggleCloudModels, {})
    const filters = {
      queryKey: queryKeys.model.providerModels(DEFAULT_PROVIDER_ID),
      type: "active" as const
    }
    await queryClientInstance.cancelQueries(filters)
    await queryClientInstance.refetchQueries(filters)
  }, [queryClientInstance])

  /**
   * Every catalog whose cache has gone stale, for the model menu opening.
   * Remote catalogs are not polled, so without this a model added while the
   * panel stayed open would be missing until a manual refresh.
   */
  const refreshStale = useCallback(
    () =>
      queryClientInstance.refetchQueries({
        queryKey: queryKeys.model.providerModelLists(),
        stale: true,
        type: "active"
      }),
    [queryClientInstance]
  )

  const { mutateAsync: deleteModel } = useMutation({
    mutationFn: async (
      target: { modelName: string; providerId?: string } | string
    ) => {
      const modelName = typeof target === "string" ? target : target.modelName
      const providerId =
        (typeof target === "string" ? undefined : target.providerId) ||
        models.find((m) => m.name === modelName)?.providerId ||
        selectedModelRef?.providerId ||
        DEFAULT_PROVIDER_ID

      // The adapter owns the wire format; the page only names the model.
      const { deleted } = await extensionRpcClient.call(
        RpcMethod.ModelsDelete,
        { model: modelName, providerId }
      )
      if (!deleted) {
        throw createAppError("Model delete is not supported by this provider", {
          kind: "provider"
        })
      }
    },
    onSuccess: () => {
      queryClientInstance.invalidateQueries({
        queryKey: queryKeys.model.providerList()
      })
    },
    onError: (err) => {
      logger.error("Error deleting model", "useProviderModels", { error: err })
    }
  })

  const error = modelsError ? t("errors.failed_to_fetch_models") : null
  /**
   * Ready means a chat model can be selected. A catalog holding only embedding
   * models used to read as ready, so the panel offered starter prompts and
   * Send then failed with no model to send to. The model the user already
   * selected stays eligible even if its name reads like an embedding model.
   */
  const chatModelCount = models.filter(
    (model) => isChatModel(model) || model.name === selectedModel
  ).length
  const status = isLoading
    ? "loading"
    : error
      ? "error"
      : chatModelCount === 0
        ? "empty"
        : "ready"

  const selectedProviderCapabilities: ProviderCapabilities | null = (() => {
    return getProviderCapabilities(selectedProviderId)
  })()
  const isOllama = selectedProviderId === DEFAULT_PROVIDER_ID
  const versionError = versionRawError ? "Failed to connect to provider" : null

  return {
    models,
    selectedModel,
    selectedModelRef,
    isSelectedModelLoading:
      !selectedModel && (isModelRefLoading || isLegacyModelLoading),
    setSelectedModel: persistSelectedModel,
    selectionConflictModel: workspaceModel ? null : selectionConflictModel,
    /** The workspace's preferred model when it can still be used. */
    workspaceModel,
    clearSelectionConflict: () => setSelectionConflictModel(null),
    isLoading,
    error,
    refresh,
    refreshProvider,
    toggleCloudModels,
    refreshStale,
    status,
    /** Whether the catalogs list anything at all, chat or embedding. */
    hasAnyModel: models.length > 0,
    version: isOllama ? version : null,
    versionError,
    deleteModel,
    selectedProviderId,
    selectedProviderCapabilities,
    /** The selected model's provider endpoint, for where-does-text-go notices. */
    selectedProviderBaseUrl: selectedProvider?.baseUrl ?? "",
    canProbeSelectedProvider: selectedProvider !== undefined,
    /**
     * Whether the selected model's provider is actually known, rather than the
     * Ollama fallback standing in while catalogs load or a reference is stale.
     */
    selectedProviderKnown:
      (selectedModelRef !== null || selectedModelData !== undefined) &&
      selectedProvider !== undefined,
    unavailableProviders,
    unverifiedProviders,
    /** Each enabled provider's own catalog answer, keyed by provider id. */
    providerCatalogs,
    /** The providers chats can reach, with the addresses they are sent to. */
    enabledProviders,
    /** False until the enabled-provider list itself has been read. */
    providersKnown: providerList !== undefined,
    /** The enabled-provider list could not be read, so it is not known. */
    providersReadFailed: providerList === undefined && providersError != null,
    /** Whether Ollama is on, so a menu can offer it before it lists a model. */
    ollamaEnabled: enabledProviders.some(
      (provider) => provider.id === DEFAULT_PROVIDER_ID
    )
  }
}
