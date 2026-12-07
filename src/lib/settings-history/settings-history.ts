import Dexie, { type Table } from "dexie"
import { STORAGE_KEYS } from "@/lib/constants"
import { SECTION_DEFAULTS } from "@/lib/constants/section-defaults"
import { POLICY_SETTINGS } from "@/lib/storage/policy-settings"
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

let overflowSources: ReadonlyMap<string, string> | undefined
/**
 * The setting a stored key holds. A value too large for one sync item is
 * written under its local overflow key instead, and is still that setting.
 */
const settingKeyFor = (storageKey: string) =>
  (overflowSources ??= new Map(
    Object.entries(STORAGE_KEYS.PORTABLE_OVERFLOW).map(([key, local]) => [
      local,
      key
    ])
  )).get(storageKey) ?? storageKey

/**
 * The tracked values one storage change moved. A removed key is skipped: that
 * is a module reset or an erase, which the user asked for wholesale and which
 * has nothing to undo to.
 */
export const diffStorageChange = (
  changedKey: string,
  change: { oldValue?: unknown; newValue?: unknown },
  at: number
): SettingChange[] => {
  const storageKey = settingKeyFor(changedKey)
  // The first overflow write has no local baseline. Undo needs the previous
  // synced value, which this event does not carry.
  if (storageKey !== changedKey && change.oldValue === undefined) return []
  const fields = getTrackedFields().get(storageKey)
  if (!fields || change.newValue === undefined) return []
  const before = parseStored(change.oldValue)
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

/** Newest first. */
export const listSettingChanges = (limit = SETTINGS_HISTORY_LIMIT) =>
  settingsHistoryDb().changes.orderBy("id").reverse().limit(limit).toArray()

export const clearSettingChanges = () => settingsHistoryDb().changes.clear()
