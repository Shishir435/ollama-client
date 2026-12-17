import {
  ChevronRight,
  Layers,
  type LucideIcon,
  Shield,
  Sparkles,
  Zap
} from "lucide-react"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import { SettingsCard } from "@/components/settings/settings-card"
import { SettingsChangeDialog } from "@/components/settings/settings-change-dialog"
import { SettingsHelp } from "@/components/settings/settings-help"
import { applyStorageWrites } from "@/features/settings/apply-settings"
import {
  SETTINGS_PRESETS,
  type SettingsPreset
} from "@/features/settings/presets"
import { useConfirmAction } from "@/hooks/use-confirm-action"
import { useToast } from "@/hooks/use-toast"

const PRESET_ICONS: Record<string, LucideIcon> = {
  fast: Zap,
  balanced: Sparkles,
  "large-context": Layers,
  "privacy-strict": Shield
}

/**
 * One-click settings presets. Applying a preset is a batch write across
 * `@plasmohq/storage` (`applyStorageWrites`); a confirm dialog previews the
 * exact keys/values that will change first. Per-setting controls stay editable
 * afterward — a preset is a starting point, not a lock.
 */
export const PresetPicker = () => {
  const { t } = useTranslation()
  const { toast } = useToast()
  const confirm = useConfirmAction()
  const [pending, setPending] = useState<SettingsPreset | null>(null)
  const [busy, setBusy] = useState(false)

  const choose = (preset: SettingsPreset) => {
    setPending(preset)
    confirm.openDialog()
  }

  const close = () => {
    confirm.closeDialog()
    setPending(null)
  }

  const apply = async () => {
    if (!pending) return
    setBusy(true)
    try {
      await applyStorageWrites(pending.writes)
      toast({
        title: t("settings.presets.applied", { name: t(pending.labelKey) })
      })
      close()
    } catch (error) {
      toast({
        variant: "destructive",
        title: t("settings.presets.error_title"),
        description: error instanceof Error ? error.message : String(error)
      })
    } finally {
      setBusy(false)
    }
  }

  return (
    <SettingsCard
      icon={Sparkles}
      focusId="settings-presets"
      title={t("settings.presets.title")}
      headerActions={
        <SettingsHelp title={t("settings.presets.title")}>
          <p>{t("settings.presets.description")}</p>
          <p className="text-muted-foreground">
            {t("welcome.performance_notice.message")}
          </p>
        </SettingsHelp>
      }>
      <div className="divide-y divide-border">
        {SETTINGS_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            onClick={() => choose(preset)}
            className="flex w-full min-w-0 items-center gap-2 rounded-control px-1 py-2.5 text-left transition-colors hover:bg-state-hover focus-visible:ring-2 focus-visible:ring-focus">
            <span className="grid min-w-0 flex-1 gap-0.5 sm:grid-cols-[10rem_1fr] sm:items-center sm:gap-3">
              <span className="text-sm font-medium wrap-anywhere">
                {t(preset.labelKey)}
              </span>
              <span className="min-w-0 max-w-full text-xs text-muted-foreground wrap-anywhere">
                {t(preset.descriptionKey)}
              </span>
            </span>
            <ChevronRight
              className="icon-sm shrink-0 text-muted-foreground"
              aria-hidden
            />
          </button>
        ))}
      </div>

      {pending && (
        <SettingsChangeDialog
          open={confirm.open}
          onOpenChange={(next) => {
            if (!next) close()
          }}
          busy={busy}
          icon={PRESET_ICONS[pending.id] ?? Sparkles}
          title={t("settings.presets.preview_title", {
            name: t(pending.labelKey)
          })}
          description={t(pending.descriptionKey)}
          writes={pending.writes}
          confirmLabel={t("settings.presets.apply")}
          confirmIcon={PRESET_ICONS[pending.id] ?? Sparkles}
          footnote={t("settings.presets.footer_note")}
          onConfirm={apply}
        />
      )}
    </SettingsCard>
  )
}
