import { create } from "zustand"
import { getWebSearchConfig, setWebSearchConfig } from "@/lib/tools/web-search"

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
const keyRemovalStore = create<{ provider: string | null }>(() => ({
  provider: null
}))

let timer: ReturnType<typeof setTimeout> | undefined
let listening = false

const stopTimer = () => {
  clearTimeout(timer)
  timer = undefined
}

/** Deletes the key, unless the stored provider changed or its key is already gone. */
const commit = async (provider: string): Promise<void> => {
  stopTimer()
  keyRemovalStore.setState({ provider: null })
  const stored = await getWebSearchConfig()
  if (stored.provider !== provider || !stored.apiKey) return
  const { [provider]: _removed, ...otherKeys } = stored.apiKeysByProvider ?? {}
  await setWebSearchConfig({
    ...stored,
    apiKey: "",
    apiKeysByProvider: otherKeys
  })
}

/** Commits whatever is still waiting; the page is closing and Undo goes with it. */
export const flushWebSearchKeyRemoval = (): Promise<void> => {
  const { provider } = keyRemovalStore.getState()
  return provider ? commit(provider) : Promise.resolve()
}

export const queueWebSearchKeyRemoval = (provider: string): void => {
  stopTimer()
  keyRemovalStore.setState({ provider })
  timer = setTimeout(() => void commit(provider), KEY_REMOVAL_UNDO_MS)
  if (!listening && typeof window !== "undefined") {
    listening = true
    window.addEventListener("pagehide", () => void flushWebSearchKeyRemoval())
  }
}

export const undoWebSearchKeyRemoval = (): void => {
  stopTimer()
  keyRemovalStore.setState({ provider: null })
}

/** The provider whose key is waiting to be removed, if any. */
export const usePendingWebSearchKeyRemoval = () =>
  keyRemovalStore((state) => state.provider)
