import { ChevronDown, ChevronRight, type LucideIcon } from "lucide-react"
import type React from "react"
import { useContext } from "react"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle
} from "@/components/ui/card"
import { MiniBadge } from "@/components/ui/mini-badge"
import { cn } from "@/lib/class-names"
import {
  SettingsCardFoldContext,
  SettingsDisclosureScope
} from "./settings-disclosure"
import { SettingsRowSurface } from "./settings-row"

export interface SettingsCardProps {
  icon?: LucideIcon
  title: string
  description?: string
  badge?: React.ReactNode
  children?: React.ReactNode
  className?: string
  focusId?: string
  headerClassName?: string
  contentClassName?: string
  headerActions?: React.ReactNode
}

/**
 * A standardized settings card component with consistent icon, title, description,
 * and optional badge styling.
 *
 * This component eliminates the repeated Card+CardHeader+CardTitle pattern across
 * settings components and ensures consistent spacing and styling.
 *
 * @example
 * ```tsx
 * <SettingsCard
 *   icon={Globe}
 *   title={t("settings.language.title")}
 *   description={t("settings.language.description")}
 * >
 *   <LanguageSelector />
 * </SettingsCard>
 * ```
 */
export const SettingsCard = ({
  icon: Icon,
  title,
  description,
  badge,
  children,
  className,
  focusId,
  headerClassName,
  contentClassName,
  headerActions
}: SettingsCardProps) => {
  const fold = useContext(SettingsCardFoldContext)
  const heading = (
    <div className="flex items-center gap-2">
      {fold &&
        (fold.folded ? (
          <ChevronRight className="icon-sm text-muted-foreground" aria-hidden />
        ) : (
          <ChevronDown className="icon-sm text-muted-foreground" aria-hidden />
        ))}
      {Icon && <Icon className="icon-lg text-muted-foreground" />}
      <CardTitle className="text-lg">{title}</CardTitle>
      {badge && <MiniBadge text={badge} />}
    </div>
  )

  return (
    <Card
      data-settings-card=""
      className={cn(className, fold?.folded && "self-start")}
      data-settings-focus-id={focusId}>
      <CardHeader className={fold?.folded ? "pb-0" : headerClassName || "pb-4"}>
        <div className="flex items-center justify-between">
          {fold ? (
            <button
              type="button"
              aria-expanded={!fold.folded}
              onClick={fold.toggle}
              className="-m-1 flex min-w-0 flex-1 rounded-control p-1 text-left outline-none hover:bg-state-hover focus-visible:ring-2 focus-visible:ring-focus">
              {heading}
            </button>
          ) : (
            heading
          )}
          {headerActions && !fold?.folded && (
            <div className="flex items-center gap-3">{headerActions}</div>
          )}
        </div>
        {description && (
          <CardDescription className="max-w-prose text-sm">
            {description}
          </CardDescription>
        )}
      </CardHeader>
      {!fold?.folded && (
        <CardContent className={contentClassName || "space-y-4"}>
          {/* A card inside this one is not folded by this card's gate. */}
          <SettingsCardFoldContext.Provider value={null}>
            <SettingsDisclosureScope>
              <SettingsRowSurface>{children}</SettingsRowSurface>
            </SettingsDisclosureScope>
          </SettingsCardFoldContext.Provider>
        </CardContent>
      )}
    </Card>
  )
}
