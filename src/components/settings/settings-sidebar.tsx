import type { LucideIcon } from "lucide-react"
import { useTranslation } from "react-i18next"
import { MiniBadge } from "@/components/ui/mini-badge"
import { Separator } from "@/components/ui/separator"
import { cn } from "@/lib/class-names"

export interface NavItem {
  key: string
  label: string
  icon: LucideIcon
  badge?: string
  /** Something on this page needs the user; read to screen readers as-is. */
  attention?: string
  /** Opens this tab and scrolls to the element with this id. */
  target?: { tab: string; anchorId: string }
}

export interface NavSection {
  title: string
  items: NavItem[]
}

interface SettingsSidebarProps {
  sections: NavSection[]
  activeTab: string
  onTabChange: (key: string) => void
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
        "hidden w-56 shrink-0 bg-surface-sidebar text-sidebar-foreground md:block",
        className
      )}>
      <nav aria-label={t("settings.nav_label")} className="h-full">
        <div className="h-full overflow-y-auto scrollbar-none">
          <div className="space-y-5 pr-2">
            {sections.map((section, idx) => (
              <div key={section.title}>
                {idx > 0 && <Separator className="mb-4" />}
                <p className="mb-1.5 px-3 text-xs font-medium text-muted-foreground">
                  {section.title}
                </p>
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
                            ? "bg-sidebar-accent text-sidebar-accent-foreground"
                            : "text-sidebar-foreground/70 hover:bg-sidebar-accent hover:text-sidebar-foreground"
                        )}>
                        <span
                          className={cn(
                            "absolute left-0.5 top-1/2 -translate-y-1/2 h-5 w-0.75 rounded-full transition-all duration-200",
                            isActive
                              ? "bg-sidebar-primary opacity-100"
                              : "bg-transparent opacity-0 group-hover:bg-sidebar-primary group-hover:opacity-40"
                          )}
                        />
                        <Icon
                          className={cn(
                            "icon-md shrink-0 transition-colors duration-150",
                            isActive
                              ? "text-sidebar-primary"
                              : "text-sidebar-foreground/60 group-hover:text-sidebar-foreground"
                          )}
                        />
                        <span className="min-w-0 text-left leading-snug wrap-break-word">
                          {item.label}
                        </span>
                        {item.attention && (
                          <span
                            title={item.attention}
                            className="ml-auto size-2 shrink-0 rounded-full bg-status-warning">
                            <span className="sr-only">{item.attention}</span>
                          </span>
                        )}
                        {item.badge && (
                          <MiniBadge
                            text={item.badge}
                            className={item.attention ? undefined : "ml-auto"}
                          />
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
