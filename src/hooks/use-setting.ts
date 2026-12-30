import {
  type Dispatch,
  type SetStateAction,
  useCallback,
  useSyncExternalStore
} from "react"
import { useTranslation } from "react-i18next"
import { toast } from "@/hooks/use-toast"
import { logger } from "@/lib/logger"
import { getPlasmoStorageForKey } from "@/lib/plasmo-global-storage"
import { watchPortableOverflow } from "@/lib/storage/portable-overflow"
import { readSetting, writeSetting } from "@/lib/storage/setting-access"
import type { RequiredSettingDescriptor } from "@/lib/storage/setting-descriptor"

interface Snapshot<T> {
  value: T
  isLoading: boolean
}

interface SettingState<T> {
  subscribe: (listener: () => void) => () => void
  getSnapshot: () => Snapshot<T>
  write: (next: SetStateAction<T>, onFailed: () => void) => void
}

/**
 * One setting as every component on this page sees it: one storage read, one
 * change listener and one value, however many components ask. Each hook used
 * to keep its own, and opening the side panel read the same dozen keys from
 * storage hundreds of times.
 *
 * The state lives while something shows it. With nobody listening for changes
 * the value could go stale, so the last component to leave clears it and the
 * next one reads storage again.
 */
const createSettingState = <T>(
  descriptor: RequiredSettingDescriptor<T>
): SettingState<T> => {
  const initial: Snapshot<T> = {
    value: descriptor.defaultValue,
    isLoading: true
  }
  let snapshot = initial
  const listeners = new Set<() => void>()
  let stopWatching: (() => void) | undefined
  /**
   * Writes sent that storage has not yet settled, and a counter of writes and
   * restarts. A storage read is applied only when no write is in flight and
   * none started since the read began: a read racing a write can resolve to an
   * earlier value than the one already shown, which jumped a dragged slider
   * back a stop at a time.
   *
   * Dropping such a read could also drop another page's change, so storage is
   * read again whenever the last pending write settles. That same read is the
   * rollback for a failed write, and it cannot undo a newer value: a write
   * started after it either holds the counter above zero or bumps the
   * generation.
   */
  let pendingWrites = 0
  let generation = 0

  const publish = (next: Snapshot<T>) => {
    if (
      Object.is(next.value, snapshot.value) &&
      next.isLoading === snapshot.isLoading
    )
      return
    snapshot = next
    for (const listener of listeners) listener()
  }

  const refresh = () => {
    const startedAt = generation
    const isCurrent = () =>
      stopWatching !== undefined &&
      pendingWrites === 0 &&
      generation === startedAt
    readSetting(descriptor).then(
      (next) => {
        if (isCurrent())
          publish({ value: next ?? descriptor.defaultValue, isLoading: false })
      },
      (error) => {
        logger.error("Setting read failed", "useSetting", {
          key: descriptor.key,
          error
        })
        if (isCurrent()) publish({ ...snapshot, isLoading: false })
      }
    )
  }

  const start = () => {
    const storage = getPlasmoStorageForKey(descriptor.key)
    const watch = { [descriptor.key]: refresh }
    storage.watch(watch)
    const stopOverflowWatch = watchPortableOverflow(descriptor.key, refresh)
    stopWatching = () => {
      storage.unwatch(watch)
      stopOverflowWatch()
    }
    refresh()
  }

  const stop = () => {
    stopWatching?.()
    stopWatching = undefined
    generation += 1
    if (pendingWrites === 0) snapshot = initial
  }

  return {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener)
      if (listeners.size === 1) start()
      return () => {
        listeners.delete(listener)
        if (listeners.size === 0) stop()
      }
    },
    write: (next, onFailed) => {
      const value =
        typeof next === "function"
          ? (next as (value: T) => T)(snapshot.value)
          : next
      pendingWrites += 1
      generation += 1
      publish({ value, isLoading: false })
      void writeSetting(descriptor, value)
        .catch((error) => {
          onFailed()
          logger.error("Setting write failed", "useSetting", {
            key: descriptor.key,
            error
          })
        })
        .finally(() => {
          pendingWrites -= 1
          if (pendingWrites > 0) return
          if (stopWatching) refresh()
          else snapshot = initial
        })
    }
  }
}

/** Keyed by descriptor, since two of them may read one key differently. */
const states = new WeakMap<object, SettingState<unknown>>()

const settingState = <T>(
  descriptor: RequiredSettingDescriptor<T>
): SettingState<T> => {
  const existing = states.get(descriptor)
  if (existing) return existing as SettingState<T>
  const created = createSettingState(descriptor)
  states.set(descriptor, created as SettingState<unknown>)
  return created
}

export const useSetting = <T>(
  descriptor: RequiredSettingDescriptor<T>
): [T, Dispatch<SetStateAction<T>>, { isLoading: boolean }] => {
  const { t } = useTranslation()
  const state = settingState(descriptor)
  const { value, isLoading } = useSyncExternalStore(
    state.subscribe,
    state.getSnapshot
  )

  const setAndPersist = useCallback<Dispatch<SetStateAction<T>>>(
    (next) =>
      state.write(next, () =>
        toast({ title: t("settings.write_failed"), variant: "destructive" })
      ),
    [state, t]
  )

  return [value, setAndPersist, { isLoading }]
}
