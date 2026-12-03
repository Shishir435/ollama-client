import { liveQuery } from "dexie"
import { useCallback, useEffect, useMemo, useState } from "react"
import { getPlasmoStoredValue } from "@/lib/plasmo-global-storage"
import {
  listSettingChanges,
  type SettingChange
} from "@/lib/settings-history/settings-history"
import { applyStorageWrites } from "./apply-settings"
import { getTrackedSettings, type TrackedSetting } from "./use-changed-settings"

export interface RecentSettingChange {
  change: SettingChange
  /** The labelled setting the change belongs to. */
  setting: TrackedSetting
}

const settingId = (storageKey: string, field?: string) =>
  `${storageKey}.${field ?? ""}`

/**
 * How long ago, in the user's language: "yesterday", "3 minutes ago".
 * `Intl.RelativeTimeFormat` carries every locale the extension ships.
 */
export const formatChangedAgo = (
  at: number,
  locale: string,
  now = Date.now()
): string => {
  const seconds = Math.round((at - now) / 1000)
  const format = new Intl.RelativeTimeFormat(locale, { numeric: "auto" })
  const units: [Intl.RelativeTimeFormatUnit, number][] = [
    ["day", 86_400],
    ["hour", 3_600],
    ["minute", 60]
  ]
  for (const [unit, size] of units) {
    if (Math.abs(seconds) >= size) {
      return format.format(Math.round(seconds / size), unit)
    }
  }
  return format.format(0, "second")
}

/**
 * The latest change to each setting, newest first, read from the history the
 * background keeps. A change is listed only when its setting has a control to
 * name it by; Undo puts the earlier value back, and refuses when the setting
 * was changed again some other way since, so it never overwrites newer work.
 */
export const useRecentSettingChanges = () => {
  const [changes, setChanges] = useState<SettingChange[] | null>(null)

  useEffect(() => {
    const subscription = liveQuery(() => listSettingChanges()).subscribe({
      next: setChanges,
      error: () => setChanges([])
    })
    return () => subscription.unsubscribe()
  }, [])

  const recent = useMemo(() => {
    const tracked = new Map(
      getTrackedSettings().map((setting) => [
        settingId(setting.storageKey, setting.field),
        setting
      ])
    )
    const seen = new Set<string>()
    const list: RecentSettingChange[] = []
    for (const change of changes ?? []) {
      const id = settingId(change.storageKey, change.field)
      if (seen.has(id)) continue
      seen.add(id)
      const setting = tracked.get(id)
      if (setting) list.push({ change, setting })
    }
    return list
  }, [changes])

  const undo = useCallback(
    async ({ change, setting }: RecentSettingChange): Promise<boolean> => {
      const stored = await getPlasmoStoredValue<unknown>(change.storageKey)
      const current =
        change.field && stored && typeof stored === "object"
          ? (stored as Record<string, unknown>)[change.field]
          : change.field
            ? undefined
            : stored
      if ((current ?? setting.defaultValue) !== change.to) return false
      await applyStorageWrites([
        {
          storageKey: change.storageKey,
          ...(change.field ? { field: change.field } : {}),
          value: change.from ?? setting.defaultValue
        }
      ])
      return true
    },
    []
  )

  return { recent, loading: changes === null, undo }
}
