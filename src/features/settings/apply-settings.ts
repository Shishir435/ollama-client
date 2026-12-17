/**
 * Apply a batch of settings writes across `@plasmohq/storage`.
 *
 * Both presets (item 11) and per-card reset (item 12) reduce to "write these
 * values to these storage keys." A write is either a scalar key
 * (`chat-grounded-only-mode`) or one field inside a config object stored under
 * a single key (`embeddings-config.chunkSize`). This util groups writes by key
 * so a config object is read once, patched with all its field updates, and
 * written back once — never clobbering sibling fields.
 *
 * Writes go through `setPlasmoStoredValue`, which routes each key to the right
 * storage area (sync vs device-local) per the storage-key registry. Components
 * read these keys through `useStorage`, which watches storage, so the UI
 * refreshes on its own — no manual store refresh needed.
 */

import {
  getPlasmoStoredValue,
  setPlasmoStoredValue
} from "@/lib/plasmo-global-storage"
import {
  readSetting,
  settingWriteLockName,
  writeSettingHoldingLock
} from "@/lib/storage/setting-access"
import { getSettingDescriptor } from "@/lib/storage/setting-registry"
import { withStorageWriteLock } from "@/lib/storage/storage-write-lock"

export interface SettingWrite {
  /** The storage key to write. */
  storageKey: string
  /** Property name inside a config-object key; omit for a scalar key. */
  field?: string
  /** The value to write. */
  value: unknown
  /**
   * Write only if the stored value (absent reads as `fallback`) still equals
   * this. Checked and written under the key's settings lock, so a write from
   * another page cannot land between the two.
   */
  expected?: { value: unknown; fallback?: unknown }
}

const readField = (stored: unknown, field?: string): unknown =>
  field
    ? stored && typeof stored === "object"
      ? (stored as Record<string, unknown>)[field]
      : undefined
    : stored

/**
 * Resolves false when an `expected` guard failed: that key was left as it
 * was. Every other key in the batch is still written.
 */
export const applyStorageWrites = async (
  writes: SettingWrite[]
): Promise<boolean> => {
  const byKey = new Map<string, SettingWrite[]>()
  for (const write of writes) {
    const group = byKey.get(write.storageKey)
    if (group) group.push(write)
    else byKey.set(write.storageKey, [write])
  }

  for (const [key, group] of byKey) {
    const hasFieldWrites = group.some((w) => w.field)
    const hasScalarWrites = group.some((w) => !w.field)
    if (hasFieldWrites && hasScalarWrites) {
      throw new Error(
        `Cannot mix scalar and field settings writes for storage key "${key}"`
      )
    }
  }

  const results = await Promise.all(
    Array.from(byKey.entries()).map(([key, group]) =>
      withStorageWriteLock(settingWriteLockName(key), async () => {
        const descriptor = getSettingDescriptor(key)
        const guarded = group.filter((w) => w.expected)
        const current = descriptor
          ? await readSetting(descriptor, true)
          : await getPlasmoStoredValue<unknown>(key, true)
        for (const write of guarded) {
          const stored = readField(current, write.field)
          if (
            JSON.stringify(stored ?? write.expected?.fallback) !==
            JSON.stringify(write.expected?.value)
          ) {
            return false
          }
        }
        const fieldWrites = group.filter((w) => w.field)
        let next: unknown
        if (fieldWrites.length === 0) {
          /** Scalar key: a single fieldless write replaces the whole value. */
          next = group[group.length - 1].value
        } else {
          /** Config-object key: merge every field update into the current object. */
          const base = current ?? {}
          if (typeof base !== "object" || Array.isArray(base)) {
            throw new Error(
              `Cannot apply field settings to non-object key "${key}"`
            )
          }
          const merged: Record<string, unknown> = { ...base }
          for (const write of fieldWrites) {
            if (write.field) merged[write.field] = write.value
          }
          next = merged
        }
        if (descriptor) await writeSettingHoldingLock(descriptor, next)
        else await setPlasmoStoredValue(key, next)
        return true
      })
    )
  )
  return results.every(Boolean)
}
