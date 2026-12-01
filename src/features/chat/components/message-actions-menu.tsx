import { MoreHorizontal } from "lucide-react"
import { useTranslation } from "react-i18next"
import {
  type ActionMenuItemConfig,
  TooltipActionButton
} from "@/components/actions"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from "@/components/ui/dropdown-menu"
import { cn } from "@/lib/class-names"

/**
 * A message's overflow menu: icon plus name on every row.
 *
 * The icon-only grid the session list uses reads only when a menu holds a few
 * glyphs the user already knows. Export formats and Delete do not qualify, and
 * a name that lives only in a tooltip is invisible to touch and to anyone who
 * does not hover.
 */
export const MessageActionsMenu = ({
  actions,
  destructiveAction,
  triggerClassName
}: {
  actions: ActionMenuItemConfig[]
  destructiveAction?: {
    label: string
    icon: React.ReactNode
    onClick: () => void
  }
  triggerClassName?: string
}) => {
  const { t } = useTranslation()
  const visible = actions.filter((action) => !action.hidden)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <TooltipActionButton
            variant="ghost"
            size="icon"
            className={triggerClassName}
            ariaLabel={t("chat.actions.more")}
            tooltip={t("chat.actions.more")}
            icon={<MoreHorizontal className="icon-xs" />}
          />
        }
      />
      <DropdownMenuContent
        align="end"
        sideOffset={6}
        className="min-w-40 rounded-panel border-muted/60 p-0.5 shadow-md">
        {visible.map((action) => (
          <DropdownMenuItem
            key={action.key}
            disabled={action.disabled}
            onClick={action.onClick}
            className={cn("gap-2 rounded-control", action.className)}>
            {action.icon}
            <span>{action.label}</span>
          </DropdownMenuItem>
        ))}
        {destructiveAction && (
          <>
            {visible.length > 0 && <DropdownMenuSeparator />}
            <DropdownMenuItem
              onClick={destructiveAction.onClick}
              className="gap-2 rounded-control text-destructive hover:bg-tint-danger-hover focus:bg-tint-danger-hover focus:text-destructive">
              {destructiveAction.icon}
              <span>{destructiveAction.label}</span>
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
