import { Moon, Sun } from "lucide-react"
import { useTranslation } from "react-i18next"
import { TooltipActionButton } from "@/components/actions"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioItem,
  DropdownMenuRadioGroup,
  DropdownMenuTrigger
} from "@/components/ui/dropdown-menu"
import { useThemeStore } from "@/stores/theme"

export const ThemeToggle = ({ showText = true }: { showText?: boolean }) => {
  const { setTheme, theme } = useThemeStore()
  const { t } = useTranslation()
  const themeLabel = t(`common.theme.${theme}`)
  /** The shown theme name leads the name, so saying what is seen works. */
  const ariaLabel = showText
    ? t("common.theme.current_aria_label", { theme: themeLabel })
    : t("common.theme.toggle_aria_label")

  return (
    <DropdownMenu>
      <TooltipActionButton
        trigger={
          <DropdownMenuTrigger
            render={
              <Button
                variant="ghost"
                size={showText ? "default" : "icon"}
                aria-label={ariaLabel}
                autoFocus={false}
              />
            }
          />
        }
        ariaLabel={ariaLabel}
        tooltip={t("common.theme.toggle")}
        label={themeLabel}
        showLabel={showText}
        icon={
          <div className="relative icon-xs">
            <Sun className="absolute inset-0 size-full rotate-0 scale-100 transition-all dark:-rotate-90 dark:scale-0" />
            <Moon className="absolute inset-0 size-full rotate-90 scale-0 transition-all dark:rotate-0 dark:scale-100" />
          </div>
        }
      />
      <DropdownMenuContent align="end">
        <DropdownMenuRadioGroup
          value={theme}
          onValueChange={(value) => {
            if (value === "light" || value === "dark" || value === "system")
              setTheme(value)
          }}>
          {(["system", "light", "dark"] as const).map((mode) => (
            <DropdownMenuRadioItem key={mode} value={mode}>
              {t(`common.theme.${mode}`)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
