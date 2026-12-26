import { STORAGE_KEYS } from "@/lib/constants"
import { getPlasmoStorageForKey } from "@/lib/plasmo-global-storage"

const TAKEN_KEY = STORAGE_KEYS.BROWSER.TAKEN_SELECTIONS
const KEPT = 20

const storage = getPlasmoStorageForKey(TAKEN_KEY)

const takenIds = async (): Promise<string[]> => {
  const ids = await storage.get<unknown>(TAKEN_KEY)
  return Array.isArray(ids) ? ids : []
}

/**
 * Which selections a chat has used, by id and never by text. Every page of the
 * extension reads the same list. What is still stored cannot tell this: a newer
 * selection replaces one that no chat has used yet.
 */
export const isHandoffTaken = async (id: string): Promise<boolean> =>
  (await takenIds()).includes(id)

/**
 * Called before the text is used, and rejects when it cannot be saved, so a
 * selection is never used without the other pages knowing.
 */
export const recordHandoffTaken = async (id: string): Promise<void> => {
  await navigator.locks.request(`ollama-client:${TAKEN_KEY}`, async () => {
    const ids = await takenIds()
    await storage.set(TAKEN_KEY, [...ids.slice(1 - KEPT), id])
  })
}
