import { CircleHelp } from "lucide-react"
import type { ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { TooltipActionButton } from "@/components/actions"
import { Button } from "@/components/ui/button"
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger
} from "@/components/ui/popover"

/** Supplementary explanations and links. Keep warnings and errors inline. */
export function SettingsHelp({
  title,
  children
}: {
  title: string
  children: ReactNode
}) {
  const { t } = useTranslation()
  const label = `${t("settings.nav.pages.help")} · ${title}`
  return (
    <Popover>
      <TooltipActionButton
        trigger={
          <PopoverTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={label}
                className="shrink-0 text-muted-foreground"
              />
            }
          />
        }
        tooltip={label}
        icon={CircleHelp}
        iconClassName="icon-sm"
      />
      <PopoverContent className="w-[min(20rem,calc(100vw-2rem))] gap-2 p-3 leading-relaxed">
        <PopoverTitle>{title}</PopoverTitle>
        {children}
      </PopoverContent>
    </Popover>
  )
}
