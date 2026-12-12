import { useTranslation } from "react-i18next"
import type { NavItem } from "./settings-sidebar"

interface SettingsMobileNavProps {
  items: NavItem[]
  activeTab: NavItem["key"]
  onTabChange: (key: NavItem["key"]) => void
}

/** A native picker always shows the current page, even after a resize. */
export const SettingsMobileNav = ({
  items,
  activeTab,
  onTabChange
}: SettingsMobileNavProps) => {
  const { t } = useTranslation()
  return (
    <div className="px-4 pt-4 sm:px-6 md:hidden">
      <select
        aria-label={t("settings.nav_label")}
        value={activeTab}
        onChange={(event) => {
          const item = items[event.currentTarget.selectedIndex]
          if (item) onTabChange(item.key)
        }}
        className="h-10 w-full rounded-control border border-stroke-control bg-background px-2 text-base font-semibold focus-visible:ring-2 focus-visible:ring-focus">
        {items.map((item) => (
          <option
            key={item.key}
            value={item.key}
            aria-label={[item.label, item.badge, item.attention]
              .filter(Boolean)
              .join(" · ")}>
            {item.attention ? "• " : ""}
            {item.label}
          </option>
        ))}
      </select>
    </div>
  )
}
