import { MoreHorizontal } from "lucide-react"
import { Fragment, type ReactNode } from "react"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from "@/components/ui/dropdown-menu"
import { TooltipActionButton } from "./tooltip-action-button"

export interface MenuAction {
  key: string
  label: string
  ariaLabel?: string
  icon: ReactNode
  destructive?: boolean
  onClick: () => void
}

export interface MenuActionGroup {
  key: string
  /** Says what the names below it do, when they do not say so themselves. */
  label?: string
  actions: MenuAction[]
}

/**
 * The "..." menu of a message or a chat. Every row has its name beside the
 * icon: a name that is only a tooltip cannot be read on a touch screen, or
 * before hovering each icon in turn.
 */
export const ActionsMenu = ({
  groups,
  tooltip,
  ariaLabel = tooltip,
  triggerClassName
}: {
  groups: MenuActionGroup[]
  tooltip: string
  ariaLabel?: string
  triggerClassName?: string
}) => {
  const shown = groups.filter(({ actions }) => actions.length > 0)
  if (shown.length === 0) return null
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <TooltipActionButton
            variant="ghost"
            size="icon"
            className={triggerClassName}
            ariaLabel={ariaLabel}
            tooltip={tooltip}
            icon={<MoreHorizontal className="icon-xs" />}
          />
        }
      />
      <DropdownMenuContent
        align="end"
        sideOffset={6}
        className="w-max max-w-[calc(100vw-1rem)] min-w-44">
        {shown.map(({ key, label, actions }, index) => (
          <Fragment key={key}>
            {index > 0 && <DropdownMenuSeparator />}
            <DropdownMenuGroup>
              {label && (
                <DropdownMenuLabel className="pt-1 pb-0.5 text-micro font-medium">
                  {label}
                </DropdownMenuLabel>
              )}
              {actions.map((action) => (
                <DropdownMenuItem
                  key={action.key}
                  variant={action.destructive ? "destructive" : "default"}
                  aria-label={action.ariaLabel}
                  className="min-h-8 gap-2.5 not-data-[variant=destructive]:[&_svg]:text-muted-foreground"
                  onClick={action.onClick}>
                  {action.icon}
                  <span>{action.label}</span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
          </Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
