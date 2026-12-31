import { create } from "zustand"
import { logger } from "@/lib/logger"
import {
  setWebSearchConfig,
  type WebSearchProviderId
} from "@/lib/tools/web-search"

/** How long Undo stays offered before a removed search key is really deleted. */
export const KEY_REMOVAL_UNDO_MS = 6000

/**
 * A web-search key removal waiting out its Undo window.
 *
 * It lives here, not in the settings form, because the form is not where the
 * decision ends: leaving the tab unmounts it, and a removal owned by the form
 * was silently dropped with it. The form only asks for a removal or an Undo;
 * this module keeps the timer for as long as the page lives, commits early
 * when the page goes away, and writes the result to storage.
 */
const keyRemovalStore = create<{ provider: WebSearchProviderId | null }>(
  () => ({
    provider: null
  })
)

/** Components subscribe through this name: React Compiler caches a call it cannot tell is a hook. */
const useKeyRemovalStore = keyRemovalStore

let timer: ReturnType<typeof setTimeout> | undefined
let listening = false
/** Tells the user a removal did not happen; supplied by whoever queued it. */
let reportFailure: (() => void) | undefined

const stopTimer = () => {
  clearTimeout(timer)
  timer = undefined
}

/**
 * Deletes that provider's key, also when another provider is in use. A failed write leaves the key saved, so the user is told it is still
 * in use rather than shown a removal that never happened.
 */
const commit = async (provider: WebSearchProviderId): Promise<void> => {
  stopTimer()
  keyRemovalStore.setState({ provider: null })
  const onFailure = reportFailure
  reportFailure = undefined
  try {
    await setWebSearchConfig((stored) => {
      const inUse = stored.provider === provider
      const saved = inUse ? stored.apiKey : stored.apiKeysByProvider?.[provider]
      if (!saved) return
      const { [provider]: _removed, ...otherKeys } =
        stored.apiKeysByProvider ?? {}
      return {
        ...stored,
        ...(inUse && { apiKey: "" }),
        apiKeysByProvider: otherKeys
      }
    })
  } catch (error) {
    logger.error("Web search key removal failed", "webSearchKeyRemoval", {
      provider,
      error
    })
    onFailure?.()
  }
}

/** Commits whatever is still waiting; the page is closing and Undo goes with it. */
export const flushWebSearchKeyRemoval = (): Promise<void> => {
  const { provider } = keyRemovalStore.getState()
  return provider ? commit(provider) : Promise.resolve()
}

export const queueWebSearchKeyRemoval = (
  provider: WebSearchProviderId,
  onFailure?: () => void
): void => {
  stopTimer()
  reportFailure = onFailure
  keyRemovalStore.setState({ provider })
  timer = setTimeout(() => void commit(provider), KEY_REMOVAL_UNDO_MS)
  if (!listening && typeof window !== "undefined") {
    listening = true
    window.addEventListener("pagehide", () => void flushWebSearchKeyRemoval())
  }
}

export const undoWebSearchKeyRemoval = (): void => {
  stopTimer()
  reportFailure = undefined
  keyRemovalStore.setState({ provider: null })
}

/** The provider whose key is waiting to be removed, if any. */
export const usePendingWebSearchKeyRemoval = () =>
  useKeyRemovalStore((state) => state.provider)
