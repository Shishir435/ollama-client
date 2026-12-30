import { Clock, Globe, RefreshCw } from "lucide-react"
import { TIMEOUT_FIELDS_CONFIG } from "@/lib/constants-ui"
import type { ScrollStrategy } from "@/types"

/** Component icon mapping kept outside the UI-independent field definitions. */
export const TIMEOUT_FIELD_ICONS = {
  "scroll-delay": Clock,
  "mutation-timeout": RefreshCw,
  "network-timeout": Globe,
  "max-wait": Clock
} as const

/**
 * "smart" follows what the page does, so only its longest wait is a choice.
 * A field the settings search leads to is shown all the same.
 */
export const appliesTo = (
  strategy: ScrollStrategy,
  id: string,
  focusId?: string | null
): boolean => strategy !== "smart" || id === "max-wait" || id === focusId

/** Timeout field definitions enriched for direct component rendering. */
export const TIMEOUT_FIELDS = TIMEOUT_FIELDS_CONFIG.map((field) => ({
  ...field,
  icon: TIMEOUT_FIELD_ICONS[field.id]
})) as Array<
  (typeof TIMEOUT_FIELDS_CONFIG)[number] & {
    icon: (typeof TIMEOUT_FIELD_ICONS)[keyof typeof TIMEOUT_FIELD_ICONS]
  }
>
