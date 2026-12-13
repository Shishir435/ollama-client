import { Quote, X } from "lucide-react"
import { useTranslation } from "react-i18next"
import { TooltipActionButton } from "@/components/actions"
import { useSelectionContext } from "@/features/chat/stores/selection-context-store"

const preview = (text: string, max = 80): string => {
  const compact = text.replace(/\s+/g, " ").trim()
  return compact.length > max ? `${compact.slice(0, max)}…` : compact
}

/**
 * The page text staged for the next message, one removable chip per passage.
 * Removing a chip is the whole of "I changed my mind": nothing is sent for it.
 */
export function SelectionContextChips() {
  const { t } = useTranslation()
  const { items, remove } = useSelectionContext()
  if (items.length === 0) return null

  return (
    <ul
      aria-label={t("chat.selection_context.label")}
      className="flex max-h-[min(6rem,18dvh)] flex-wrap gap-1 overflow-y-auto overscroll-contain pl-2 pr-14 pt-2">
      {items.map((item) => (
        <li
          key={item.id}
          className="flex max-w-full items-center gap-1 rounded-control border border-border bg-surface-sunken py-0.5 pl-1.5 pr-0.5 text-xs text-muted-foreground"
          title={
            [item.title, item.url].filter(Boolean).join("\n") || undefined
          }>
          <Quote className="icon-xs shrink-0" />
          <span className="min-w-0 truncate">{preview(item.text)}</span>
          <TooltipActionButton
            variant="ghost"
            size="icon-sm"
            type="button"
            className="size-6 shrink-0 text-muted-foreground hover:text-foreground"
            label={t("chat.selection_context.remove", {
              text: preview(item.text, 30)
            })}
            onClick={() => remove(item.id)}
            icon={X}
            iconClassName="icon-xs"
          />
        </li>
      ))}
    </ul>
  )
}
