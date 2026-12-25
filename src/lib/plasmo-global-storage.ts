import { Storage } from "@plasmohq/storage"
import { STORAGE_KEYS } from "@/lib/constants"
import {
  overflowKey,
  portableOverflowKeys,
  readPortableValue,
  writePortableValue,
  withPortableSettingsLock
} from "@/lib/storage/portable-overflow"
import { getStorageKeyMetadata } from "@/lib/storage/storage-key-registry"
import {
  settingWriteLockName,
  withStorageWriteLock
} from "@/lib/storage/storage-write-lock"
import { assertSyncStorageQuota } from "@/lib/storage/sync-quota"

/**
 * A device-local key reached the sync area. Thrown rather than rerouted: the
 * caller asked for the wrong area, and silently writing somewhere else would
 * leave its later read looking in the place it named.
 */
export class DeviceLocalKeyInSyncError extends Error {
  constructor(readonly key: string) {
    super(
      `Storage key ${key} is registered device-local and must not be written to sync`
    )
    this.name = "DeviceLocalKeyInSyncError"
  }
}

class GuardedSyncStorage extends Storage {
  constructor() {
    super({ area: "sync" })

    // Plasmo's setters converge on this instance field after serializing the
    // values and namespacing the keys. Check the native batch before writing it.
    const rawSetMany = this.rawSetMany.bind(this)
    this.rawSetMany = async (items) => {
      for (const nativeKey of Object.keys(items)) {
        const key = this.getUnnamespacedKey(nativeKey)
        if (isDeviceLocalStorageKey(key)) {
          throw new DeviceLocalKeyInSyncError(key)
        }
      }
      await assertSyncStorageQuota(items)
      return rawSetMany(items)
    }
  }
}

export const plasmoSyncStorage: Storage = new GuardedSyncStorage()
export const plasmoDeviceStorage = new Storage({ area: "local" })

/**
 * Text on its way from a page or the address bar to the chat. It may be headed
 * for a temporary chat, so it waits in memory: the session area never reaches
 * disk. Firefox before 115 has no such area and keeps using the local one.
 */
const HANDOFF_KEYS = new Set<string>([
  STORAGE_KEYS.BROWSER.PENDING_SELECTION_TEXT,
  STORAGE_KEYS.BROWSER.TAKEN_SELECTIONS,
  STORAGE_KEYS.BROWSER.PENDING_OMNIBOX_QUERY,
  STORAGE_KEYS.BROWSER.PENDING_FIND_PAGE
])
const plasmoHandoffStorage = globalThis.chrome?.storage?.session
  ? new Storage({ area: "session" })
  : plasmoDeviceStorage

const EXTRA_DEVICE_LOCAL_KEYS = new Set([
  "embeddings.migration.embedding_dim.v1.completed",
  "embeddings.migration.embedding_dim.v1.progress"
])

export const isDeviceLocalStorageKey = (key: string) =>
  getStorageKeyMetadata(key)?.scope === "device-local" ||
  EXTRA_DEVICE_LOCAL_KEYS.has(key)

export const getPlasmoStorageForKey = (key: string) => {
  if (HANDOFF_KEYS.has(key)) return plasmoHandoffStorage
  return isDeviceLocalStorageKey(key) ? plasmoDeviceStorage : plasmoSyncStorage
}

/**
 * A legacy sync value is moved to local under the setting lock. A caller
 * doing a locked read-modify-write passes true to reuse the lock it holds.
 */
export const getPlasmoStoredValue = async <T>(
  key: string,
  holdingWriteLock = false
): Promise<T | undefined> => {
  if (portableOverflowKeys.has(key))
    return readPortableValue(key, () => plasmoSyncStorage.get<T>(key))
  if (!isDeviceLocalStorageKey(key)) {
    return plasmoSyncStorage.get<T>(key)
  }

  const localValue = await plasmoDeviceStorage.get<T>(key)
  if (localValue !== undefined && localValue !== null) return localValue

  const legacySyncValue = await plasmoSyncStorage.get<T>(key)
  if (legacySyncValue !== undefined && legacySyncValue !== null) {
    if (!holdingWriteLock) {
      return withStorageWriteLock(settingWriteLockName(key), () =>
        getPlasmoStoredValue<T>(key, true)
      )
    }
    await plasmoDeviceStorage.set(key, legacySyncValue)
    await plasmoSyncStorage.remove(key).catch(() => undefined)
  }
  return legacySyncValue
}

export const setPlasmoStoredValue = async <T>(
  key: string,
  value: T
): Promise<void> => {
  if (portableOverflowKeys.has(key))
    return writePortableValue(key, value, () =>
      plasmoSyncStorage.set(key, value)
    )
  // The quota check lives on the sync instance, so routing is all this owes:
  // device-local keys go to an area with no per-item ceiling.
  await getPlasmoStorageForKey(key).set(key, value)
}

export const removePlasmoStoredValue = async (key: string): Promise<void> => {
  if (portableOverflowKeys.has(key))
    return withPortableSettingsLock(async () => {
      await plasmoSyncStorage.remove(key)
      await plasmoDeviceStorage.remove(overflowKey(key))
    })
  await getPlasmoStorageForKey(key).remove(key)
}
