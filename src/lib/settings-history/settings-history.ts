import Dexie, { type Table } from "dexie"
import { browser } from "@/lib/browser-api"
import { STORAGE_KEYS } from "@/lib/constants"
import { SECTION_DEFAULTS } from "@/lib/constants/section-defaults"
import { logger } from "@/lib/logger"
import { POLICY_SETTINGS } from "@/lib/storage/policy-settings"
import { registerPortableChangeRecorder } from "@/lib/storage/portable-overflow"
import { ContentExtractionConfigSchema } from "@/lib/storage/setting-schemas"
import { SETTINGS } from "@/lib/storage/settings"

/** Only switches and numbers are kept, so no text a user typed ever lands here. */
export type RecordedValue = boolean | number

export interface SettingChange {
  id?: number
  at: number
  storageKey: string
  field?: string
  /** Absent when the setting had never been written: it was at its default. */
  from?: RecordedValue
  to?: RecordedValue
  effectiveBaseline?: true
}

/** Enough to undo recent work without becoming a log of the user's habits. */
export const SETTINGS_HISTORY_LIMIT = 100

class SettingsHistoryDatabase extends Dexie {
  changes!: Table<SettingChange, number>

  constructor() {
    super("SettingsHistoryDatabase")
    this.version(1).stores({ changes: "++id, at" })
  }
}

let database: SettingsHistoryDatabase | undefined
/** Opened on first use, so a context that never records holds no handle. */
export const settingsHistoryDb = () =>
  (database ??= new SettingsHistoryDatabase())

const isRecordable = (value: unknown): value is RecordedValue =>
  typeof value === "boolean" ||
  (typeof value === "number" && Number.isFinite(value))

/**
 * The values history follows: every field a section default names, and every
 * switch or number setting with a default. Strings are left out on purpose —
 * endpoints, keys and prompts never belong in a change log.
 */
const buildTrackedFields = (): ReadonlyMap<string, ReadonlySet<string>> => {
  const fields = new Map<string, Set<string>>()
  const add = (key: string, field = "") => {
    const set = fields.get(key) ?? new Set<string>()
    set.add(field)
    fields.set(key, set)
  }
  for (const defaults of Object.values(SECTION_DEFAULTS)) {
    for (const item of defaults) {
      if (isRecordable(item.value)) add(item.storageKey, item.field)
    }
  }
  for (const descriptor of [
    ...Object.values(SETTINGS),
    ...Object.values(POLICY_SETTINGS)
  ]) {
    if (isRecordable(descriptor.defaultValue)) add(descriptor.key)
  }
  add(STORAGE_KEYS.THEME.APPEARANCE, "fontSize")
  /** Web search lives in one config object with no section default. */
  add(STORAGE_KEYS.WEB_SEARCH.CONFIG, "enabled")
  add(STORAGE_KEYS.WEB_SEARCH.CONFIG, "count")
  return fields
}

let trackedFields: ReadonlyMap<string, ReadonlySet<string>> | undefined
const getTrackedFields = () => (trackedFields ??= buildTrackedFields())

/** `chrome.storage` holds the JSON text the storage wrapper wrote. */
const parseStored = (raw: unknown): unknown => {
  if (typeof raw !== "string") return raw
  try {
    return JSON.parse(raw)
  } catch {
    return raw
  }
}

const read = (value: unknown, field: string): unknown =>
  field === ""
    ? value
    : value && typeof value === "object"
      ? (value as Record<string, unknown>)[field]
      : undefined

/**
 * The tracked values one storage change moved. A removed key is skipped: that
 * is a module reset or an erase, which the user asked for wholesale and which
 * has nothing to undo to.
 */
export const diffStorageChange = (
  storageKey: string,
  change: { oldValue?: unknown; newValue?: unknown },
  at: number
): SettingChange[] => {
  const fields = getTrackedFields().get(storageKey)
  if (!fields || change.newValue === undefined) return []
  const before =
    parseStored(change.oldValue) ??
    (storageKey === STORAGE_KEYS.THEME.APPEARANCE
      ? SETTINGS.APPEARANCE.defaultValue
      : undefined)
  const after = parseStored(change.newValue)
  const changes: SettingChange[] = []
  for (const field of fields) {
    const from = read(before, field)
    const to = read(after, field)
    if (from === to || !isRecordable(to)) continue
    changes.push({
      at,
      storageKey,
      ...(field ? { field } : {}),
      ...(isRecordable(from) ? { from } : {}),
      to
    })
  }
  return changes
}

/** Appends changes and drops the oldest past the limit, in one transaction. */
export const recordSettingChanges = async (
  changes: readonly SettingChange[]
): Promise<void> => {
  if (changes.length === 0) return
  const db = settingsHistoryDb()
  await db.transaction("rw", db.changes, async () => {
    await db.changes.bulkAdd([...changes])
    const excess = (await db.changes.count()) - SETTINGS_HISTORY_LIMIT
    if (excess > 0) {
      const oldest = await db.changes.orderBy("id").limit(excess).primaryKeys()
      await db.changes.bulkDelete(oldest)
    }
  })
}

const effectiveContentExtractionConfig = (value: unknown) => {
  const parsed = ContentExtractionConfigSchema.safeParse(parseStored(value))
  return parsed.success
    ? parsed.data
    : SETTINGS.CONTENT_EXTRACTION_CONFIG.defaultValue
}

const recordPortableSettingChange = async (
  oldValue: unknown,
  newValue: unknown
) =>
  recordSettingChanges(
    diffStorageChange(
      STORAGE_KEYS.BROWSER.CONTENT_EXTRACTION_CONFIG,
      {
        oldValue: effectiveContentExtractionConfig(oldValue),
        newValue: effectiveContentExtractionConfig(newValue)
      },
      Date.now()
    ).map((change) => ({ ...change, effectiveBaseline: true }))
  )

/** Capture the effective baseline before the commit, under the portable write lock. */
export const initializePortableSettingsHistory = () => {
  registerPortableChangeRecorder(async (key, readPreviousOverflow, value) => {
    if (key !== STORAGE_KEYS.BROWSER.CONTENT_EXTRACTION_CONFIG) return
    try {
      const overflow = await readPreviousOverflow()
      const before =
        overflow === undefined
          ? (await browser.storage.sync.get(key))?.[key]
          : overflow
      return async () => {
        try {
          await recordPortableSettingChange(before, value)
        } catch (error) {
          logger.warn(
            "Failed to record a portable settings change",
            "Storage",
            { error }
          )
        }
      }
    } catch {
      // The write can still succeed even when the baseline cannot be read.
      return undefined
    }
  })
}

/** Newest first. Older portable entries may have used a shadowed sync value. */
export const listSettingChanges = (limit = SETTINGS_HISTORY_LIMIT) =>
  settingsHistoryDb()
    .changes.orderBy("id")
    .reverse()
    .filter(
      (change) =>
        change.storageKey !== STORAGE_KEYS.BROWSER.CONTENT_EXTRACTION_CONFIG ||
        change.effectiveBaseline === true
    )
    .limit(limit)
    .toArray()

export const clearSettingChanges = () => settingsHistoryDb().changes.clear()
