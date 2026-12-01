import { findMatchingSiteOverride } from "@/lib/content-extractor"
import type { ContentExtractionConfig } from "@/types"

/**
 * Whether selection actions run on `url`. A per-site override's own
 * `selectionActionsEnabled` wins over the global switch, which is how "Turn off
 * on this site" is stored: it is the site-overrides list the Content settings
 * page already shows and edits, not a second list.
 */
export const selectionActionsEnabledForUrl = (
  config: Pick<
    ContentExtractionConfig,
    "selectionActionsEnabled" | "siteOverrides"
  >,
  url: string
): boolean => {
  const override = findMatchingSiteOverride(url, config.siteOverrides ?? {})
  return (
    (override?.selectionActionsEnabled ?? config.selectionActionsEnabled) !==
    false
  )
}
