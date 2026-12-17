import { browser } from "@/lib/browser-api"
import { RETIRED_STORAGE_KEYS } from "./storage-key-registry"

/**
 * Drop the retired agent's leftovers from sync and local storage so they stop
 * using sync quota and showing up as skipped keys in backups. Session-only
 * keys are included for completeness; they end with the browser session.
 */
export const removeRetiredStorageKeys = async (): Promise<void> => {
  const keys = [...RETIRED_STORAGE_KEYS]
  await Promise.all([
    browser.storage.sync.remove(keys),
    browser.storage.local.remove(keys)
  ])
}
