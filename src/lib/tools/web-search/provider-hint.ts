import { logger } from "@/lib/logger"
import { readSetting, writeSetting } from "@/lib/storage/setting-access"
import { SETTINGS } from "@/lib/storage/settings"
import type { WebSearchProviderId } from "./types"

/**
 * Leaves word for the panel, once for each provider, that another one would
 * serve better. Best effort: the answer does not depend on it.
 */
export const offerAnotherProvider = async (
  provider: WebSearchProviderId
): Promise<void> => {
  try {
    const hint = await readSetting(SETTINGS.WEB_SEARCH_PROVIDER_HINT)
    if (hint?.provider === provider) return
    await writeSetting(SETTINGS.WEB_SEARCH_PROVIDER_HINT, {
      provider,
      answered: false
    })
  } catch (error) {
    logger.warn("Could not offer another search provider", "WebSearch", {
      error
    })
  }
}
