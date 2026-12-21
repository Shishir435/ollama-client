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
  const elsewhere = items.filter(
    (item) => item.attention && item.key !== activeTab
  )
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
            {[item.attention ? `• ${item.label}` : item.label, item.badge]
              .filter(Boolean)
              .join(" · ")}
          </option>
        ))}
      </select>
      {/* The picker only shows the current page; keep other warnings in view. */}
      {elsewhere.map((item) => (
        <button
          key={item.key}
          type="button"
          onClick={() => onTabChange(item.key)}
          className="mt-2 flex w-full items-center gap-2 rounded-control px-1 text-left text-sm text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-focus">
          <span
            aria-hidden="true"
            className="size-2 shrink-0 rounded-full bg-status-warning"
          />
          <span>
            {item.label} · {item.attention}
          </span>
        </button>
      ))}
    </div>
  )
}
