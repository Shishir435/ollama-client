import { useCallback } from "react"
import { useSetting } from "@/hooks/use-setting"
import { SETTINGS } from "@/lib/storage/settings"
import {
  getWebSearchConfig,
  normalizeWebSearchConfig,
  setWebSearchConfig,
  type WebSearchProviderConfig,
  type WebSearchProviderId
} from "@/lib/tools/web-search"

/** Select a provider with its own saved key, and keep the key of the last one. */
export const withSearchProvider = (
  config: WebSearchProviderConfig,
  provider: WebSearchProviderId
): WebSearchProviderConfig => {
  const keys = {
    ...config.apiKeysByProvider,
    [config.provider]: config.apiKey ?? ""
  }
  return {
    ...config,
    provider,
    apiKey: keys[provider] ?? "",
    apiKeysByProvider: keys
  }
}

export const useWebSearchConfig = () => {
  const [config, setConfig] = useSetting(SETTINGS.WEB_SEARCH_CONFIG)

  const updateConfig = useCallback(
    (updates: Partial<WebSearchProviderConfig>) => {
      setConfig((prev) =>
        normalizeWebSearchConfig({
          ...prev,
          ...updates
        })
      )
    },
    [setConfig]
  )

  return {
    config: normalizeWebSearchConfig(config),
    updateConfig
  }
}

export type { WebSearchProviderConfig }
export { getWebSearchConfig, setWebSearchConfig }
