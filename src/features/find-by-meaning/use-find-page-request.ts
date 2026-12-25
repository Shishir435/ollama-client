import { useEffect } from "react"
import { browser } from "@/lib/browser-api"
import { isChatTab } from "@/lib/chat-tab"
import { STORAGE_KEYS } from "@/lib/constants"
import { logger } from "@/lib/logger"
import { getPlasmoStorageForKey } from "@/lib/plasmo-global-storage"
import type { PendingFindPage } from "@/types/messaging"
import { useFindPageStore } from "./stores/find-page-store"

const KEY = STORAGE_KEYS.BROWSER.PENDING_FIND_PAGE
const storage = getPlasmoStorageForKey(KEY)

/** Long enough for a panel that opened with the click to load, and no longer. */
const REQUEST_TTL_MS = 30_000

const take = async (request?: PendingFindPage): Promise<void> => {
  if (!request) return
  if (request.windowId !== undefined) {
    const { id } = await browser.windows.getCurrent()
    if (id !== request.windowId) return
  }
  await storage.remove(KEY)
  if (Date.now() - request.at <= REQUEST_TTL_MS)
    useFindPageStore.getState().setOpen(true)
}

const takeSafely = (request?: PendingFindPage): void => {
  take(request).catch((error) =>
    logger.warn("Could not open the page search", "FindPage", { error })
  )
}

/** Opens the page search when it was chosen from the menu of a page here. */
export const useFindPageRequest = (): void => {
  useEffect(() => {
    /** A chat in a full tab has no page beside it to search. */
    if (isChatTab()) return
    const watcher = {
      [KEY]: ({ newValue }: { newValue?: PendingFindPage }) =>
        takeSafely(newValue)
    }
    storage.watch(watcher)
    storage.get<PendingFindPage>(KEY).then(takeSafely, () => undefined)
    return () => {
      storage.unwatch(watcher)
    }
  }, [])
}
