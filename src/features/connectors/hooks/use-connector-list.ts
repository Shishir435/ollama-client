import type { PublicConnector } from "@ollama-client/contracts/connector-rpc"
import { useCallback, useEffect, useRef, useState } from "react"
import { STORAGE_KEYS } from "@/lib/constants"
import { getPlasmoStorageForKey } from "@/lib/plasmo-global-storage"
import { loadConnectors } from "./connector-commands"

/** Refreshes each caller on the page, including the Status sidebar badge. */
const listReaders = new Set<() => void>()
const retry = () => {
  for (const load of listReaders) load()
}

/**
 * Reads the public connector list again whenever storage changes. A failed
 * read leaves the last good list available and can be retried.
 */
export const useConnectorList = () => {
  const [connectors, setConnectors] = useState<PublicConnector[] | null>(null)
  const [error, setError] = useState(false)
  const appliedReads = useRef(0)

  useEffect(() => {
    let active = true
    let generation = 0
    const load = () => {
      const mine = ++generation
      loadConnectors()
        .then((list) => {
          if (active && mine === generation) {
            appliedReads.current += 1
            setConnectors(list)
            setError(false)
          }
        })
        .catch(() => {
          if (active && mine === generation) setError(true)
        })
    }
    listReaders.add(load)
    load()
    const key = STORAGE_KEYS.CONNECTORS.LIST
    const storage = getPlasmoStorageForKey(key)
    const watch = { [key]: load }
    storage.watch(watch)
    return () => {
      active = false
      listReaders.delete(load)
      storage.unwatch(watch)
    }
  }, [])

  /** Shows the mutation response until a newer list read supplies the state. */
  const updateConnector = useCallback(
    async (mutate: () => Promise<PublicConnector>) => {
      const version = appliedReads.current
      const connector = await mutate()
      if (version !== appliedReads.current) return
      setConnectors(
        (current) =>
          current?.map((item) =>
            item.id === connector.id ? connector : item
          ) ?? current
      )
    },
    []
  )

  return { connectors, error, retry, updateConnector }
}
