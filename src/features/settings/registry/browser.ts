import { STORAGE_KEYS } from "@/lib/constants"
import type { SettingsEntryDefinition } from "./types"

export const GROUNDING = [
  {
    id: "grounded-only-mode",
    sectionId: "grounding",
    labelKey: "settings.grounding_mode.label",
    descriptionKey: "settings.grounding_mode.description",
    keywords: ["grounding", "grounded", "page only", "answer from page"]
  },
  {
    id: "auto-screenshot-on-vision",
    sectionId: "grounding",
    labelKey: "chat.input.auto_screenshot",
    advanced: true,
    aliases: [
      "auto screenshot",
      "automatic screenshot",
      "vision screenshot",
      "capture screenshot"
    ]
  }
] satisfies SettingsEntryDefinition[]

export const BROWSER_SETTINGS = [
  {
    id: "content-extraction-enabled",
    sectionId: "content-extraction",
    labelKey: "settings.content_extraction.enable.label",
    descriptionKey: "settings.content_extraction.enable.description",
    advanced: true,
    keywords: ["content extraction", "scrape", "page"],
    aliases: ["page reading", "read page", "website text", "current page"]
  },
  {
    id: "content-scraper",
    sectionId: "content-extraction",
    labelKey: "settings.content_extraction.scraper.label",
    advanced: true,
    keywords: ["scraper", "extraction", "engine"],
    aliases: ["Defuddle", "Readability", "code-friendly", "article-focused"]
  },
  {
    id: "scroll-strategy",
    sectionId: "content-extraction",
    labelKey: "settings.content_extraction.scroll_strategy.label",
    advanced: true,
    keywords: ["scroll", "strategy"]
  },
  {
    id: "scroll-depth",
    sectionId: "content-extraction",
    labelKey: "settings.content_extraction.scroll_depth.label",
    descriptionKey: "settings.content_extraction.scroll_depth.description",
    advanced: true,
    keywords: ["scroll", "depth"]
  },
  {
    id: "site-overrides",
    sectionId: "site-overrides",
    labelKey: "settings.permissions.siteProfiles.title",
    descriptionKey: "settings.permissions.siteProfiles.description",
    searchKeys: [
      "model.site_overrides.scroll_strategy_label",
      "model.site_overrides.scroll_depth_label",
      "settings.permissions.siteProfiles.fields.tabContext",
      "settings.permissions.siteProfiles.fields.groundedOnly"
    ],
    aliases: [
      "site overrides",
      "per-site",
      "auto context",
      "never read",
      "grounded only",
      "domain rules"
    ]
  },
  {
    id: "excluded-urls",
    sectionId: "site-overrides",
    labelKey: "model.exclude_urls.title",
    descriptionKey: "model.exclude_urls.description",
    aliases: [
      "excluded sites",
      "block page reading",
      "website privacy",
      "url patterns"
    ]
  },
  {
    id: "selection-actions-enabled",
    sectionId: "selection-actions",
    labelKey: "settings.content_extraction.selection_actions.label",
    descriptionKey: "settings.content_extraction.selection_actions.description",
    keywords: ["selection", "actions", "highlight", "toolbar"]
  },
  {
    id: "selection-actions-min-chars",
    sectionId: "selection-actions",
    labelKey: "settings.content_extraction.selection_actions_min_chars.label",
    descriptionKey:
      "settings.content_extraction.selection_actions_min_chars.description",
    advanced: true,
    keywords: ["selection", "minimum", "characters"]
  },
  {
    id: "selection-actions-list",
    sectionId: "selection-actions",
    labelKey: "settings.content_extraction.selection_actions_list.label",
    descriptionKey:
      "settings.content_extraction.selection_actions_list.description",
    advanced: true,
    keywords: ["selection", "customize", "toolbar", "actions"]
  },
  {
    id: "scroll-delay",
    sectionId: "content-extraction-timeouts",
    labelKey: "settings.content_extraction.timeout.scroll_delay",
    advanced: true,
    keywords: ["scroll delay", "timeout", "milliseconds"]
  },
  {
    id: "mutation-timeout",
    sectionId: "content-extraction-timeouts",
    labelKey: "settings.content_extraction.timeout.mutation_timeout",
    advanced: true,
    keywords: ["mutation", "timeout", "milliseconds"]
  },
  {
    id: "network-timeout",
    sectionId: "content-extraction-timeouts",
    labelKey: "settings.content_extraction.timeout.network_timeout",
    advanced: true,
    keywords: ["network", "idle", "timeout", "milliseconds"]
  },
  {
    id: "max-wait",
    sectionId: "content-extraction-timeouts",
    labelKey: "settings.content_extraction.timeout.max_wait",
    advanced: true,
    keywords: ["max wait", "timeout", "milliseconds"]
  }
] satisfies SettingsEntryDefinition[]

export const TAB_ACCESS = [
  {
    id: "browser-tab-access",
    sectionId: "content-extraction",
    labelKey: "settings.presets.fields.tab_access",
    storageKey: STORAGE_KEYS.BROWSER.TABS_ACCESS,
    aliases: [
      "tab access",
      "other tabs",
      "open tabs",
      "read tabs",
      "stop ai seeing tabs"
    ]
  }
] satisfies SettingsEntryDefinition[]
