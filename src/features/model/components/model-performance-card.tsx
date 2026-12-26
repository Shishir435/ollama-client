import { Zap } from "lucide-react"
import { useCallback, useEffect, useRef } from "react"
import { useTranslation } from "react-i18next"
import { FormGrid } from "@/components/layout"
import {
  SettingsCard,
  SettingsFormField,
  SettingsSwitch
} from "@/components/settings"
import { Input } from "@/components/ui/input"
import type { ProviderModelConfig } from "@/features/model/hooks/use-model-config"
import { useSynchronizedDraft } from "@/hooks/use-synchronized-draft"

const SAVE_DELAY_MS = 500

export interface ModelPerformanceCardProps {
  config: ProviderModelConfig
  updateConfig: (updates: Partial<ProviderModelConfig>) => void
}

const parseKeepAlive = (value: string): string | number | undefined => {
  const trimmed = value.trim()
  if (!trimmed) return undefined
  if (/^\d+$/.test(trimmed)) return Number.parseInt(trimmed, 10)
  return trimmed
}

const stringifyKeepAlive = (value?: string | number) =>
  value === undefined || value === null ? "" : String(value)

export const ModelPerformanceCard = ({
  config,
  updateConfig
}: ModelPerformanceCardProps) => {
  // Preserve the manual draft and save-on-unmount boundary.
  "use no memo"

  const { t } = useTranslation()
  const initialKeepAliveInput = stringifyKeepAlive(config.keep_alive)
  const [keepAliveInput, setKeepAliveInput] = useSynchronizedDraft(
    JSON.stringify(config.keep_alive),
    initialKeepAliveInput
  )
  /**
   * Only what the user typed is ever saved. The stored value arrives after the
   * first render, so saving whatever the field held wrote the empty field over
   * it. The edit keeps the `updateConfig` of the model it was typed for.
   */
  const unsaved = useRef<{
    value: string
    updateConfig: ModelPerformanceCardProps["updateConfig"]
    timer: ReturnType<typeof setTimeout>
  } | null>(null)

  const saveKeepAlive = useCallback(() => {
    const edit = unsaved.current
    if (!edit) return
    unsaved.current = null
    clearTimeout(edit.timer)
    edit.updateConfig({ keep_alive: parseKeepAlive(edit.value) })
  }, [])

  const editKeepAlive = (value: string) => {
    setKeepAliveInput(value)
    if (unsaved.current) clearTimeout(unsaved.current.timer)
    unsaved.current = {
      value,
      updateConfig,
      timer: setTimeout(saveKeepAlive, SAVE_DELAY_MS)
    }
  }

  useEffect(() => saveKeepAlive, [saveKeepAlive])

  return (
    <SettingsCard
      icon={Zap}
      title={t("settings.model.runtime.title")}
      description={t("settings.model.runtime.description")}
      contentClassName="space-y-5">
      <SettingsFormField
        htmlFor="keep-alive"
        focusId="keep-alive"
        label={t("settings.model.runtime.keep_alive_label")}
        description={t("settings.model.runtime.keep_alive_description")}>
        <Input
          id="keep-alive"
          value={keepAliveInput}
          onChange={(e) => editKeepAlive(e.target.value)}
          onBlur={saveKeepAlive}
          placeholder={t("settings.model.runtime.keep_alive_placeholder")}
        />
      </SettingsFormField>

      <FormGrid>
        <SettingsSwitch
          id="warm-on-select"
          label={t("settings.model.runtime.warm_on_select_label")}
          description={t("settings.model.runtime.warm_on_select_description")}
          checked={config.warm_on_select ?? false}
          onCheckedChange={(checked) =>
            updateConfig({ warm_on_select: checked })
          }
        />
        <SettingsSwitch
          id="unload-on-switch"
          label={t("settings.model.runtime.unload_on_switch_label")}
          description={t("settings.model.runtime.unload_on_switch_description")}
          checked={config.unload_on_switch ?? false}
          onCheckedChange={(checked) =>
            updateConfig({ unload_on_switch: checked })
          }
        />
      </FormGrid>
    </SettingsCard>
  )
}
