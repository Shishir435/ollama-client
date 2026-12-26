import { MoreHorizontal } from "lucide-react"
import type { ReactNode } from "react"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from "@/components/ui/dropdown-menu"
import { TooltipActionButton } from "./tooltip-action-button"

interface MenuEntry {
  key: string
  label: string
  icon: ReactNode
}

/** Does one thing, or opens a second menu of `choices`. */
export type MenuAction = MenuEntry &
  (
    | { onClick: () => void; ariaLabel?: string; destructive?: boolean }
    | { choices: { key: string; label: string; onClick: () => void }[] }
  )

const ICON_CLASS =
  "not-data-[variant=destructive]:[&_svg]:text-muted-foreground"

/**
 * The "..." menu of a message or a chat. Every row has its name beside the
 * icon: a name that is only a tooltip cannot be read on a touch screen, or
 * before hovering each icon in turn.
 */
export const ActionsMenu = ({
  actions,
  tooltip,
  ariaLabel = tooltip,
  triggerClassName
}: {
  actions: MenuAction[]
  tooltip: string
  ariaLabel?: string
  triggerClassName?: string
}) => {
  if (actions.length === 0) return null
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
        className="w-max max-w-[calc(100vw-1rem)] min-w-32">
        {actions.map((action) =>
          "choices" in action ? (
            <DropdownMenuSub key={action.key}>
              <DropdownMenuSubTrigger className={ICON_CLASS}>
                {action.icon}
                {action.label}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="min-w-24">
                {action.choices.map((choice) => (
                  <DropdownMenuItem key={choice.key} onClick={choice.onClick}>
                    {choice.label}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          ) : (
            <DropdownMenuItem
              key={action.key}
              variant={action.destructive ? "destructive" : "default"}
              aria-label={action.ariaLabel}
              className={ICON_CLASS}
              onClick={action.onClick}>
              {action.icon}
              {action.label}
            </DropdownMenuItem>
          )
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
