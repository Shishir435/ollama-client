import { RpcMethod } from "@ollama-client/contracts/rpc"
import { liveQuery } from "dexie"
import { useCallback, useEffect, useMemo, useState } from "react"
import { setConnectorEnabled } from "@/features/connectors/hooks/connector-commands"
import { useConnectorList } from "@/features/connectors/hooks/use-connector-list"
import { useProviderModels } from "@/features/model/hooks/use-provider-models"
import {
  setWebSearchConfig,
  useWebSearchConfig
} from "@/features/web-search/stores/web-search-config-store"
import { browser } from "@/lib/browser-api"
import { STORAGE_KEYS } from "@/lib/constants"
import { readNativeIndexState } from "@/lib/embeddings/native/state"
import { configuredEndpoint } from "@/lib/providers/base-url"
import {
  classifyEndpointScope,
  type EndpointScope
} from "@/lib/providers/endpoint-scope"
import { isOllamaCloudModel } from "@/lib/providers/provider-errors"
import {
  type ProviderConfig,
  ProviderId,
  ProviderStorageKey
} from "@/lib/providers/types"
import { overflowKey } from "@/lib/storage/portable-overflow"
import { getWebSearchBackend } from "@/lib/tools/web-search"
import { extensionRpcClient } from "@/protocol/extension-client"

/** Where an address is, in the words the page uses. */
export type DestinationScope = "device" | "network" | "internet"

export type DestinationKind = "provider" | "web-search" | "connector"

export interface DataDestination {
  id: string
  kind: DestinationKind
  /** Provider or connector name; for web search, the backend's label key. */
  name: string
  /** Hostname and port only, never a path, query or credentials. */
  host: string
  scope: DestinationScope
  embedding?: "also" | "only"
  /** The sites a search finds are asked for their pages too. */
  opensResults?: boolean
}

const SCOPES: Partial<Record<EndpointScope, DestinationScope>> = {
  loopback: "device",
  "local-network": "network",
  remote: "internet"
}

/**
 * The host a person would recognise, or nothing for an unreadable address.
 * Credentials in the address are dropped before it is judged: a provider
 * reached with them still receives the prompt, so it must still be listed.
 */
const describeAddress = (
  address: string | undefined
): Pick<DataDestination, "host" | "scope"> | null => {
  if (!address) return null
  let url: URL
  try {
    url = new URL(address)
  } catch {
    return null
  }
  url.username = ""
  url.password = ""
  const scope = SCOPES[classifyEndpointScope(url.href)]
  return scope && url.host ? { host: url.host, scope } : null
}

const describeProvider = (
  provider: Pick<ProviderConfig, "id" | "name" | "baseUrl">
): DataDestination | null => {
  const address =
    provider.id === ProviderId.BROWSER
      ? { host: "", scope: "device" as const }
      : describeAddress(configuredEndpoint(provider))
  return address
    ? {
        id: `provider:${provider.id}`,
        kind: "provider",
        name: provider.name,
        ...address
      }
    : null
}

const EMBEDDING_ROUTE_KEYS = [
  STORAGE_KEYS.EMBEDDINGS.CONFIG,
  STORAGE_KEYS.EMBEDDINGS.SELECTED_MODEL,
  STORAGE_KEYS.PROVIDER.SELECTED_MODEL,
  STORAGE_KEYS.PROVIDER.SELECTED_MODEL_REF,
  ProviderStorageKey.CONFIG,
  overflowKey(ProviderStorageKey.CONFIG),
  ProviderStorageKey.MODEL_MAPPINGS,
  ProviderStorageKey.MODEL_MAPPINGS_V2,
  overflowKey(ProviderStorageKey.MODEL_MAPPINGS_V2)
]

/** Resolve what the embedding runtime can actually call without sending text. */
const useEmbeddingDestinations = () => {
  const [destinations, setDestinations] = useState<DataDestination[] | null>(
    null
  )
  const [failed, setFailed] = useState(false)
  const [read, setRead] = useState(0)
  const retry = useCallback(() => setRead((value) => value + 1), [])

  useEffect(() => {
    let active = true
    let generation = 0
    let mode: "external" | "bundled" | "rebuild" | undefined
    const load = () => {
      if (!mode) return
      const current = mode
      const mine = ++generation
      setDestinations(null)
      setFailed(false)
      if (current === "bundled") {
        setDestinations([])
        return
      }
      // A rebuild pins the first usable route to keep all vectors compatible.
      void extensionRpcClient
        .call(RpcMethod.ProvidersList, {
          embeddingRoutes: current === "rebuild" ? "preferred" : "all"
        })
        .then(({ embeddingDestinations }) => {
          if (!active || mine !== generation) return
          if (!embeddingDestinations) {
            setFailed(true)
            return
          }
          setDestinations(
            embeddingDestinations.flatMap(({ id, name, origin }) => {
              const destination = describeProvider({
                id,
                name,
                baseUrl: origin
              })
              return destination
                ? [{ ...destination, embedding: "only" as const }]
                : []
            })
          )
        })
        .catch(() => {
          if (active && mine === generation) setFailed(true)
        })
    }
    const subscription = liveQuery(readNativeIndexState).subscribe({
      next: (state) => {
        const next =
          state.mode === "bundled" &&
          state.migration === "building" &&
          state.target === "external"
            ? "rebuild"
            : state.mode
        if (mode !== next) {
          mode = next
          load()
        }
      },
      error: () => {
        generation += 1
        mode = undefined
        setFailed(true)
      }
    })
    const onStorageChange = (changes: Record<string, unknown>) => {
      if (EMBEDDING_ROUTE_KEYS.some((key) => key in changes)) {
        // Let other storage listeners invalidate their config caches first.
        queueMicrotask(() => {
          if (active) load()
        })
      }
    }
    browser.storage.onChanged.addListener(onStorageChange)
    return () => {
      active = false
      subscription.unsubscribe()
      browser.storage.onChanged.removeListener(onStorageChange)
    }
  }, [read])

  return { destinations, failed, retry }
}

/**
 * Every place the current settings send something, built from those settings
 * including providers reachable only through embedding routes.
 * Connectors are read through their RPC, which never returns a secret.
 */
export const useDataDestinations = () => {
  const {
    enabledProviders = [],
    selectedProviderId,
    selectedModel,
    models = [],
    providersKnown,
    providersReadFailed = false,
    refresh: retryChatProviders
  } = useProviderModels()
  const {
    destinations: embeddingDestinations,
    failed: embeddingReadFailed,
    retry: retryEmbeddings
  } = useEmbeddingDestinations()
  const retryProviders = useCallback(() => {
    if (providersReadFailed) void retryChatProviders()
    if (embeddingReadFailed) retryEmbeddings()
  }, [
    providersReadFailed,
    retryChatProviders,
    embeddingReadFailed,
    retryEmbeddings
  ])
  const { config: webSearch } = useWebSearchConfig()
  /** The normalized config is a new object each render; key on its parts. */
  const searchEnabled = webSearch.enabled
  const searchProvider = webSearch.provider
  const searchEndpoint = webSearch.endpoint
  const opensResults =
    webSearch.readPages !== false && webSearch.executionSource !== "native"
  const {
    connectors,
    error: connectorReadFailed,
    retry: retryConnectors,
    updateConnector
  } = useConnectorList()

  /**
   * A local Ollama daemon can forward a cloud model's prompts off-device, but
   * only while that provider is enabled: chat refuses a disabled one.
   */
  const ollama =
    (selectedProviderId === ProviderId.OLLAMA ||
      selectedProviderId?.startsWith("custom:ollama:")) &&
    enabledProviders.some((provider) => provider.id === selectedProviderId)
  const cloudModel =
    ollama &&
    (isOllamaCloudModel(selectedModel) ||
      models.some(
        (model) =>
          model.name === selectedModel &&
          (model.providerId ?? ProviderId.OLLAMA) === selectedProviderId &&
          (model.cloud || model.details?.format === "cloud")
      ))
  const destinations = useMemo(() => {
    const providerKey = (destination: DataDestination) =>
      `${destination.id}:${destination.host}`
    const providers = new Map<string, DataDestination>()
    for (const provider of enabledProviders) {
      const destination = describeProvider(provider)
      if (destination) providers.set(providerKey(destination), destination)
    }
    for (const destination of embeddingDestinations ?? []) {
      const key = providerKey(destination)
      const existing = providers.get(key)
      providers.set(
        key,
        existing
          ? { ...existing, embedding: existing.embedding ?? "also" }
          : destination
      )
    }
    const list = [...providers.values()]
    if (
      cloudModel &&
      !list.some(
        (item) => item.host === "ollama.com" && item.embedding !== "only"
      )
    ) {
      list.push({
        id: `provider:${selectedProviderId}`,
        kind: "provider",
        name: "Ollama Cloud",
        host: "ollama.com",
        scope: "internet"
      })
    }
    if (searchEnabled) {
      const backend = getWebSearchBackend(searchProvider)
      const address = describeAddress(
        backend?.fields.includes("endpoint")
          ? searchEndpoint?.trim() || backend.baseUrl
          : backend?.baseUrl
      )
      if (backend && address) {
        list.push({
          id: `web-search:${searchProvider}`,
          kind: "web-search",
          name: backend.labelKey,
          ...(opensResults && { opensResults }),
          ...address
        })
      }
    }
    for (const connector of connectors ?? []) {
      if (!connector.enabled) continue
      const address = describeAddress(connector.url)
      if (address) {
        list.push({
          id: `connector:${connector.id}`,
          kind: "connector",
          name: connector.name,
          ...address
        })
      }
    }
    return list
  }, [
    enabledProviders,
    cloudModel,
    selectedProviderId,
    embeddingDestinations,
    searchEnabled,
    searchProvider,
    searchEndpoint,
    opensResults,
    connectors
  ])

  /**
   * Stops sending to a web search service or a connector from this list. A
   * provider is turned off on Models instead: switching off the chat model's
   * own server deserves its page, its draft and its test.
   */
  const turnOff = useCallback(
    async (destination: DataDestination) => {
      /**
       * Both writes start from what is stored now rather than this page's
       * copy, and resolve only once storage has them, so the card confirms a
       * turn-off that happened and never undoes an edit made elsewhere.
       */
      if (destination.kind === "web-search") {
        await setWebSearchConfig((stored) => ({ ...stored, enabled: false }))
        return
      }
      if (destination.kind !== "connector") return
      const id = destination.id.slice("connector:".length)
      await updateConnector(() => setConnectorEnabled(id, false))
    },
    [updateConnector]
  )

  return {
    turnOff,
    destinations,
    /**
     * An unread provider list looks like no providers at all, so the page
     * would say nothing leaves this computer; wait for each inventory.
     */
    loading:
      (connectors === null && !connectorReadFailed) ||
      (!providersKnown && !providersReadFailed) ||
      (embeddingDestinations === null && !embeddingReadFailed),
    connectorReadFailed,
    retryConnectors,
    providerReadFailed: providersReadFailed || embeddingReadFailed,
    retryProviders,
    /** Addresses outside this computer, which is what a person asks about. */
    offDevice: destinations.filter((item) => item.scope !== "device")
  }
}
