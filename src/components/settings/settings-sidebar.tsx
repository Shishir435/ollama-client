import type { LucideIcon } from "lucide-react"
import { useTranslation } from "react-i18next"
import { Separator } from "@/components/ui/separator"
import type { SettingsTab } from "@/features/settings/settings-registry"
import { cn } from "@/lib/class-names"

export interface NavItem {
  key: SettingsTab | "home"
  label: string
  icon: LucideIcon
  badge?: string
  /** Something on this page needs the user; read to screen readers as-is. */
  attention?: string
}

export interface NavSection {
  title: string
  items: NavItem[]
}

interface SettingsSidebarProps {
  sections: NavSection[]
  activeTab: NavItem["key"]
  onTabChange: (key: NavItem["key"]) => void
  className?: string
}

export const SettingsSidebar = ({
  sections,
  activeTab,
  onTabChange,
  className
}: SettingsSidebarProps) => {
  const { t } = useTranslation()
  return (
    <aside
      className={cn(
        "hidden w-56 shrink-0 bg-background text-sidebar-foreground md:block",
        className
      )}>
      <nav aria-label={t("settings.nav_label")} className="h-full">
        <div className="h-full overflow-y-auto scrollbar-none">
          <div className="space-y-5 pr-2">
            {sections.map((section, idx) => (
              <div key={section.items[0]?.key}>
                {idx > 0 && !section.title && <Separator className="mb-4" />}
                {section.title && (
                  <p className="mb-1.5 px-3 text-xs font-medium text-muted-foreground">
                    {section.title}
                  </p>
                )}
                <div className="space-y-0.5">
                  {section.items.map((item) => {
                    const Icon = item.icon
                    const isActive = activeTab === item.key
                    return (
                      <button
                        key={item.key}
                        type="button"
                        onClick={() => onTabChange(item.key)}
                        aria-current={isActive ? "page" : undefined}
                        className={cn(
                          "group relative flex w-full items-center gap-3 rounded-control px-3 py-2 text-sm font-medium transition-all duration-150 outline-hidden focus-visible:ring-2 focus-visible:ring-sidebar-ring/50",
                          isActive
                            ? "bg-[var(--selection-tint,var(--tint-info))] font-semibold text-[color:var(--selection-color,var(--status-info-text))]"
                            : "text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground"
                        )}>
                        <Icon
                          className={cn(
                            "icon-md shrink-0 transition-colors duration-150",
                            isActive
                              ? "text-inherit"
                              : "text-sidebar-foreground/60 group-hover:text-sidebar-foreground"
                          )}
                        />
                        <span className="min-w-0 text-left leading-snug wrap-break-word">
                          {item.label}
                        </span>
                        {item.badge && (
                          <span className="ml-auto shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-2xs font-medium text-muted-foreground">
                            {item.badge}
                          </span>
                        )}
                        {item.attention && (
                          <span
                            title={item.attention}
                            className={cn(
                              "size-2 shrink-0 rounded-full bg-status-warning",
                              !item.badge && "ml-auto"
                            )}>
                            <span className="sr-only">{item.attention}</span>
                          </span>
                        )}
                      </button>
                    )
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>
      </nav>
    </aside>
  )
}
