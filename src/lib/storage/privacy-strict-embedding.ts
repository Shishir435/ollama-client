import { STORAGE_KEYS } from "@/lib/constants"
import {
  getPlasmoStoredValue,
  removePlasmoStoredValue
} from "@/lib/plasmo-global-storage"
import {
  readSetting,
  readStoredSetting,
  withSettingWriteLocks,
  writeSettingHoldingLock
} from "./setting-access"
import { SETTINGS } from "./settings"

const { AUTO_EMBED_CHAT, GLOBAL_AUTO_EMBED } = STORAGE_KEYS.EMBEDDINGS

/**
 * "Privacy strict" promised no automatic embedding but wrote two switches that
 * nothing read. Nothing else in the current app writes them, so both stored as
 * off means the profile applied that preset: carry the promise over to the
 * switches that work. A memory switch the user set by hand stays as it is.
 *
 * Both old switches are removed at the end, so this happens once.
 * Returns whether the profile had applied the preset.
 */
export const settlePrivacyStrictEmbedding = async (): Promise<boolean> => {
  const [chat, everything] = await Promise.all([
    getPlasmoStoredValue<unknown>(AUTO_EMBED_CHAT),
    getPlasmoStoredValue<unknown>(GLOBAL_AUTO_EMBED)
  ])
  if (chat !== false || everything !== false) return false
  const { MEMORY_ENABLED, FILE_UPLOAD_CONFIG } = SETTINGS
  await withSettingWriteLocks(
    [MEMORY_ENABLED.key, FILE_UPLOAD_CONFIG.key],
    async () => {
      if ((await readStoredSetting(MEMORY_ENABLED, true)) === undefined)
        await writeSettingHoldingLock(MEMORY_ENABLED, false)
      await writeSettingHoldingLock(FILE_UPLOAD_CONFIG, {
        ...(await readSetting(FILE_UPLOAD_CONFIG, true)),
        autoEmbedFiles: false
      })
    }
  )
  await Promise.all([
    removePlasmoStoredValue(AUTO_EMBED_CHAT),
    removePlasmoStoredValue(GLOBAL_AUTO_EMBED)
  ])
  return true
}
