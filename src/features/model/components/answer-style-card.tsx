import { Sparkles } from "lucide-react"
import { useFormContext, useWatch } from "react-hook-form"
import { useTranslation } from "react-i18next"
import { SettingsCard } from "@/components/settings"
import type { FormValues } from "@/features/model/lib/model-form-config"
import { cn } from "@/lib/class-names"
import { DEFAULT_MODEL_CONFIG } from "@/lib/constants"

/**
 * Three named mixes of the two numbers that decide how adventurous a reply
 * is. Balanced is the stored default, so a model nobody tuned reads as it.
 */
export const ANSWER_STYLES = {
  precise: { temperature: 0.2, top_p: 0.8 },
  balanced: {
    temperature: DEFAULT_MODEL_CONFIG.temperature,
    top_p: DEFAULT_MODEL_CONFIG.top_p
  },
  creative: { temperature: 1, top_p: 0.95 }
} as const

export type AnswerStyle = keyof typeof ANSWER_STYLES

const STYLE_ORDER: AnswerStyle[] = ["precise", "balanced", "creative"]

const close = (a: number, b: number) => Math.abs(a - b) < 0.001

/** The named style these numbers are, or `null` for the user's own mix. */
export const answerStyleFor = (
  temperature: number,
  topP: number
): AnswerStyle | null =>
  STYLE_ORDER.find(
    (style) =>
      close(ANSWER_STYLES[style].temperature, temperature) &&
      close(ANSWER_STYLES[style].top_p, topP)
  ) ?? null

/**
 * The model's sampling, in words. Picking a style writes the same two form
 * fields the exact-number sliders write, so the form's autosave persists it
 * per model and the sliders follow.
 */
export const AnswerStyleCard = () => {
  const { t } = useTranslation()
  const { control, setValue } = useFormContext<FormValues>()
  const temperature = Number(useWatch({ control, name: "temperature" }))
  const topP = Number(useWatch({ control, name: "top_p" }))
  const current = answerStyleFor(temperature, topP)

  const pick = (style: AnswerStyle) => {
    const values = ANSWER_STYLES[style]
    setValue("temperature", values.temperature, { shouldDirty: true })
    setValue("top_p", values.top_p, { shouldDirty: true })
  }

  return (
    <SettingsCard
      icon={Sparkles}
      focusId="answer-style"
      title={t("settings.model.answer_style.title")}
      description={t("settings.model.answer_style.description")}>
      <div className="space-y-3">
        <fieldset className="grid grid-cols-3 gap-1 rounded-panel bg-surface-sunken p-1">
          <legend className="sr-only">
            {t("settings.model.answer_style.title")}
          </legend>
          {STYLE_ORDER.map((style) => (
            <button
              key={style}
              type="button"
              aria-pressed={current === style}
              onClick={() => pick(style)}
              className={cn(
                "min-h-9 rounded-control px-3 text-sm font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-focus",
                current === style
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground"
              )}>
              {t(`settings.model.answer_style.styles.${style}.label`)}
            </button>
          ))}
        </fieldset>
        <p className="text-sm text-muted-foreground" aria-live="polite">
          {current
            ? t(`settings.model.answer_style.styles.${current}.description`)
            : t("settings.model.answer_style.custom", {
                temperature,
                topP
              })}
        </p>
      </div>
    </SettingsCard>
  )
}
