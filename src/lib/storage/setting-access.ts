import {
  getPlasmoStoredValue,
  removePlasmoStoredValue,
  setPlasmoStoredValue
} from "@/lib/plasmo-global-storage"
import type {
  RequiredSettingDescriptor,
  SettingDescriptor
} from "./setting-descriptor"
import {
  settingWriteLockName,
  withStorageWriteLock
} from "./storage-write-lock"

export { settingWriteLockName }

const parseStored = <T>(
  descriptor: SettingDescriptor<T>,
  value: unknown
): T | undefined => {
  if (value === undefined || value === null) return undefined
  if (!descriptor.parser) return value as T
  const parsed = descriptor.parser.safeParse(value)
  return parsed.success ? parsed.data : undefined
}

/**
 * Read and validate only a persisted value. Migration callers use this when
 * absence must remain distinguishable from a descriptor default.
 */
export const readStoredSetting = async <T>(
  descriptor: SettingDescriptor<T>,
  holdingWriteLock = false
): Promise<T | undefined> =>
  parseStored(
    descriptor,
    holdingWriteLock
      ? await getPlasmoStoredValue<unknown>(descriptor.key, true)
      : await getPlasmoStoredValue<unknown>(descriptor.key)
  )

export function readSetting<T>(
  descriptor: RequiredSettingDescriptor<T>,
  holdingWriteLock?: boolean
): Promise<T>
export function readSetting<T>(
  descriptor: SettingDescriptor<T>,
  holdingWriteLock?: boolean
): Promise<T | undefined>
export async function readSetting<T>(
  descriptor: SettingDescriptor<T>,
  holdingWriteLock = false
): Promise<T | undefined> {
  return (
    (await readStoredSetting(descriptor, holdingWriteLock)) ??
    descriptor.defaultValue
  )
}

/** Bulk jobs take setting locks in a consistent order before the portable-storage lock. */
export const withSettingWriteLocks = <T>(
  keys: readonly string[],
  operation: () => Promise<T>
): Promise<T> =>
  [...new Set(keys)]
    .sort()
    .reduceRight(
      (next, key) => () =>
        withStorageWriteLock(settingWriteLockName(key), next),
      operation
    )()

/** Writes without taking the lock; only for a caller already holding it. */
export const writeSettingHoldingLock = async <T>(
  descriptor: SettingDescriptor<T>,
  value: T
): Promise<void> => {
  if (descriptor.parser) {
    const parsed = descriptor.parser.safeParse(value)
    if (!parsed.success) {
      throw new Error(`Invalid value for setting ${descriptor.key}`)
    }
    await setPlasmoStoredValue(descriptor.key, parsed.data)
    return
  }
  await setPlasmoStoredValue(descriptor.key, value)
}

export const writeSetting = <T>(
  descriptor: SettingDescriptor<T>,
  value: T
): Promise<void> =>
  withStorageWriteLock(settingWriteLockName(descriptor.key), () =>
    writeSettingHoldingLock(descriptor, value)
  )

export const removeSetting = async <T>(
  descriptor: SettingDescriptor<T>
): Promise<void> => removePlasmoStoredValue(descriptor.key)
