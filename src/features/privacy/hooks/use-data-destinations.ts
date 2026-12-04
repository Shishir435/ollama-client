import type { PublicConnector } from "@ollama-client/contracts/connector-rpc"
import { useCallback, useEffect, useMemo, useState } from "react"
import {
  loadConnectors,
  saveConnector
} from "@/features/connectors/hooks/connector-commands"
import { useProviderModels } from "@/features/model/hooks/use-provider-models"
import { useWebSearchConfig } from "@/features/web-search/stores/web-search-config-store"
import { configuredEndpoint } from "@/lib/providers/base-url"
import {
  classifyEndpointScope,
  type EndpointScope
} from "@/lib/providers/endpoint-scope"
import { ProviderId } from "@/lib/providers/types"
import { getWebSearchBackend } from "@/lib/tools/web-search"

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

/**
 * Every place the current settings send something, built from those settings
 * rather than written down: turning a feature off removes it from the list.
 * Connectors are read through their RPC, which never returns a secret.
 */
export const useDataDestinations = () => {
  const { enabledProviders = [] } = useProviderModels()
  const { config: webSearch, updateConfig: updateWebSearch } =
    useWebSearchConfig()
  /** The normalized config is a new object each render; key on its parts. */
  const searchEnabled = webSearch.enabled
  const searchProvider = webSearch.provider
  const searchEndpoint = webSearch.endpoint
  const [connectors, setConnectors] = useState<PublicConnector[] | null>(null)

  useEffect(() => {
    let active = true
    loadConnectors()
      .then((list) => {
        if (active) setConnectors(list)
      })
      .catch(() => {
        if (active) setConnectors([])
      })
    return () => {
      active = false
    }
  }, [])

  const destinations = useMemo(() => {
    const list: DataDestination[] = []
    for (const provider of enabledProviders) {
      const address =
        provider.id === ProviderId.BROWSER
          ? null
          : describeAddress(configuredEndpoint(provider))
      if (provider.id === ProviderId.BROWSER) {
        list.push({
          id: `provider:${provider.id}`,
          kind: "provider",
          name: provider.name,
          host: "",
          scope: "device"
        })
      } else if (address) {
        list.push({
          id: `provider:${provider.id}`,
          kind: "provider",
          name: provider.name,
          ...address
        })
      }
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
    searchEnabled,
    searchProvider,
    searchEndpoint,
    connectors
  ])

  /**
   * Stops sending to a web search service or a connector from this list. A
   * provider is turned off on Models instead: switching off the chat model's
   * own server deserves its page, its draft and its test.
   */
  const turnOff = useCallback(
    async (destination: DataDestination) => {
      if (destination.kind === "web-search") {
        updateWebSearch({ enabled: false })
        return
      }
      if (destination.kind !== "connector") return
      const connector = connectors?.find(
        (item) => `connector:${item.id}` === destination.id
      )
      if (!connector) return
      const saved = await saveConnector({
        id: connector.id,
        type: connector.type,
        name: connector.name,
        url: connector.url,
        enabled: false,
        auth: connector.auth,
        secret: { state: "unchanged" }
      })
      setConnectors(
        (current) =>
          current?.map((item) => (item.id === saved.id ? saved : item)) ??
          current
      )
    },
    [connectors, updateWebSearch]
  )

  return {
    turnOff,
    destinations,
    /** Connectors are read once; until then the list may be missing them. */
    loading: connectors === null,
    /** Addresses outside this computer, which is what a person asks about. */
    offDevice: destinations.filter((item) => item.scope !== "device")
  }
}
