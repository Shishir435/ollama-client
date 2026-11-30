import { browser } from "@/lib/browser-api"
import { STORAGE_KEYS } from "@/lib/constants/keys"
import { ProviderStorageKey } from "@/lib/providers/types"
import { withStorageWriteLock } from "./storage-write-lock"
import { exceedsSyncItemLimit } from "./sync-quota"

export const portableOverflowKeys: ReadonlySet<string> = new Set(
  Object.keys(STORAGE_KEYS.PORTABLE_OVERFLOW)
)

/** A distinct local key keeps historical local copies from shadowing current sync data. */
export const overflowKey = (key: string) => STORAGE_KEYS.PORTABLE_OVERFLOW[key]

export const withPortableSettingsLock = <T>(work: () => Promise<T>) =>
  withStorageWriteLock("ollama-client:portable-settings", work)

const readOverflowValue = async (key: string) => {
  const localKey = overflowKey(key)
  const values = await browser.storage.local.get(localKey)
  return values?.[localKey]
}

export const readPortableValue = async <T>(
  key: string,
  readSync: () => Promise<T | undefined>
): Promise<T | undefined> => {
  const raw = await readOverflowValue(key)
  return raw === undefined ? readSync() : JSON.parse(raw as string)
}

/** The synced value committed, but a previous device-local override still needs removal. */
export class OverflowCleanupError extends Error {}

export const writePortableValue = (
  key: string,
  value: unknown,
  writeSync: () => Promise<unknown>
): Promise<void> =>
  withStorageWriteLock(
    key === ProviderStorageKey.CONFIG
      ? "ollama-client:portable-provider-config"
      : "ollama-client:portable-settings",
    async () => {
      const nativeValue = JSON.stringify(value)
      const localKey = overflowKey(key)
      if (exceedsSyncItemLimit(key, nativeValue)) {
        await browser.storage.local.set({ [localKey]: nativeValue })
        return
      }
      const hadOverflow = (await readOverflowValue(key)) !== undefined
      await writeSync()
      if (hadOverflow) {
        try {
          await browser.storage.local.remove(localKey)
        } catch (cause) {
          throw new OverflowCleanupError(
            "Could not clear the previous device-local setting",
            { cause }
          )
        }
      }
    }
  )

export const watchPortableOverflow = (key: string, refresh: () => void) => {
  if (!portableOverflowKeys.has(key)) return () => {}
  const localKey = overflowKey(key)
  const listener = (changes: Record<string, unknown>, area: string) => {
    if (area === "local" && localKey in changes) refresh()
  }
  browser.storage.onChanged.addListener(listener)
  return () => browser.storage.onChanged.removeListener(listener)
}
