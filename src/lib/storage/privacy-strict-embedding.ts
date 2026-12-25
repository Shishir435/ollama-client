import { STORAGE_KEYS } from "@/lib/constants"
import {
  getPlasmoStoredValue,
  plasmoDeviceStorage,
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
const { FILE_UPLOAD_CONFIG, GROUNDED_ONLY_MODE, MEMORY_ENABLED, TABS_ACCESS } =
  SETTINGS

/**
 * "Privacy strict" promised no automatic embedding but wrote two switches that
 * nothing read. Nothing else in the current app writes them, so both stored as
 * off means the profile applied that preset: carry the promise over to the
 * switches that work. A memory switch the user set by hand stays as it is.
 * Page-only answers go off while page access is off, since the pair refuses
 * every question.
 *
 * Runs on every start, after an interrupted settings import has recovered. An
 * import still waiting to recover would put the old values back over these, so
 * that start is left alone. The old switches are removed last: a run that is cut
 * short is repeated on the next start, and a finished one never is.
 * Returns whether the profile had applied the preset.
 */
export const settlePrivacyStrictEmbedding = async (
  signal?: AbortSignal
): Promise<boolean> =>
  withSettingWriteLocks(
    [
      AUTO_EMBED_CHAT,
      GLOBAL_AUTO_EMBED,
      FILE_UPLOAD_CONFIG.key,
      GROUNDED_ONLY_MODE.key,
      MEMORY_ENABLED.key,
      TABS_ACCESS.key
    ],
    async () => {
      const [chat, everything, pendingImport] = await Promise.all([
        getPlasmoStoredValue<unknown>(AUTO_EMBED_CHAT, true),
        getPlasmoStoredValue<unknown>(GLOBAL_AUTO_EMBED, true),
        plasmoDeviceStorage.get<unknown>(STORAGE_KEYS.BACKUP.IMPORT_JOURNAL)
      ])
      if (chat !== false || everything !== false || pendingImport != null)
        return false
      signal?.throwIfAborted()
      if ((await readStoredSetting(MEMORY_ENABLED, true)) === undefined)
        await writeSettingHoldingLock(MEMORY_ENABLED, false)
      await writeSettingHoldingLock(FILE_UPLOAD_CONFIG, {
        ...(await readSetting(FILE_UPLOAD_CONFIG, true)),
        autoEmbedFiles: false
      })
      if (
        !(await readSetting(TABS_ACCESS, true)) &&
        (await readSetting(GROUNDED_ONLY_MODE, true))
      )
        await writeSettingHoldingLock(GROUNDED_ONLY_MODE, false)
      signal?.throwIfAborted()
      await removePlasmoStoredValue(AUTO_EMBED_CHAT)
      await removePlasmoStoredValue(GLOBAL_AUTO_EMBED)
      return true
    }
  )
