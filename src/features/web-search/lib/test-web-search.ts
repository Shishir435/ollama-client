import {
  getWebSearchBackend,
  toWebSearchError,
  type WebSearchProviderConfig
} from "@/lib/tools/web-search"

const TEST_QUERY = "web search test"
const GENERIC_FAILURE = "settings.web_search.test.error"

export type WebSearchTestResult =
  | { ok: true; count: number }
  | { ok: false; key: string; params?: Record<string, string | number> }

/**
 * One search through the configured backend, answered as a result rather than
 * thrown: the settings card and the Status page both show the same verdict, in
 * the same words, for the same configuration.
 */
export const testWebSearch = async (
  config: WebSearchProviderConfig,
  signal: AbortSignal
): Promise<WebSearchTestResult> => {
  const backend = getWebSearchBackend(config.provider)
  if (!backend) return { ok: false, key: GENERIC_FAILURE }
  const validation = backend.validateConfig(config)
  if (!validation.ok) {
    return { ok: false, key: validation.errorKey ?? GENERIC_FAILURE }
  }
  try {
    const results = await backend.search(
      { query: TEST_QUERY, count: 1, safeSearch: config.safeSearch },
      config,
      signal
    )
    return results.length > 0
      ? { ok: true, count: results.length }
      : { ok: false, key: GENERIC_FAILURE }
  } catch (error) {
    if (signal.aborted) throw error
    const classified = toWebSearchError(error, {
      provider: config.provider,
      endpoint: config.endpoint
    })
    return {
      ok: false,
      key: classified?.messageKey ?? GENERIC_FAILURE,
      params: classified?.messageParams
    }
  }
}
