import { Check, Settings, TriangleAlert, Undo2 } from "lucide-react"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { FormProvider, useForm, useWatch } from "react-hook-form"
import { useTranslation } from "react-i18next"
import { StatusCallout } from "@/components/feedback"
import { SectionStack } from "@/components/layout"
import { SettingsCard } from "@/components/settings"
import { SettingsLevelGate } from "@/components/settings/settings-disclosure"
import { Button } from "@/components/ui/button"
import { LoadedModelsInfo } from "@/features/model/components/loaded-models-info"
import { ModelInfo } from "@/features/model/components/model-info"
import { ModelMenu } from "@/features/model/components/model-menu"
import { ModelParametersCard } from "@/features/model/components/model-parameters-card"
import { ModelPerformanceCard } from "@/features/model/components/model-performance-card"
import { ModelSystemCard } from "@/features/model/components/model-system-card"
import { ProviderStatusIndicator } from "@/features/model/components/provider-status-indicator"
import { ProviderVersion } from "@/features/model/components/provider-version"
import { useModelConfig } from "@/features/model/hooks/use-model-config"
import { useModelInfo } from "@/features/model/hooks/use-model-info"
import { useProviderModels } from "@/features/model/hooks/use-provider-models"
import {
  type FormValues,
  fieldValidations,
  LARGE_NUM_CTX
} from "@/features/model/lib/model-form-config"
import { useReportUnsavedChanges } from "@/features/settings/stores/unsaved-changes-store"
import { useDebounce } from "@/hooks/use-debounce"
import { DEFAULT_MODEL_CONFIG } from "@/lib/constants"
import {
  autoContextCap,
  isAutoContext,
  reportedContextLengthFromModelInfo,
  resolveEffectiveContext
} from "@/lib/model-context"
import { AnswerStyleCard } from "./answer-style-card"

const MODEL_CONFIG_FORM_KEYS: (keyof FormValues)[] = [
  "system",
  "temperature",
  "top_k",
  "top_p",
  "min_p",
  "seed",
  "num_ctx",
  "num_predict",
  "repeat_penalty",
  "repeat_last_n"
]

/**
 * Model parameters are written automatically, 500 ms after typing stops. That
 * is the one deliberate exception to the explicit-save rule on this page, and
 * it is only acceptable because the outcome is always visible: an inline status
 * says "Saved" only when every edited value was written, and names the fields
 * it refused otherwise. Values outside their bounds are never written.
 */
type ParameterSaveStatus =
  | { kind: "idle" }
  | { kind: "saved" }
  | { kind: "rejected"; fields: (keyof FormValues)[] }

export const ModelSettingsForm = ({
  missingModelFocusId
}: {
  missingModelFocusId?: string
}) => {
  const { t } = useTranslation()
  const {
    models = [],
    selectedModel,
    selectedProviderId,
    isSelectedModelLoading
  } = useProviderModels()

  const [config, updateConfig] = useModelConfig(
    selectedModel,
    selectedProviderId
  )
  const selectedModelInfo = models.find(
    (model) =>
      model.model === selectedModel && model.providerId === selectedProviderId
  )

  const { modelInfo } = useModelInfo(selectedModel, selectedProviderId)
  const reportedContext =
    reportedContextLengthFromModelInfo(modelInfo?.model_info) ??
    selectedModelInfo?.capabilityHints?.contextLength

  const methods = useForm<FormValues>({
    defaultValues: {
      system: config.system,
      temperature: config.temperature,
      top_k: config.top_k,
      top_p: config.top_p,
      min_p: config.min_p,
      seed: config.seed,
      num_ctx: config.num_ctx,
      num_predict: config.num_predict,
      repeat_penalty: config.repeat_penalty,
      repeat_last_n: config.repeat_last_n
    },
    mode: "onChange"
  })
  const { control, reset } = methods

  const formSyncedRef = useRef(false)
  const [saveStatus, setSaveStatus] = useState<ParameterSaveStatus>({
    kind: "idle"
  })

  // Sync form when config changes externally (storage loaded, model switched)
  useEffect(() => {
    reset({
      system: config.system,
      temperature: config.temperature,
      top_k: config.top_k,
      top_p: config.top_p,
      min_p: config.min_p,
      seed: config.seed,
      num_ctx: config.num_ctx,
      num_predict: config.num_predict,
      repeat_penalty: config.repeat_penalty,
      repeat_last_n: config.repeat_last_n
    } as FormValues)
    formSyncedRef.current = true
  }, [config, reset])

  // Watch form fields for debounced auto-save
  const watchedSystem = useWatch({ control, name: "system" })
  const watchedTemperature = useWatch({ control, name: "temperature" })
  const watchedTopK = useWatch({ control, name: "top_k" })
  const watchedTopP = useWatch({ control, name: "top_p" })
  const watchedMinP = useWatch({ control, name: "min_p" })
  const watchedSeed = useWatch({ control, name: "seed" })
  const watchedNumCtx = useWatch({ control, name: "num_ctx" })
  const watchedNumPredict = useWatch({ control, name: "num_predict" })
  const watchedRepeatPenalty = useWatch({ control, name: "repeat_penalty" })
  const watchedRepeatLastN = useWatch({ control, name: "repeat_last_n" })

  const watchedValues = useMemo(
    () => ({
      system: watchedSystem,
      temperature: watchedTemperature,
      top_k: watchedTopK,
      top_p: watchedTopP,
      min_p: watchedMinP,
      seed: watchedSeed,
      num_ctx: watchedNumCtx,
      num_predict: watchedNumPredict,
      repeat_penalty: watchedRepeatPenalty,
      repeat_last_n: watchedRepeatLastN
    }),
    [
      watchedSystem,
      watchedTemperature,
      watchedTopK,
      watchedTopP,
      watchedMinP,
      watchedSeed,
      watchedNumCtx,
      watchedNumPredict,
      watchedRepeatPenalty,
      watchedRepeatLastN
    ]
  )
  /** Only the save waits; the unsaved-changes guard reads the form as it is. */
  const debouncedValues = useDebounce(watchedValues, 500)

  const saveFormChanges = useCallback(
    ({ announce = true }: { announce?: boolean } = {}) => {
      if (!formSyncedRef.current) return

      const currentValues = methods.getValues()
      const updates: Partial<FormValues> = {}
      const rejected: (keyof FormValues)[] = []

      for (const key of MODEL_CONFIG_FORM_KEYS) {
        const formVal = currentValues[key]
        if (formVal === config[key as keyof typeof config]) continue

        const validation = fieldValidations[key]
        if (validation && !validation(formVal)) {
          rejected.push(key)
          continue
        }

        Object.assign(updates, { [key]: formVal })
      }

      const wrote = Object.keys(updates).length > 0
      if (wrote) updateConfig(updates as Partial<typeof config>)
      if (!announce) return
      /*
       * Reporting the outcome of a write to external storage, not deriving
       * state: deferred so the debounce effect that calls this does not
       * cascade a render of its own.
       */
      if (rejected.length > 0) {
        queueMicrotask(() =>
          setSaveStatus({ kind: "rejected", fields: rejected })
        )
      } else if (wrote) {
        queueMicrotask(() => setSaveStatus({ kind: "saved" }))
      }
    },
    [config, updateConfig, methods]
  )

  // Save debounced form changes to storage
  useEffect(() => {
    /**
     * `debouncedValues` is the timing trigger; `saveFormChanges` reads
     * the latest form state via `methods.getValues()`.
     */
    void debouncedValues
    saveFormChanges()
  }, [debouncedValues, saveFormChanges])

  // Flush unsaved edits when user switches settings tabs before debounce fires.
  useEffect(
    () => () => {
      saveFormChanges({ announce: false })
    },
    [saveFormChanges]
  )

  /**
   * Valid edits are written on their own, so the only edits a tab switch could
   * lose are the ones refused for being out of bounds. Those count as unsaved,
   * the same way a provider draft does.
   */
  const hasRefusedEdits = MODEL_CONFIG_FORM_KEYS.some((key) => {
    const value = watchedValues[key]
    const validation = fieldValidations[key]
    return (
      value !== config[key as keyof typeof config] &&
      validation !== undefined &&
      !validation(value)
    )
  })
  useReportUnsavedChanges("model-parameters", hasRefusedEdits)

  const handleDiscardRefusedEdits = useCallback(() => {
    reset({ ...config } as FormValues)
    setSaveStatus({ kind: "idle" })
  }, [config, reset])

  const handleResetSystemPrompt = useCallback(() => {
    methods.setValue("system", DEFAULT_MODEL_CONFIG.system, {
      shouldDirty: true,
      shouldValidate: true
    })
    updateConfig({ system: DEFAULT_MODEL_CONFIG.system })
    setSaveStatus({ kind: "saved" })
  }, [methods, updateConfig])

  const contextCap = autoContextCap(selectedProviderId)
  const effectiveContext = resolveEffectiveContext({
    configured: Number(watchedNumCtx),
    reported: reportedContext,
    cap: contextCap
  })

  if (!selectedModel) {
    return (
      <SectionStack>
        <SettingsCard
          focusId={isSelectedModelLoading ? undefined : missingModelFocusId}
          icon={Settings}
          title={t("settings.model.configuration_title")}
          description={t("settings.model.configuration_description")}>
          <ModelMenu tooltipTextContent={t("settings.model.switch_model")} />
        </SettingsCard>
      </SectionStack>
    )
  }

  return (
    <FormProvider {...methods}>
      <SectionStack>
        <SettingsCard
          className="bg-card"
          icon={Settings}
          title={t("settings.model.title")}
          description={t("settings.model.description", {
            model: selectedModel
          })}
          headerActions={
            <>
              <ModelMenu
                tooltipTextContent={t("settings.model.switch_model")}
              />
              <ProviderStatusIndicator />
              <ProviderVersion />
            </>
          }>
          <div className="divide-y divide-border">
            <ModelInfo
              selectedModel={selectedModel}
              selectedProviderId={selectedProviderId}
            />
            <LoadedModelsInfo />
          </div>
        </SettingsCard>
        <ParameterSaveNotice
          status={saveStatus}
          onDiscard={hasRefusedEdits ? handleDiscardRefusedEdits : undefined}
        />
        <AnswerStyleCard />
        <ModelSystemCard
          config={config}
          updateConfig={updateConfig}
          onSave={saveFormChanges}
          onResetSystemPrompt={handleResetSystemPrompt}
        />
        <SettingsLevelGate settingId="keep-alive">
          <ModelPerformanceCard
            key={`${selectedProviderId ?? ""}::${selectedModel}`}
            config={config}
            updateConfig={updateConfig}
          />
        </SettingsLevelGate>
        <SettingsLevelGate settingId="temperature">
          <ModelParametersCard
            reasoningEffort={config.reasoning_effort}
            reasoningSupport={
              modelInfo?.capabilityHints?.reasoning ??
              selectedModelInfo?.capabilityHints?.reasoning
            }
            onReasoningEffortChange={(reasoning_effort) =>
              updateConfig({ reasoning_effort })
            }
            effectiveContext={effectiveContext}
            contextCap={contextCap}
            contextAuto={isAutoContext(Number(watchedNumCtx))}
            contextCapped={
              !isAutoContext(Number(watchedNumCtx)) &&
              effectiveContext < Number(watchedNumCtx)
            }
          />
        </SettingsLevelGate>
        {Number(watchedNumCtx) > LARGE_NUM_CTX && (
          <StatusCallout
            variant="warning"
            icon={TriangleAlert}
            title={t("settings.model.parameters.num_ctx.vram_warning_title")}
            description={t("settings.model.parameters.num_ctx.vram_warning")}
          />
        )}
      </SectionStack>
    </FormProvider>
  )
}

const ParameterSaveNotice = ({
  status,
  onDiscard
}: {
  status: ParameterSaveStatus
  /** Present while refused edits are pending: puts the stored values back. */
  onDiscard?: () => void
}) => {
  const { t } = useTranslation()
  if (status.kind === "idle") return null
  return (
    <output
      aria-live="polite"
      className="flex items-center justify-end gap-2 text-xs text-muted-foreground">
      {status.kind === "saved" ? (
        <>
          <Check className="icon-sm text-status-success-text" />
          {t("settings.model.parameters.autosave_saved")}
        </>
      ) : (
        <>
          <TriangleAlert className="icon-sm text-status-warning-text" />
          {t("settings.model.parameters.autosave_rejected", {
            fields: status.fields
              .map((field) => t(`settings.model.parameters.${field}.label`))
              .join(", ")
          })}
          {onDiscard && (
            <Button variant="ghost" size="sm" onClick={onDiscard}>
              <Undo2 className="icon-sm mr-1" />
              {t("settings.providers.discard")}
            </Button>
          )}
        </>
      )}
    </output>
  )
}
