import {
  AppWindow,
  BrainCircuit,
  Camera,
  type LucideIcon,
  Search,
  ShieldCheck
} from "lucide-react"
import { useTranslation } from "react-i18next"
import { useChatContextSwitch } from "@/features/chat/hooks/use-chat-context-switch"
import { useSelectedModelCapabilities } from "@/features/model/hooks/use-selected-model-capabilities"
import { useToolFallbackEnabled } from "@/features/model/hooks/use-tool-fallback-enabled"
import { openSettingsFocus } from "@/features/settings/open-settings-focus"
import { useWebSearchConfig } from "@/features/web-search/stores/web-search-config-store"
import { useWorkspace } from "@/features/workspaces/store"
import { useSetting } from "@/hooks/use-setting"
import { DEFAULT_EXCLUDE_URLS } from "@/lib/constants"
import {
  type PerSiteProfileSettings,
  parsePerSiteProfileSettings
} from "@/lib/per-site-profiles"
import { SETTINGS } from "@/lib/storage/settings"
import { lacksSearchKey } from "@/lib/tools/web-search/types"

const EMPTY_PROFILE_LIST: PerSiteProfileSettings["profiles"] = []

export interface ContextToggleAction {
  key: string
  /** Whether the switch is this chat's own or the device's. */
  scope: "chat" | "all"
  /** The switch's state. Absent for a row that is not a switch, which then exposes no pressed state. */
  checked?: boolean
  onClick: () => void
  icon: LucideIcon
  label: string
  /** A second line saying why the row is set up the way it is. */
  description?: string
  disabled?: boolean
}

/**
 * Every per-conversation context switch the Context sheet offers, plus the two
 * settings it reads to decide which switches exist at all.
 *
 * The toggles are device-local settings rather than component state, so they
 * live behind `useStorage` and stay in sync with the options page. `toggleActions`
 * is built here because whether a row exists depends on the selected model's
 * capabilities and on web search being configured — the sheet should not have to
 * re-derive that.
 */
export const useContextSettings = (setUpWebSearch: () => void) => {
  const { t } = useTranslation()

  const workspace = useWorkspace()
  const [useRAG, setUseRAG] = useChatContextSwitch("knowledge")
  const [tabAccess, setTabAccess, tabAccessAllowed] =
    useChatContextSwitch("tabs")
  const [groundedOnlyMode, setGroundedOnlyMode] = useSetting(
    SETTINGS.GROUNDED_ONLY_MODE
  )
  const [autoScreenshotOnVision, setAutoScreenshotOnVision] = useSetting(
    SETTINGS.AUTO_SCREENSHOT_ON_VISION
  )
  const [config] = useSetting(SETTINGS.CONTENT_EXTRACTION_CONFIG)
  const [oldPatterns] = useSetting(SETTINGS.EXCLUDE_URL_PATTERNS)
  const [perSiteProfiles] = useSetting(SETTINGS.PER_SITE_PROFILES)

  const { capabilities, isResolving, modelRef } = useSelectedModelCapabilities()
  const toolFallback = useToolFallbackEnabled(modelRef)
  const { config: webSearchConfig } = useWebSearchConfig()
  const [webSearchActive, setWebSearchActive] = useChatContextSwitch("web")

  const showAutoScreenshot = capabilities?.vision ?? false
  /**
   * The row is always there, because a row that appears only once web search
   * is set up and the model can call tools gave no way to learn either was
   * missing. Without a key it opens the setup; turned off, the setting; configured, its check controls
   * the per-device active flag, never the settings switch; and a model that
   * cannot call tools gets the row disabled with the reason.
   */
  const webSearchConfigured = Boolean(webSearchConfig.enabled)
  const webSearchLacksKey =
    lacksSearchKey(webSearchConfig) &&
    (!webSearchConfigured ||
      (webSearchConfig.executionSource ?? "client") === "client")
  const canCallTools =
    Boolean(capabilities?.toolCalling) || toolFallback || isResolving

  // Each row carries one stable label. They used to change with state — "Tabs"
  // became "Tab+" and "RAG" became "RAG+" when switched on — which made the
  // label do the checkmark's job in a notation nobody could read, and meant the
  // row you were looking for was worded differently depending on its state.
  const toggleActions: ContextToggleAction[] = [
    tabAccessAllowed
      ? {
          key: "page",
          scope: "chat",
          checked: Boolean(tabAccess),
          onClick: () => void setTabAccess(!tabAccess),
          icon: AppWindow,
          label: t("chat.context.rows.tabs")
        }
      : {
          /**
           * Off in settings for every chat. A chat cannot switch a device
           * permission back on, so the row opens the setting instead.
           */
          key: "page",
          scope: "chat",
          onClick: () => void openSettingsFocus("browser-tab-access"),
          icon: AppWindow,
          label: t("chat.context.rows.tabs"),
          description: t("chat.context.rows.tabs_blocked")
        },
    {
      key: "rag",
      scope: "chat",
      disabled:
        workspace?.localOnly || workspace?.disabledTools.includes("knowledge"),
      checked: Boolean(useRAG),
      onClick: () => void setUseRAG(!useRAG),
      icon: BrainCircuit,
      label: t("chat.context.rows.knowledge")
    },
    workspace?.localOnly || workspace?.disabledTools.includes("web")
      ? {
          key: "web",
          scope: "chat",
          disabled: true,
          checked: false,
          onClick: () => undefined,
          icon: Search,
          label: t("chat.context.rows.web"),
          description: t("workspaces.restricted")
        }
      : !webSearchConfigured || webSearchLacksKey
        ? {
            key: "web",
            scope: "chat",
            onClick: webSearchLacksKey
              ? setUpWebSearch
              : () => void openSettingsFocus("web-search-enabled"),
            icon: Search,
            label: t("chat.context.rows.web_setup")
          }
        : !canCallTools
          ? {
              key: "web",
              scope: "chat",
              checked: false,
              disabled: true,
              onClick: () => undefined,
              icon: Search,
              label: t("chat.context.rows.web"),
              description: t("chat.context.rows.web_unsupported")
            }
          : {
              key: "web",
              scope: "chat",
              checked: webSearchActive,
              onClick: () => void setWebSearchActive(!webSearchActive),
              icon: Search,
              label: t("chat.context.rows.web")
            },
    {
      key: "grounded",
      scope: "all",
      checked: Boolean(groundedOnlyMode),
      onClick: () => setGroundedOnlyMode(!groundedOnlyMode),
      icon: ShieldCheck,
      label: t("settings.grounding_mode.label")
    },
    ...(showAutoScreenshot
      ? [
          {
            key: "auto-screenshot",
            scope: "all" as const,
            checked: Boolean(autoScreenshotOnVision),
            onClick: () => setAutoScreenshotOnVision(!autoScreenshotOnVision),
            icon: Camera,
            label: t("chat.input.auto_screenshot")
          }
        ]
      : [])
  ]

  return {
    tabAccess: Boolean(tabAccess),
    toggleActions,
    excludedPatterns:
      config?.excludedUrlPatterns || oldPatterns || DEFAULT_EXCLUDE_URLS,
    perSiteProfileList:
      parsePerSiteProfileSettings(perSiteProfiles).profiles ??
      EMPTY_PROFILE_LIST
  }
}
