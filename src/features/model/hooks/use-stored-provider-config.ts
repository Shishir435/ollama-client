import { useSetting } from "@/hooks/use-setting"
import { type ProviderConfig, ProviderStorageKey } from "@/lib/providers/types"
import type { RequiredSettingDescriptor } from "@/lib/storage/setting-descriptor"

const PROVIDER_CONFIG: RequiredSettingDescriptor<ProviderConfig[]> = {
  key: ProviderStorageKey.CONFIG,
  scope: "sync-safe",
  defaultValue: []
}

/**
 * The saved provider list, one storage read shared by every component. Both
 * storage events are watched, since a long list moves to this device's
 * storage when it crosses the sync item limit.
 */
export const useStoredProviderConfig = (): ProviderConfig[] =>
  useSetting(PROVIDER_CONFIG)[0]
