import { z } from "zod"
import { LEGACY_STORAGE_KEYS, STORAGE_KEYS } from "@/lib/constants"
import { logger } from "@/lib/logger"
import { plasmoSyncStorage } from "@/lib/plasmo-global-storage"
import { ProviderStorageKey } from "@/lib/providers/types"
import { portableSettings } from "@/lib/storage/portable-settings"
import { SelectedModelRefSchema } from "@/lib/storage/setting-schemas"

type StorageLike = Pick<typeof portableSettings, "get" | "set"> &
  Pick<typeof plasmoSyncStorage, "remove">

const ProviderMappingsSchema = z.record(z.string().min(1), z.string().min(1))

/** Bulk prompt and per-model settings are imported directly by their SQLite
 * repositories. Copying a legacy map into another sync key during startup
 * can exhaust the sync quota before SQLite gets a chance to read it.
 *
 * The parameter must not be named `storage`: WXT takes that for its own storage
 * library and adds all of it to the background script. */
export const migrateLegacyProviderStorage = async (
  settings: StorageLike = {
    ...portableSettings,
    remove: (key) => plasmoSyncStorage.remove(key)
  },
  signal?: AbortSignal
): Promise<{ migrated: boolean; migratedKeys: string[] }> => {
  const migratedKeys: string[] = []

  signal?.throwIfAborted()
  const selectedKey = STORAGE_KEYS.PROVIDER.SELECTED_MODEL
  const currentSelection = await settings.get(selectedKey)
  if (!z.string().min(1).safeParse(currentSelection).success) {
    signal?.throwIfAborted()
    const legacy = await settings.get(LEGACY_STORAGE_KEYS.OLLAMA.SELECTED_MODEL)
    if (typeof legacy === "string" && legacy.length > 0) {
      signal?.throwIfAborted()
      await settings.set(selectedKey, legacy)
      migratedKeys.push(selectedKey)
    }
  }

  if (migratedKeys.length > 0) {
    logger.info("Migrated legacy provider storage keys", "ProviderStorage", {
      migratedKeys
    })
  }

  // Best-effort migration for selected model reference:
  // If we have legacy string selection + model mapping, create canonical ref.
  signal?.throwIfAborted()
  const selectedModelRef = await settings.get(
    STORAGE_KEYS.PROVIDER.SELECTED_MODEL_REF
  )
  signal?.throwIfAborted()
  const selectedModelRefResult =
    SelectedModelRefSchema.safeParse(selectedModelRef)
  if (!selectedModelRefResult.success || selectedModelRefResult.data === null) {
    const selectedModelValue = await settings.get<unknown>(
      STORAGE_KEYS.PROVIDER.SELECTED_MODEL
    )
    const selectedModelResult = z.string().min(1).safeParse(selectedModelValue)
    const selectedModel = selectedModelResult.success
      ? selectedModelResult.data
      : undefined
    signal?.throwIfAborted()
    const modelMappingsValue = await settings.get<unknown>(
      ProviderStorageKey.MODEL_MAPPINGS
    )
    const modelMappingsResult =
      ProviderMappingsSchema.safeParse(modelMappingsValue)
    const modelMappings = modelMappingsResult.success
      ? modelMappingsResult.data
      : undefined
    signal?.throwIfAborted()
    // The flat map may already have been migrated to scoped keys
    // (`providerId::modelName`) — check both shapes.
    const scopedMappingsValue = await settings.get<unknown>(
      ProviderStorageKey.MODEL_MAPPINGS_V2
    )
    const scopedMappingsResult =
      ProviderMappingsSchema.safeParse(scopedMappingsValue)
    const scopedMappings = scopedMappingsResult.success
      ? scopedMappingsResult.data
      : undefined
    signal?.throwIfAborted()
    // Parse the provider id out of the key itself (`providerId::modelName`)
    // rather than reconstructing the key from the entry's value — the two are
    // equivalent for well-formed rows, but key-parsing still resolves if a
    // row's value ever disagrees with its key.
    const scopedSuffix = `::${selectedModel}`
    const scopedKey = selectedModel
      ? Object.keys(scopedMappings ?? {}).find((key) =>
          key.endsWith(scopedSuffix)
        )
      : undefined
    const scopedProviderId = scopedKey
      ? scopedKey.slice(0, scopedKey.length - scopedSuffix.length)
      : undefined
    const mappedProviderId =
      (selectedModel ? modelMappings?.[selectedModel] : undefined) ??
      scopedProviderId
    if (selectedModel && mappedProviderId) {
      await settings.set(STORAGE_KEYS.PROVIDER.SELECTED_MODEL_REF, {
        providerId: mappedProviderId,
        modelId: selectedModel
      })
      signal?.throwIfAborted()
      await settings.remove(STORAGE_KEYS.PROVIDER.SELECTION_CONFLICT_MODEL)
      migratedKeys.push(STORAGE_KEYS.PROVIDER.SELECTED_MODEL_REF)
    }
  }

  return {
    migrated: migratedKeys.length > 0,
    migratedKeys
  }
}
