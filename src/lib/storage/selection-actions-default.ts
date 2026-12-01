import { STORAGE_KEYS } from "@/lib/constants"
import {
  getPlasmoStoredValue,
  setPlasmoStoredValue
} from "@/lib/plasmo-global-storage"
import { CONTENT_SETTINGS } from "./content-settings"
import { readSetting, writeSetting } from "./setting-access"

/**
 * The selection toolbar used to be on by default and a new install now starts
 * with it off. A profile that updates into this had the toolbar without ever
 * saying so, and turning off a working feature is the worse mistake, so a
 * stored config that never named a switch has that switch written down as it
 * was: on. A switch the config names, on or off, is left alone. A new install only records that
 * it was settled; without that record a later update would read its empty
 * config as an old profile's.
 *
 * Returns whether the earlier default was written.
 */
export const settleLegacySelectionActionsDefault = async (
  reason: "install" | "update"
): Promise<boolean> => {
  const handled = await getPlasmoStoredValue<boolean>(
    STORAGE_KEYS.APP_LIFECYCLE.SELECTION_ACTIONS_DEFAULT_HANDLED
  )
  if (handled) return false
  let wrote = false
  if (reason === "update") {
    const stored = await getPlasmoStoredValue<unknown>(
      STORAGE_KEYS.BROWSER.CONTENT_EXTRACTION_CONFIG
    )
    const named =
      stored && typeof stored === "object"
        ? (stored as Record<string, unknown>)
        : {}
    /** Each flag is settled on its own: a config may name one and not the other. */
    const unnamed = (
      ["selectionActionsEnabled", "showSelectionButton"] as const
    ).filter((key) => typeof named[key] !== "boolean")
    if (unnamed.length > 0) {
      const config = await readSetting(
        CONTENT_SETTINGS.CONTENT_EXTRACTION_CONFIG
      )
      await writeSetting(CONTENT_SETTINGS.CONTENT_EXTRACTION_CONFIG, {
        ...config,
        ...Object.fromEntries(unnamed.map((key) => [key, true]))
      })
      wrote = true
    }
  }
  await setPlasmoStoredValue(
    STORAGE_KEYS.APP_LIFECYCLE.SELECTION_ACTIONS_DEFAULT_HANDLED,
    true
  )
  return wrote
}
