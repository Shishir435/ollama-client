import { AGENT_PREVIEW_COMPILED } from "@/lib/feature-flags"
import { getStorageKeyMetadata } from "@/lib/storage/storage-key-registry"
import { AGENT_SETTINGS } from "./agent"
import { BROWSER_SETTINGS, GROUNDING, TAB_ACCESS } from "./browser"
import { APPEARANCE, CHAT_CONTROLS, DISCLOSURE, PRESETS } from "./general"
import { DIAGNOSTICS, GUIDES } from "./help"
import {
  CONNECTORS,
  CONTEXT_LIMITS,
  CONVERSATION_CONTEXT,
  KNOWLEDGE_SETTINGS,
  WEB_SEARCH
} from "./knowledge"
import { MODEL_CONFIGURATION, PROVIDER_SETTINGS } from "./models"
import { BACKUP, PERMISSIONS, PRIVACY_SETTINGS, RESETS } from "./privacy"
import type {
  SettingsEntry,
  SettingsEntryDefinition,
  SettingsTab
} from "./types"

const onPage = (
  tab: SettingsTab,
  entries: readonly SettingsEntryDefinition[]
): SettingsEntry[] =>
  entries.map((entry) => ({
    ...entry,
    tab,
    advanced:
      entry.advanced ||
      entry.sectionId === "voices" ||
      entry.sectionId === "shortcuts",
    scope: entry.storageKey
      ? getStorageKeyMetadata(entry.storageKey)?.scope
      : undefined
  }))

/** Order breaks ties in search. Each group names the page that actually renders it. */
export const SETTINGS_REGISTRY: SettingsEntry[] = [
  ...onPage("general", DISCLOSURE),
  ...onPage("help", DIAGNOSTICS),
  ...onPage("general", APPEARANCE),
  ...onPage("all", PRESETS),
  ...onPage("models", MODEL_CONFIGURATION),
  ...onPage("models", PROVIDER_SETTINGS),
  ...onPage("knowledge", CONVERSATION_CONTEXT),
  ...(AGENT_PREVIEW_COMPILED ? onPage("agent", AGENT_SETTINGS) : []),
  ...onPage("knowledge", CONTEXT_LIMITS),
  ...onPage("browser", GROUNDING),
  ...onPage("tools", CONNECTORS),
  ...onPage("web", WEB_SEARCH),
  ...onPage("knowledge", KNOWLEDGE_SETTINGS),
  ...onPage("privacy", BACKUP),
  ...onPage("browser", BROWSER_SETTINGS),
  ...onPage("general", CHAT_CONTROLS),
  ...onPage("privacy", RESETS),
  ...onPage("help", GUIDES),
  ...onPage("privacy", PRIVACY_SETTINGS),
  ...onPage("browser", TAB_ACCESS),
  ...onPage("privacy", PERMISSIONS)
]
