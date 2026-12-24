import type React from "react"
import { cn } from "@/lib/class-names"
import { ListRowButton, ListRowDescription, ListRowTitle } from "./list-row"

/**
 * A row that is a switch: the whole row is the button, and the switch drawn at
 * its end shows the state. `checked` is absent for a row that only leads to
 * where the switch is.
 */
export const SwitchRow = ({
  icon: Icon,
  label,
  description,
  checked,
  disabled,
  onClick
}: {
  icon: React.ComponentType<{ className?: string }>
  label: string
  description?: string
  checked?: boolean
  disabled?: boolean
  onClick: () => void
}) => (
  <ListRowButton
    aria-pressed={checked}
    disabled={disabled}
    leading={<Icon className="icon-sm text-muted-foreground" />}
    description={
      description ? (
        <ListRowDescription>{description}</ListRowDescription>
      ) : undefined
    }
    trailing={
      checked === undefined ? undefined : (
        <span
          aria-hidden="true"
          className={cn(
            "flex h-4 w-7 items-center rounded-full p-0.5 transition-colors",
            checked ? "bg-primary" : "bg-stroke-control"
          )}>
          <span
            className={cn(
              "size-3 rounded-full bg-background transition-transform",
              checked && "translate-x-3"
            )}
          />
        </span>
      )
    }
    onClick={onClick}>
    <ListRowTitle className="font-normal text-foreground">{label}</ListRowTitle>
  </ListRowButton>
)
