import { plasmoSyncStorage } from "@/lib/plasmo-global-storage"
import {
  portableOverflowKeys,
  readPortableValue,
  writePortableValue
} from "./portable-overflow"

/** Public provider configuration and routing use the same overflow policy as settings descriptors. */
export const portableSettings = {
  get: <T = string>(key: string) =>
    portableOverflowKeys.has(key)
      ? readPortableValue<T>(key, () => plasmoSyncStorage.get<T>(key))
      : plasmoSyncStorage.get<T>(key),
  set: async (key: string, value: unknown) => {
    const save = () => plasmoSyncStorage.set(key, value)
    if (portableOverflowKeys.has(key))
      await writePortableValue(key, value, save)
    else await save()
  }
}
