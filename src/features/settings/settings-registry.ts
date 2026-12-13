import {
  normalizeSettingsSearchText,
  scoreSettingsSearchToken
} from "@/features/settings/settings-search-scoring"
import { SETTINGS_REGISTRY } from "./registry/order"
import {
  SETTINGS_TABS,
  type SettingsEntry,
  type SettingsTab
} from "./registry/types"

export { SETTINGS_REGISTRY, SETTINGS_TABS }
export type {
  SettingsEntry,
  SettingsEntryDefinition,
  SettingsTab
} from "./registry/types"

const LEGACY_TAB_MAP = {
  chat: "general",
  "model-behavior": "models",
  providers: "models",
  "knowledge-web": "knowledge",
  "web-search": "web",
  connectors: "tools",
  "saved-knowledge": "knowledge",
  "page-tabs": "browser",
  "prompt-library": "general",
  shortcuts: "general",
  speech: "general",
  "data-backup": "privacy"
} as const

type LegacySettingsTab = keyof typeof LEGACY_TAB_MAP

const TAB_SET = new Set<string>(SETTINGS_TABS)

/** Type guard: is `tab` a real options-page tab key. */
export const isSettingsTab = (tab: string): tab is SettingsTab =>
  TAB_SET.has(tab)

/** Resolve current and pre-0.12.1 deep links to the current tabs. */
export const resolveSettingsTab = (
  tab: string | null | undefined
): SettingsTab | undefined => {
  if (!tab) return undefined
  if (isSettingsTab(tab)) return tab
  return Object.hasOwn(LEGACY_TAB_MAP, tab)
    ? LEGACY_TAB_MAP[tab as LegacySettingsTab]
    : undefined
}

/** All entries rendered on a given tab. */
export const getSettingsForTab = (tab: SettingsTab): SettingsEntry[] =>
  SETTINGS_REGISTRY.filter((entry) => entry.tab === tab)

/** All entries belonging to a logical section. */
export const getSectionEntries = (sectionId: string): SettingsEntry[] =>
  SETTINGS_REGISTRY.filter((entry) => entry.sectionId === sectionId)

/** Registry tab key → the i18n key of that tab's current nav label. */
export const SETTINGS_TAB_LABEL_KEYS: Record<SettingsTab, string> = {
  general: "settings.nav.pages.general",
  appearance: "settings.nav.pages.appearance",
  models: "settings.nav.pages.models",
  knowledge: "settings.nav.pages.knowledge",
  web: "settings.nav.pages.web",
  tools: "settings.nav.pages.tools",
  browser: "settings.nav.pages.browser",
  privacy: "settings.nav.pages.privacy",
  all: "settings.nav.pages.all",
  help: "settings.nav.pages.help"
}

/** The logical section a deep-linked control lives in, if the id is known. */
export const getSettingsEntrySectionId = (
  focusId: string | null | undefined
): string | undefined =>
  focusId ? getSettingsEntry(focusId)?.sectionId : undefined

/** Look up a single entry by its focus id. */
export const getSettingsEntry = (id: string): SettingsEntry | undefined =>
  SETTINGS_REGISTRY.find((entry) => entry.id === id) ??
  SETTINGS_REGISTRY.find((entry) => entry.focusId === id)

/**
 * Optional translator: resolves an i18n key to display text. When supplied,
 * `searchSettings` also matches against the resolved label/description so a
 * user's query hits the words they actually see, not just keywords. Without it
 * search still works off id + keywords + the raw key strings.
 */
export type Translate = (key: string) => string

export interface RankedSettingsEntry {
  entry: SettingsEntry
  score: number
}

const getSearchParts = (entry: SettingsEntry, translate?: Translate) => {
  const parts = [
    entry.id.replace(/-/g, " "),
    entry.id,
    entry.labelKey,
    entry.descriptionKey ?? "",
    ...(entry.searchKeys ?? []),
    ...(entry.aliases ?? []),
    ...(entry.keywords ?? [])
  ]
  if (translate) {
    parts.push(translate(entry.labelKey))
    if (entry.descriptionKey) parts.push(translate(entry.descriptionKey))
  }
  return parts
}

/**
 * Search the registry. Ranks exact phrases, exact words, substrings, and small
 * typos against the entry's id, keywords, label/description i18n keys, and —
 * when `translate` is given — the resolved label/description text.
 *
 * Returns ranked matches. An empty/whitespace query returns [].
 */
export const searchSettings = (
  query: string,
  translate?: Translate,
  browserBuiltInVisible = false
): SettingsEntry[] => {
  return rankSettings(query, translate, browserBuiltInVisible).map(
    (result) => result.entry
  )
}

export const rankSettings = (
  query: string,
  translate?: Translate,
  browserBuiltInVisible = false
): RankedSettingsEntry[] => {
  const normalizedQuery = normalizeSettingsSearchText(query)
  const tokens = normalizedQuery.split(/\s+/).filter(Boolean)
  if (tokens.length === 0) return []

  return SETTINGS_REGISTRY.map((entry, index) => {
    const haystack = normalizeSettingsSearchText(
      getSearchParts(entry, translate).join(" ")
    )
    const words = haystack.split(/\s+/).filter(Boolean)
    const phraseScore = haystack.includes(normalizedQuery) ? 100 : 0
    const tokenScore = tokens.reduce(
      (total, token) =>
        total + scoreSettingsSearchToken(token, haystack, words),
      0
    )
    return {
      entry,
      score: phraseScore + tokenScore,
      index
    }
  })
    .filter(
      (result) =>
        result.score > 0 &&
        (result.entry.id !== "browser-built-in" || browserBuiltInVisible)
    )
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map(({ entry, score }) => ({ entry, score }))
}
