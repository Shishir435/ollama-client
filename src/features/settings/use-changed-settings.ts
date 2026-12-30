import { useCallback, useEffect, useMemo, useState } from "react"
import { STORAGE_KEYS } from "@/lib/constants"
import { SECTION_DEFAULTS } from "@/lib/constants/section-defaults"
import {
  getPlasmoStorageForKey,
  getPlasmoStoredValue
} from "@/lib/plasmo-global-storage"
import { defaultAppearance, type Appearance } from "@/lib/storage/appearance"
import { watchPortableOverflow } from "@/lib/storage/portable-overflow"
import { getSettingDescriptor } from "@/lib/storage/setting-registry"
import { DEFAULT_WEB_SEARCH_CONFIG } from "@/lib/tools/web-search/config"
import { applyStorageWrites, type SettingWrite } from "./apply-settings"
import { appearanceIds } from "./registry/general"
import {
  getSettingsEntry,
  SETTINGS_REGISTRY,
  type SettingsEntry
} from "./settings-registry"

/** One stored value that can be compared with its default. */
export interface TrackedSetting {
  storageKey: string
  field?: string
  defaultValue: unknown
  /** Where the control lives, so a row can open it. */
  entry: SettingsEntry
}

export interface ChangedSetting extends TrackedSetting {
  value: unknown
}

const isScalar = (value: unknown) =>
  typeof value === "boolean" ||
  typeof value === "number" ||
  typeof value === "string"

/**
 * Fields whose control has an id that is not the field's own name in
 * kebab-case, so a changed row opens that control and not its section's first.
 */
const FIELD_ENTRY_IDS: Record<string, string> = {
  "embeddings-config.defaultSearchLimit": "search-limit-topk",
  "file-upload-config.maxFileSize": "max-file-size-mb",
  "image-max-size-mb.": "max-image-size-mb",
  "content-extraction-config.mutationObserverTimeout": "mutation-timeout",
  "content-extraction-config.networkIdleTimeout": "network-timeout",
  "content-extraction-config.maxWaitTime": "max-wait"
}

/**
 * Values outside any section default that a person changes on purpose and
 * would look for here. Web search's provider and address are left out: the
 * default provider differs by install age, so "changed" would mislead.
 */
const EXTRA_TRACKED = [
  ...(Object.keys(appearanceIds) as (keyof Appearance)[]).map((field) => ({
    storageKey: STORAGE_KEYS.THEME.APPEARANCE,
    field,
    defaultValue: defaultAppearance[field],
    entryId: appearanceIds[field]
  })),
  {
    storageKey: STORAGE_KEYS.WEB_SEARCH.CONFIG,
    field: "enabled",
    defaultValue: DEFAULT_WEB_SEARCH_CONFIG.enabled,
    entryId: "web-search-enabled"
  },
  {
    storageKey: STORAGE_KEYS.WEB_SEARCH.CONFIG,
    field: "count",
    defaultValue: DEFAULT_WEB_SEARCH_CONFIG.count,
    entryId: "web-search-result-count"
  },
  {
    storageKey: STORAGE_KEYS.WEB_SEARCH.CONFIG,
    field: "readPages",
    defaultValue: DEFAULT_WEB_SEARCH_CONFIG.readPages,
    entryId: "web-search-read-pages"
  },
  {
    storageKey: STORAGE_KEYS.WEB_SEARCH.CONFIG,
    field: "safeSearch",
    defaultValue: DEFAULT_WEB_SEARCH_CONFIG.safeSearch,
    entryId: "web-search-safe-search"
  }
] as const

const kebab = (name: string) =>
  name.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase()

const entryById = (id: string | false | undefined) =>
  id ? SETTINGS_REGISTRY.find((entry) => entry.id === id) : undefined

/**
 * The control a stored value belongs to: named for it, then the entry that
 * stores its key, then the section it sits in.
 */
const entryForValue = (
  storageKey: string,
  field: string | undefined,
  section: SettingsEntry
): SettingsEntry =>
  entryById(FIELD_ENTRY_IDS[`${storageKey}.${field ?? ""}`]) ??
  entryById(field && kebab(field)) ??
  entryById(!field && storageKey.replace(/^chat-/, "")) ??
  SETTINGS_REGISTRY.find((entry) => entry.storageKey === storageKey) ??
  section

/**
 * Every value with a known default and a control that sets it: the section
 * defaults (which already name fields inside config objects), then scalar
 * settings whose descriptor carries a default. A value without either is not
 * listed: "changed" needs something to have changed from.
 */
const buildTrackedSettings = (): TrackedSetting[] => {
  const tracked: TrackedSetting[] = []
  const seen = new Set<string>()
  for (const [sectionId, defaults] of Object.entries(SECTION_DEFAULTS)) {
    const entry =
      SETTINGS_REGISTRY.find((item) => item.sectionId === sectionId) ??
      getSettingsEntry(sectionId)
    if (!entry) continue
    for (const item of defaults) {
      const id = `${item.storageKey}.${item.field ?? ""}`
      if (seen.has(id)) continue
      seen.add(id)
      tracked.push({
        storageKey: item.storageKey,
        field: item.field,
        defaultValue: item.value,
        entry: entryForValue(item.storageKey, item.field, entry)
      })
    }
  }
  for (const extra of EXTRA_TRACKED) {
    const entry = entryById(extra.entryId)
    const id = `${extra.storageKey}.${extra.field}`
    if (!entry || seen.has(id)) continue
    seen.add(id)
    tracked.push({
      storageKey: extra.storageKey,
      field: extra.field,
      defaultValue: extra.defaultValue,
      entry
    })
  }
  for (const entry of SETTINGS_REGISTRY) {
    if (!entry.storageKey || entry.id === "settings-disclosure-level") continue
    const id = `${entry.storageKey}.`
    if (seen.has(id)) continue
    const defaultValue = getSettingDescriptor(entry.storageKey)?.defaultValue
    if (!isScalar(defaultValue)) continue
    seen.add(id)
    tracked.push({ storageKey: entry.storageKey, defaultValue, entry })
  }
  return tracked
}

let trackedCache: TrackedSetting[] | undefined
export const getTrackedSettings = (): TrackedSetting[] =>
  (trackedCache ??= buildTrackedSettings())

const readField = (stored: unknown, field?: string): unknown => {
  if (!field) return stored
  return stored && typeof stored === "object"
    ? (stored as Record<string, unknown>)[field]
    : undefined
}

/** A missing value reads as its default: nothing was changed. */
const differs = (value: unknown, defaultValue: unknown) =>
  value !== undefined && JSON.stringify(value) !== JSON.stringify(defaultValue)

export const toResetWrite = (setting: TrackedSetting): SettingWrite => ({
  storageKey: setting.storageKey,
  ...(setting.field ? { field: setting.field } : {}),
  value: setting.defaultValue
})

/**
 * The settings whose stored value differs from its default, kept current as
 * storage changes, with a reset that writes the default back through the same
 * batch writer presets use.
 */
/** Reads every tracked value once and keeps the ones that differ. */
const readChangedSettings = async (): Promise<ChangedSetting[]> => {
  const tracked = getTrackedSettings()
  const keys = [...new Set(tracked.map((item) => item.storageKey))]
  const values = new Map(
    await Promise.all(
      keys.map(
        async (key) => [key, await getPlasmoStoredValue<unknown>(key)] as const
      )
    )
  )
  return tracked.flatMap((item) => {
    const value = readField(values.get(item.storageKey), item.field)
    return differs(value, item.defaultValue) ? [{ ...item, value }] : []
  })
}

export const useChangedSettings = () => {
  const [changed, setChanged] = useState<ChangedSetting[] | null>(null)

  useEffect(() => {
    let active = true
    const load = () =>
      readChangedSettings()
        .then((list) => {
          if (active) setChanged(list)
        })
        .catch(() => {
          if (active) setChanged((current) => current ?? [])
        })
    void load()
    const keys = [...new Set(getTrackedSettings().map((s) => s.storageKey))]
    const watches = keys.flatMap((key) => {
      const storage = getPlasmoStorageForKey(key)
      const watch = { [key]: () => void load() }
      storage.watch(watch)
      /** A large value is saved under its local overflow key instead. */
      const stopOverflowWatch = watchPortableOverflow(key, () => void load())
      return [() => storage.unwatch(watch), stopOverflowWatch]
    })
    return () => {
      active = false
      for (const stop of watches) stop()
    }
  }, [])

  /** The storage watch reports the write, so the list follows on its own. */
  const reset = useCallback(async (settings: readonly TrackedSetting[]) => {
    await applyStorageWrites(settings.map(toResetWrite))
  }, [])

  return useMemo(
    () => ({ changed: changed ?? [], loading: changed === null, reset }),
    [changed, reset]
  )
}
