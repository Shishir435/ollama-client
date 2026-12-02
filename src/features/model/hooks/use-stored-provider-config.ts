import { useStorage } from "@plasmohq/storage/hook"
import {
  plasmoDeviceStorage,
  plasmoSyncStorage
} from "@/lib/plasmo-global-storage"
import { type ProviderConfig, ProviderStorageKey } from "@/lib/providers/types"
import { overflowKey } from "@/lib/storage/portable-overflow"

/** Both storage events matter when a provider list crosses the sync item limit. */
export const useStoredProviderConfig = () => {
  const [synced] = useStorage<ProviderConfig[]>(
    { key: ProviderStorageKey.CONFIG, instance: plasmoSyncStorage },
    []
  )
  const [local] = useStorage<ProviderConfig[]>({
    key: overflowKey(ProviderStorageKey.CONFIG),
    instance: plasmoDeviceStorage
  })
  return local ?? synced
}
