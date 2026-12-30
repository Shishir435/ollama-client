/** Stored provider ids. Adding a backend means one entry here and in the registry. */
export const WEB_SEARCH_PROVIDER_IDS = [
  "searxng",
  "brave",
  "tavily",
  "ollama",
  "keenable",
  "bing",
  "sogou",
  "exa",
  "kagi",
  "perplexity",
  "firecrawl",
  "serper",
  "jina"
] as const

export type WebSearchProviderId = (typeof WEB_SEARCH_PROVIDER_IDS)[number]

/** Known without the backends, which the side panel does not load. */
const PUBLIC_PAGE_PROVIDERS: WebSearchProviderId[] = ["bing", "sogou"]

/** Whether results come from an engine's public page, which is often off topic. */
export const readsPublicResultsPage = (provider: WebSearchProviderId) =>
  PUBLIC_PAGE_PROVIDERS.includes(provider)

/** Whether the provider cannot answer a search until a key is added. */
export const lacksSearchKey = ({
  provider,
  apiKey
}: Pick<WebSearchProviderConfig, "provider" | "apiKey">): boolean =>
  provider !== "searxng" && !readsPublicResultsPage(provider) && !apiKey?.trim()

export type WebSearchSafeSearch = "off" | "moderate" | "strict"

export type WebSearchExecutionSource = "auto" | "client" | "native"

export type NativeWebSearchMode = "cached" | "indexed" | "live"

/** Recency window for time-sensitive queries, where the backend supports it. */
export type WebSearchTimeRange = "day" | "week" | "month" | "year"

export interface WebSearchResult {
  title: string
  url: string
  snippet: string
  publishedAt?: string
  /** Search engine / site label the backend reports. */
  source?: string
  /** Relevance score from the backend, when provided. */
  score?: number
  /** Result category (e.g. "general", "news"), when provided. */
  category?: string
}

export interface WebSearchQuery {
  query: string
  count?: number
  safeSearch?: WebSearchSafeSearch
  lang?: string
  /** Restrict to results from the last day/week/month/year. */
  timeRange?: WebSearchTimeRange
}

export interface WebSearchProviderConfig {
  provider: WebSearchProviderId
  endpoint?: string
  apiKey?: string
  /**
   * Keys of the providers that are not selected, so switching away and back
   * does not lose one. The selected provider's key stays in `apiKey`.
   */
  apiKeysByProvider?: Partial<Record<WebSearchProviderId, string>>
  count?: number
  searxngPages?: number
  safeSearch?: WebSearchSafeSearch
  enabled?: boolean
  /** Open the first results and answer from their text. On unless turned off. */
  readPages?: boolean
  /** Where the public `web_search` intent should execute. */
  executionSource?: WebSearchExecutionSource
  /** Requested provider-native search freshness; the runtime may cap it. */
  nativeMode?: NativeWebSearchMode
}

export interface WebSearchConfigValidation {
  ok: boolean
  errorKey?: string
}

export type WebSearchAccess = "keyless" | "self-hosted" | "api-key"

export interface WebSearchBackend {
  id: WebSearchProviderId
  labelKey: string
  access: WebSearchAccess
  /** Settings the user supplies for this backend. */
  fields: readonly ("endpoint" | "apiKey")[]
  /** Fixed query endpoint, or the default for a self-hosted backend. */
  baseUrl: string
  /** Overrides the generic API key help text. */
  apiKeyDescriptionKey?: string
  /** Where a key comes from. */
  apiKeyUrl?: string
  /** The key costs nothing and needs no card. */
  freeKey?: boolean
  /** A shortcoming to know before choosing this backend. */
  noteKey?: string
  /** Filters the provider's API honours; the tool and settings hide the rest. */
  supports: { safeSearch: boolean; timeRange: boolean }
  search(
    q: WebSearchQuery,
    config: WebSearchProviderConfig,
    signal?: AbortSignal
  ): Promise<WebSearchResult[]>
  validateConfig(config: WebSearchProviderConfig): WebSearchConfigValidation
}

/**
 * A search failure the settings test can explain. `message` is English for the
 * model and the logs; `messageKey` is the i18n key the UI shows instead of the
 * generic "test failed" copy.
 */
export class WebSearchError extends Error {
  readonly messageKey: string
  /** Values the localized copy interpolates, such as an HTTP status. */
  readonly messageParams?: Record<string, string | number>

  constructor(
    message: string,
    messageKey: string,
    messageParams?: Record<string, string | number>
  ) {
    super(message)
    this.name = "WebSearchError"
    this.messageKey = messageKey
    this.messageParams = messageParams
  }
}
