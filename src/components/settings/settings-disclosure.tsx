import { createContext, type ReactNode, useContext } from "react"
import { useTranslation } from "react-i18next"
import { Switch } from "@/components/ui/switch"
import {
  countHiddenSettings,
  getSettingsEntry,
  getSettingsEntryLevel,
  type SettingsLevel,
  type SettingsTab,
  settingsLevelIncludes,
  tabHasLevelGatedSettings
} from "@/features/settings/settings-registry"
import { cn } from "@/lib/class-names"

interface SettingsDisclosureContextValue {
  level: SettingsLevel
}

const SettingsDisclosureContext = createContext<SettingsDisclosureContextValue>(
  { level: "advanced" }
)

export const SettingsDisclosureProvider = ({
  level,
  children
}: {
  level: SettingsLevel
  children: ReactNode
}) => (
  <SettingsDisclosureContext.Provider value={{ level }}>
    {children}
  </SettingsDisclosureContext.Provider>
)

export const SettingsLevelGate = ({
  settingId,
  level,
  children
}: {
  settingId?: string
  level?: SettingsLevel
  children: ReactNode
}) => {
  const disclosure = useContext(SettingsDisclosureContext)
  const required =
    level ?? getSettingsEntryLevel(getSettingsEntry(settingId ?? ""))
  return settingsLevelIncludes(disclosure.level, required) ? children : null
}

/**
 * One switch per page: the essentials, or everything. A search hit that needs
 * an advanced control raises what is shown without moving the switch, so the
 * count reads from what is on screen.
 */
export const SettingsDisclosureControl = ({
  level,
  shownLevel = level,
  tab,
  onLevelChange,
  className
}: {
  level: SettingsLevel
  /** What is on screen, which a search hit may have raised above `level`. */
  shownLevel?: SettingsLevel
  /** The tab being viewed; the count and the control follow it. */
  tab: SettingsTab
  onLevelChange: (level: SettingsLevel) => void
  className?: string
}) => {
  const { t } = useTranslation()
  const hidden = countHiddenSettings(shownLevel, tab)

  if (!tabHasLevelGatedSettings(tab)) return null

  return (
    <div
      data-settings-focus="true"
      data-settings-focus-id="settings-disclosure-level"
      className={cn(
        "flex min-w-0 items-center justify-between gap-4 rounded-panel border border-border bg-surface-sunken px-4 py-3",
        className
      )}>
      <div className="min-w-0 space-y-0.5">
        <label htmlFor="settings-show-advanced" className="text-sm font-medium">
          {t("settings.disclosure.switch_label")}
        </label>
        <p className="text-xs text-muted-foreground">
          {hidden > 0
            ? t("settings.disclosure.switch_hidden", { count: hidden })
            : t("settings.disclosure.switch_all_shown")}
        </p>
      </div>
      <Switch
        id="settings-show-advanced"
        checked={level !== "basic"}
        onCheckedChange={(checked) =>
          onLevelChange(checked ? "advanced" : "basic")
        }
      />
    </div>
  )
}
