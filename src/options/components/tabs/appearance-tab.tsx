import { Check, Minus, Monitor, Moon, Plus, RotateCcw, Sun } from "lucide-react"
import { type ReactNode, useContext } from "react"
import { useTranslation } from "react-i18next"
import { TooltipActionButton } from "@/components/actions"
import { ConfirmActionDialog } from "@/components/settings/confirm-action-dialog"
import { Button } from "@/components/ui/button"
import { appearanceIds } from "@/features/settings/registry/general"
import { AppearanceContext } from "@/hooks/use-appearance"
import { useConfirmAction } from "@/hooks/use-confirm-action"
import { cn } from "@/lib/class-names"
import {
  type Appearance,
  appearanceChoices,
  defaultAppearance,
  MAX_CHAT_FONT,
  MIN_CHAT_FONT
} from "@/lib/storage/appearance"
import { useThemeStore } from "@/stores/theme"

const modeIcons = { system: Monitor, light: Sun, dark: Moon }

function Choices<T extends string>({
  id,
  label,
  options,
  value,
  onChange,
  kind = "segment"
}: {
  id: string
  label: string
  options: readonly T[]
  value: T
  onChange: (value: T) => void
  kind?: "segment" | "palette" | "accent" | "mode"
}) {
  const { t } = useTranslation()
  return (
    <fieldset
      data-settings-focus="true"
      data-settings-focus-id={id}
      className="min-w-0">
      <legend className="mb-2 text-sm font-medium">
        {label}
        {kind === "accent" && (
          <span className="ml-2 text-xs font-normal text-muted-foreground">
            {t(`settings.appearance.${value}`)}
          </span>
        )}
      </legend>
      <div
        className={cn(
          "grid",
          kind === "palette"
            ? "grid-cols-3 gap-2"
            : kind === "accent"
              ? "flex flex-wrap gap-3"
              : "grid-flow-col auto-cols-fr gap-1 rounded-panel bg-muted p-1"
        )}>
        {options.map((option) => {
          const selected = option === value
          const name = t(
            kind === "mode"
              ? `common.theme.${option}`
              : `settings.appearance.${option}`
          )
          const Icon =
            kind === "mode" ? modeIcons[option as keyof typeof modeIcons] : null
          return (
            <label key={option} className="relative min-w-0 cursor-pointer">
              <input
                className="peer absolute inset-0 size-full cursor-pointer opacity-0"
                type="radio"
                name={id}
                value={option}
                checked={selected}
                onChange={() => onChange(option)}
                aria-label={name}
                title={kind === "accent" ? name : undefined}
              />
              <span
                data-palette={kind === "palette" ? option : undefined}
                data-accent={kind === "accent" ? option : undefined}
                className={cn(
                  "flex h-full min-h-7 items-center justify-center gap-1.5 rounded-control px-1 py-1 text-center text-xs font-medium wrap-anywhere peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ring",
                  kind === "accent"
                    ? "size-7 rounded-full bg-[var(--accent-ink,var(--palette-color,var(--foreground)))] p-0 text-white dark:bg-[var(--accent-light,var(--palette-color,var(--foreground)))] dark:text-black"
                    : kind === "palette"
                      ? "flex-col border p-1.5"
                      : "hover:text-foreground",
                  selected
                    ? kind === "accent"
                      ? "ring-2 ring-foreground ring-offset-2 ring-offset-background"
                      : kind === "palette"
                        ? "border-primary bg-tint-accent text-primary ring-1 ring-primary"
                        : "bg-card text-primary shadow-xs"
                    : kind !== "accent" && "text-muted-foreground"
                )}>
                {kind === "palette" && (
                  <span
                    aria-hidden
                    className="flex h-9 w-full overflow-hidden rounded-sm bg-[var(--palette-ink,#36363c)] dark:bg-[var(--palette-light,#dedee1)]">
                    <span className="w-1/4 bg-white/70 dark:bg-black/70" />
                    <span className="flex flex-1 flex-col justify-center gap-1 bg-white/90 px-2 dark:bg-black/90">
                      <span className="h-1 w-2/3 rounded-full bg-[var(--palette-ink,#36363c)] dark:bg-[var(--palette-light,#dedee1)]" />
                      <span className="h-1 rounded-full bg-[var(--palette-ink,#36363c)] opacity-40 dark:bg-[var(--palette-light,#dedee1)]" />
                    </span>
                  </span>
                )}
                {Icon && (
                  <Icon
                    aria-hidden
                    className="icon-sm shrink-0 max-sm:hidden"
                  />
                )}
                {kind === "accent"
                  ? selected && <Check aria-hidden className="icon-md" />
                  : name}
              </span>
            </label>
          )
        })}
      </div>
    </fieldset>
  )
}

function Preview({ reset }: { reset: ReactNode }) {
  const { t } = useTranslation()
  return (
    <section
      aria-label={t("settings.appearance.preview")}
      className="min-w-0 self-start rounded-panel border bg-surface-chat @2xl:sticky @2xl:top-4">
      <div className="flex flex-wrap items-center justify-between gap-1 border-b bg-surface-sidebar px-3 py-2 rounded-t-panel">
        <h2 className="flex items-center gap-2 text-xs font-medium">
          <span className="size-2 rounded-full bg-primary" />
          {t("settings.appearance.preview")}
        </h2>
        {reset}
      </div>
      <div className="min-w-0 p-4">
        <div
          data-message-body="user"
          className="ml-auto w-fit max-w-[92%] rounded-message bg-surface-message px-3 py-2 leading-relaxed wrap-anywhere">
          {t("settings.appearance.question")}
        </div>
        <div data-message-spacing="" className="pt-4">
          <div data-message-body="assistant" className="typeset typeset-chat">
            <p>{t("settings.appearance.answer")}</p>
            <pre className="hljs">
              <code>
                <span className="hljs-keyword">const</span> date ={" "}
                <span className="hljs-keyword">new</span>{" "}
                <span className="hljs-title class_">Date</span>(){"\n"}
                date.toLocaleDateString()
              </code>
            </pre>
          </div>
        </div>
      </div>
    </section>
  )
}

export default function AppearanceTab() {
  const { t } = useTranslation()
  const setting = useContext(AppearanceContext)
  const { theme, setTheme } = useThemeStore()
  const confirmReset = useConfirmAction()
  if (!setting || setting[2].isLoading)
    return (
      <div
        aria-busy="true"
        className="h-24 animate-pulse rounded-panel bg-muted"
      />
    )
  const [value, setValue] = setting
  const change = (patch: Partial<Appearance>) =>
    setValue((previous) => ({ ...previous, ...patch }))
  const choices = (key: keyof typeof appearanceChoices) => (
    <Choices<Appearance[keyof typeof appearanceChoices]>
      id={appearanceIds[key]}
      label={t(`settings.appearance.${key}`)}
      options={appearanceChoices[key]}
      value={value[key]}
      onChange={(next) => change({ [key]: next })}
      kind={key === "palette" || key === "accent" ? key : "segment"}
    />
  )

  return (
    <div className="@container">
      <ConfirmActionDialog
        open={confirmReset.open}
        onOpenChange={confirmReset.onOpenChange}
        title={t("settings.appearance.reset")}
        description={t("settings.appearance.reset_confirm")}
        confirmLabel={t("settings.reset.module_dialog.confirm")}
        onConfirm={() => {
          setValue(defaultAppearance)
          setTheme("system")
          confirmReset.closeDialog()
        }}
      />
      <div className="grid gap-6 @2xl:grid-cols-[1.15fr_1fr] @2xl:gap-8">
        <Preview
          reset={
            <Button variant="ghost" size="sm" onClick={confirmReset.openDialog}>
              <RotateCcw aria-hidden className="icon-xs" />
              {t("settings.appearance.reset")}
            </Button>
          }
        />
        <div className="min-w-0 space-y-5 @2xl:row-start-1">
          <Choices
            id="theme-mode"
            label={t("settings.appearance.mode")}
            options={["system", "light", "dark"] as const}
            value={theme}
            onChange={setTheme}
            kind="mode"
          />
          {choices("palette")}
          {choices("accent")}
          {choices("density")}
          <div
            data-settings-focus="true"
            data-settings-focus-id={appearanceIds.fontSize}
            className="flex flex-wrap items-center justify-between gap-2 border-y py-3">
            <span className="text-sm font-medium">
              {t("settings.appearance.fontSize")}
            </span>
            <div className="flex items-center gap-2 rounded-control border bg-card p-0.5">
              <TooltipActionButton
                label={t("settings.appearance.smaller")}
                icon={Minus}
                size="icon"
                variant="ghost"
                disabled={value.fontSize <= MIN_CHAT_FONT}
                onClick={() => change({ fontSize: value.fontSize - 1 })}
              />
              <output className="min-w-10 text-center text-xs tabular-nums">
                {value.fontSize} px
              </output>
              <TooltipActionButton
                label={t("settings.appearance.larger")}
                icon={Plus}
                size="icon"
                variant="ghost"
                disabled={value.fontSize >= MAX_CHAT_FONT}
                onClick={() => change({ fontSize: value.fontSize + 1 })}
              />
            </div>
          </div>
          {choices("layout")}
          {choices("corners")}
          {choices("syntax")}
        </div>
      </div>
    </div>
  )
}
