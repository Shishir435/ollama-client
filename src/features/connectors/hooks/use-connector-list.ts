import type { PublicConnector } from "@ollama-client/contracts/connector-rpc"
import { useCallback, useEffect, useState } from "react"
import { STORAGE_KEYS } from "@/lib/constants"
import { getPlasmoStorageForKey } from "@/lib/plasmo-global-storage"
import { loadConnectors } from "./connector-commands"

/**
 * The connectors as the background reports them, read again whenever the
 * stored list changes: a connector fixed or turned off on Tools clears its
 * warning on Status and its row in Privacy without a reload. `null` until the
 * first read answers. The list comes through the RPC, so no secret is read.
 */
export const useConnectorList = () => {
  const [connectors, setConnectors] = useState<PublicConnector[] | null>(null)

  useEffect(() => {
    let active = true
    let generation = 0
    const load = () => {
      const mine = ++generation
      loadConnectors()
        .then((list) => {
          if (active && mine === generation) setConnectors(list)
        })
        .catch(() => {
          if (active && mine === generation) {
            setConnectors((current) => current ?? [])
          }
        })
    }
    load()
    const key = STORAGE_KEYS.CONNECTORS.LIST
    const storage = getPlasmoStorageForKey(key)
    const watch = { [key]: load }
    storage.watch(watch)
    return () => {
      active = false
      storage.unwatch(watch)
    }
  }, [])

  /** Shows a connector the background just answered with, before the watch. */
  const replace = useCallback((connector: PublicConnector) => {
    setConnectors(
      (current) =>
        current?.map((item) => (item.id === connector.id ? connector : item)) ??
        current
    )
  }, [])

  return { connectors, replace }
}
