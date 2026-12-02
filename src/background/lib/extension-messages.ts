import { browser } from "@/lib/browser-api"

/**
 * Text the extension speaks outside any page: OS notifications and the address
 * bar. These contexts have no i18next instance, so they read the packaged
 * `chrome.i18n` catalog generated from each locale's `extension` block.
 * `fallback` is the English text for contexts without that API (unit tests);
 * the shipped text is always the catalog entry.
 */
export const extensionMessage = (
  name: string,
  fallback: string,
  ...substitutions: Array<string | number>
): string => {
  try {
    return (
      browser.i18n?.getMessage?.(name, substitutions.map(String)) || fallback
    )
  } catch {
    return fallback
  }
}
