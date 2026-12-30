import { z } from "zod"
import { STORAGE_KEYS } from "@/lib/constants"
import {
  getPlasmoStoredValue,
  setPlasmoStoredValue
} from "@/lib/plasmo-global-storage"
import { settingWriteLockName } from "@/lib/storage/setting-access"
import { withStorageWriteLock } from "@/lib/storage/storage-write-lock"
import { WEB_SEARCH_PROVIDER_IDS, type WebSearchProviderConfig } from "./types"

const LEGACY_WEB_SEARCH_PROVIDER = "searxng"
const DEFAULT_MIGRATION_COMPLETE = "keyless-default"

export const DEFAULT_SEARXNG_ENDPOINT = "http://localhost:8080"
export const BRAVE_SEARCH_ENDPOINT =
  "https://api.search.brave.com/res/v1/web/search"
export const TAVILY_SEARCH_ENDPOINT = "https://api.tavily.com/search"
export const OLLAMA_SEARCH_ENDPOINT = "https://ollama.com/api/web_search"
export const KEENABLE_SEARCH_ENDPOINT = "https://api.keenable.ai/v1/search"

export const DEFAULT_WEB_SEARCH_CONFIG: WebSearchProviderConfig = {
  provider: "tavily",
  /** A passing test in settings turns search on. */
  enabled: false,
  readPages: true,
  executionSource: "client",
  nativeMode: "cached",
  count: 5,
  searxngPages: 1,
  safeSearch: "moderate"
}

const clamp = (value: unknown, min: number, max: number, fallback: number) => {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback
  return Math.min(Math.max(Math.floor(value), min), max)
}

export const normalizeWebSearchConfig = (
  config?: Partial<WebSearchProviderConfig> | null
): WebSearchProviderConfig => {
  const normalized = {
    ...DEFAULT_WEB_SEARCH_CONFIG,
    ...config,
    provider:
      config?.provider ??
      (config ? LEGACY_WEB_SEARCH_PROVIDER : DEFAULT_WEB_SEARCH_CONFIG.provider)
  }
  if (
    normalized.provider === LEGACY_WEB_SEARCH_PROVIDER &&
    !normalized.endpoint?.trim()
  ) {
    normalized.endpoint = DEFAULT_SEARXNG_ENDPOINT
  }
  normalized.count = clamp(normalized.count, 1, 10, 5)
  normalized.searxngPages = clamp(normalized.searxngPages, 1, 3, 1)
  return normalized
}

const StoredWebSearchProviderConfigSchema = z.object({
  provider: z.enum(WEB_SEARCH_PROVIDER_IDS).optional().catch(undefined),
  endpoint: z.string().optional().catch(undefined),
  apiKey: z.string().optional().catch(undefined),
  apiKeysByProvider: z
    .partialRecord(z.enum(WEB_SEARCH_PROVIDER_IDS), z.string())
    .optional()
    .catch(undefined),
  count: z.number().finite().optional().catch(undefined),
  searxngPages: z.number().finite().optional().catch(undefined),
  safeSearch: z.enum(["off", "moderate", "strict"]).optional().catch(undefined),
  enabled: z.boolean().optional().catch(undefined),
  readPages: z.boolean().optional().catch(undefined),
  executionSource: z
    .enum(["auto", "client", "native"])
    .optional()
    .catch(undefined),
  nativeMode: z.enum(["cached", "indexed", "live"]).optional().catch(undefined)
})

/**
 * Runtime parser for the persisted UI setting. Older partial objects remain
 * readable; malformed fields are discarded before defaults and bounds apply.
 */
export const WebSearchProviderConfigSchema =
  StoredWebSearchProviderConfigSchema.transform((stored) => {
    const validFields = Object.fromEntries(
      Object.entries(stored).filter(([, value]) => value !== undefined)
    ) as Partial<WebSearchProviderConfig>
    return normalizeWebSearchConfig(validFields)
  })

const readWebSearchConfig = async (
  holdingWriteLock: boolean
): Promise<WebSearchProviderConfig> => {
  const key = STORAGE_KEYS.WEB_SEARCH.CONFIG
  const stored = holdingWriteLock
    ? await getPlasmoStoredValue<unknown>(key, true)
    : await getPlasmoStoredValue<unknown>(key)
  const parsed = WebSearchProviderConfigSchema.safeParse(stored)
  return parsed.success ? parsed.data : DEFAULT_WEB_SEARCH_CONFIG
}

export const getWebSearchConfig = () => readWebSearchConfig(false)

const withWebSearchConfigLock = <T>(write: () => Promise<T>) =>
  withStorageWriteLock(
    settingWriteLockName(STORAGE_KEYS.WEB_SEARCH.CONFIG),
    write
  )

export const setWebSearchConfig = (
  next:
    | WebSearchProviderConfig
    | ((stored: WebSearchProviderConfig) => WebSearchProviderConfig | undefined)
): Promise<void> =>
  withWebSearchConfigLock(async () => {
    const config =
      typeof next === "function" ? next(await readWebSearchConfig(true)) : next
    if (config)
      await setPlasmoStoredValue(STORAGE_KEYS.WEB_SEARCH.CONFIG, config)
  })

/**
 * Pin the default for profiles upgrading from SearXNG. An earlier boolean
 * receipt means the off-by-default migration already ran, so a profile that
 * still has no config was off. A profile from before that migration was on.
 * Returns whether a legacy config was written.
 */
export const settleLegacyWebSearchDefault = async (
  reason: "install" | "update"
): Promise<boolean> =>
  withWebSearchConfigLock(async () => {
    const handled = await getPlasmoStoredValue<
      boolean | typeof DEFAULT_MIGRATION_COMPLETE
    >(STORAGE_KEYS.WEB_SEARCH.LEGACY_DEFAULT_HANDLED)
    if (handled === DEFAULT_MIGRATION_COMPLETE) return false
    let wrote = false
    if (reason === "update") {
      const stored = await getPlasmoStoredValue<unknown>(
        STORAGE_KEYS.WEB_SEARCH.CONFIG,
        true
      )
      const storedEnabled =
        stored && typeof stored === "object"
          ? (stored as { enabled?: unknown }).enabled
          : undefined
      const needsEnabledFlag =
        handled !== true &&
        typeof stored === "object" &&
        typeof storedEnabled !== "boolean"
      if (stored == null || needsEnabledFlag) {
        const decoded = WebSearchProviderConfigSchema.safeParse(stored ?? {})
        const legacyConfig = decoded.success
          ? decoded.data
          : normalizeWebSearchConfig({ provider: LEGACY_WEB_SEARCH_PROVIDER })
        await setPlasmoStoredValue(STORAGE_KEYS.WEB_SEARCH.CONFIG, {
          ...legacyConfig,
          enabled: handled !== true
        })
        wrote = true
      }
    }
    await setPlasmoStoredValue(
      STORAGE_KEYS.WEB_SEARCH.LEGACY_DEFAULT_HANDLED,
      DEFAULT_MIGRATION_COMPLETE
    )
    return wrote
  })
