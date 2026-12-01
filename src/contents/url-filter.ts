import { isNeverReadUrl } from "@/lib/per-site-profiles"
import { EXCLUDE_URL_PATTERNS_SETTING } from "@/lib/storage/content-policy-settings"
import { CONTENT_SETTINGS } from "@/lib/storage/content-settings"
import { readSetting, readStoredSetting } from "@/lib/storage/setting-access"
import { matchesExclusionPattern } from "@/lib/url-exclusion-pattern"

/**
 * Resolve the active list of excluded URL patterns.
 *
 * Precedence:
 *   1. Patterns in the unified ContentExtractionConfig (current storage)
 *   2. Patterns in the legacy `EXCLUDE_URL_PATTERNS` storage key (backward compat)
 *   3. Defaults from DEFAULT_CONTENT_EXTRACTION_CONFIG
 */
export const resolveExcludedUrlPatterns = async (): Promise<string[]> => {
  const storedConfig = await readStoredSetting(
    CONTENT_SETTINGS.CONTENT_EXTRACTION_CONFIG
  )

  if (storedConfig?.excludedUrlPatterns?.length) {
    return storedConfig.excludedUrlPatterns
  }

  const legacy = await readSetting(EXCLUDE_URL_PATTERNS_SETTING)
  if (legacy?.length) return legacy

  return CONTENT_SETTINGS.CONTENT_EXTRACTION_CONFIG.defaultValue
    .excludedUrlPatterns
}

/**
 * Test a URL against a list of patterns. A pattern may be a plain domain
 * (`bank.com`, covering subdomains), a wildcard (`*.example.com`,
 * `example.com/private/*`) or a regular expression; see
 * `matchesExclusionPattern`. Match-any semantics.
 */
export const urlMatchesAny = (url: string, patterns: string[]): boolean => {
  return patterns.some((pattern) => matchesExclusionPattern(url, pattern))
}

/** True if `url` should be excluded from content extraction. */
export const isExcludedUrl = async (url: string): Promise<boolean> => {
  const patterns = await resolveExcludedUrlPatterns()
  return urlMatchesAny(url, patterns) || (await isNeverReadUrl(url))
}
