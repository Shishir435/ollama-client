import { LEGACY_STORAGE_KEYS, STORAGE_KEYS } from "@/lib/constants"
import { ProviderStorageKey } from "@/lib/providers/types"

export type ModuleKeyMap = {
  [module: string]: string[]
}

export const getAllResetKeys = (): ModuleKeyMap => {
  const map: ModuleKeyMap = {}

  map.PROVIDER = [
    ...Object.values(STORAGE_KEYS.PROVIDER),
    ...Object.values(LEGACY_STORAGE_KEYS.OLLAMA),
    ...Object.values(ProviderStorageKey)
  ]

  Object.entries(STORAGE_KEYS).forEach(([moduleName, keys]) => {
    if (moduleName === "PROVIDER") {
      return
    }
    map[moduleName] = typeof keys === "string" ? [keys] : Object.values(keys)
  })

  map.CHAT_SESSIONS = ["CHAT_SESSIONS"]
  map.FEEDBACK = ["FEEDBACK"]
  map.APP_SETTINGS = APP_SETTINGS_MODULES.flatMap(
    (moduleName) => map[moduleName] ?? []
  )

  return map
}

/**
 * The preference modules a user thinks of as "my app settings": chat display,
 * context and upload limits, language, the memory switch and the settings
 * level. They reset together as `APP_SETTINGS` because nobody can tell
 * `CHAT` from `IMAGES` from `EXPORT`.
 */
const APP_SETTINGS_MODULES = [
  "CHAT",
  "UI",
  "LANGUAGE",
  "FILE_UPLOAD",
  "IMAGES",
  "EXPORT",
  "MEMORY"
] as const

/**
 * What the Reset page offers, in display order. Everything else in
 * `getAllResetKeys()` stays resettable by "Erase all data" but is left off the
 * page on purpose, because a row for it would describe nothing a user chose:
 *
 * - AGENT, BACKUP, PERSISTENCE, APP_LIFECYCLE, ONBOARDING,
 *   ONBOARDING_PERMISSIONS_SEEN, DIAGNOSTICS, BACKGROUND: internal bookkeeping,
 *   restart state and one-time notices.
 * - CHAT, UI, LANGUAGE, FILE_UPLOAD, IMAGES, EXPORT, MEMORY: folded into
 *   APP_SETTINGS.
 * - EMBEDDINGS, KNOWLEDGE: tied to the vectors already stored. Resetting the
 *   embedding model or splitting settings without rebuilding the vectors
 *   leaves search quietly broken, so they only go with a full erase.
 * - CHAT_SESSIONS is not listed here: deleting chats is its own row with a
 *   backup option and a typed confirmation.
 */
export const USER_RESET_MODULES = [
  "APP_SETTINGS",
  "PROVIDER",
  "THEME",
  "BROWSER",
  "TTS",
  "WEB_SEARCH",
  "CONNECTORS",
  "TOOLS",
  "FEEDBACK"
] as const
