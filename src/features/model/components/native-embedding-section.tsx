import { Brain } from "lucide-react"
import { type ReactNode, useEffect, useId, useState } from "react"
import { useTranslation } from "react-i18next"
import { SettingsSection, SettingsSelectField } from "@/components/settings"
import { SelectItem } from "@/components/ui/select"
import { useSetting } from "@/hooks/use-setting"
import {
  BUNDLED_WORKER_CHOICES,
  type BundledWorkers
} from "@/lib/embeddings/native/pool-size"
import { SETTINGS } from "@/lib/storage/settings"
import type { useNativeEmbeddings } from "../hooks/use-native-embeddings"
import { NativeEmbeddingFields } from "./native-embedding-fields"

/** One place to see the active route, choose a server model and switch safely. */
export const NativeEmbeddingSection = ({
  native,
  children
}: {
  native: ReturnType<typeof useNativeEmbeddings>
  children: ReactNode
}) => {
  const { t } = useTranslation()
  const group = useId()
  const [workers, setWorkers] = useSetting(SETTINGS.BUNDLED_EMBEDDING_WORKERS)
  const [fieldset, setFieldset] = useState<HTMLFieldSetElement | null>(null)
  const [choice, setChoice] = useState<"bundled" | "external">()
  const rebuilding = native.state?.migration === "building"

  useEffect(() => {
    if (!fieldset) return
    const handleFocus = (event: FocusEvent) => {
      if (event.target === fieldset && !native.busy && !rebuilding) {
        setChoice("external")
      }
    }
    fieldset.addEventListener("focus", handleFocus)
    return () => fieldset.removeEventListener("focus", handleFocus)
  }, [fieldset, native.busy, rebuilding])

  if (!native.state) return null
  const selected = rebuilding
    ? native.state.target || native.state.mode
    : choice || native.state.mode
  return (
    <SettingsSection
      icon={Brain}
      data-settings-focus-id="bundled-embeddings"
      title={t("settings.embeddings.bundled.mode_title")}
      description={t("settings.embeddings.bundled.settings_description")}>
      <NativeEmbeddingFields native={native} settingsView targetMode={selected}>
        <fieldset
          ref={setFieldset}
          className="space-y-4"
          aria-label={t("settings.embeddings.bundled.mode_title")}
          data-settings-focus-id="embeddings-model-select"
          tabIndex={-1}>
          <fieldset
            className="grid gap-3 sm:grid-cols-2"
            disabled={native.busy || rebuilding}>
            <legend className="sr-only">
              {t("settings.embeddings.bundled.mode_title")}
            </legend>
            {(["bundled", "external"] as const).map((mode) => (
              <label
                key={mode}
                className={`flex cursor-pointer items-start gap-3 rounded-control border p-3 ${selected === mode ? "border-primary bg-app-primary-soft" : "border-stroke-control"}`}>
                <input
                  className="mt-1 accent-primary"
                  type="radio"
                  name={group}
                  value={mode}
                  checked={selected === mode}
                  onChange={() => setChoice(mode)}
                  aria-label={t(`settings.embeddings.bundled.mode_${mode}`)}
                />
                <span>
                  <span className="block text-sm font-medium">
                    {t(`settings.embeddings.bundled.mode_${mode}`)}
                  </span>
                  <span className="mt-1 block text-xs text-muted-foreground">
                    {t(`settings.embeddings.bundled.mode_${mode}_help`)}
                  </span>
                </span>
              </label>
            ))}
          </fieldset>
          {selected === "external" && children}
          {selected === "bundled" && (
            <SettingsSelectField
              id="bundled-workers"
              focusId="bundled-workers"
              label={t("settings.embeddings.bundled.workers")}
              description={t("settings.embeddings.bundled.workers_help")}
              value={String(workers)}
              onValueChange={(value) =>
                void setWorkers(Number(value) as BundledWorkers)
              }>
              {BUNDLED_WORKER_CHOICES.map((count) => (
                <SelectItem key={count} value={String(count)}>
                  {count || t("settings.embeddings.bundled.workers_auto")}
                </SelectItem>
              ))}
            </SettingsSelectField>
          )}
        </fieldset>
      </NativeEmbeddingFields>
    </SettingsSection>
  )
}
