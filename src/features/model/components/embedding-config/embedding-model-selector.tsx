import { RefreshCw } from "lucide-react"
import { useEffect, useMemo, useRef } from "react"
import { useTranslation } from "react-i18next"
import {
  SettingsFormField,
  SettingsSwitch,
  StatusAlert
} from "@/components/settings"
import { Progress } from "@/components/ui/progress"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue
} from "@/components/ui/select"
import { ModelPullInline } from "@/features/model/components/model-pull-inline"
import type { RebuildProgress } from "@/features/model/hooks/use-embedding-rebuild"
import {
  DEFAULT_PROVIDER_ID,
  type EmbeddingConfig,
  RECOMMENDED_EMBEDDING_MODELS
} from "@/lib/constants"
import { isMultilingualModel } from "@/lib/embeddings/rank-fusion"
import { getProviderDisplayName } from "@/lib/providers/registry"
import type { ProviderModel } from "@/types"

export interface EmbeddingModelSelectorProps {
  selectedModel: string
  config: EmbeddingConfig
  embeddingModels: ProviderModel[]
  hasAdvancedModels: boolean
  isRebuilding: boolean
  showRebuildNotice?: boolean
  rebuildProgress: RebuildProgress | null
  /** The model lists are in, so a model missing from them is not installed. */
  modelsLoaded: boolean
  /** No server model was chosen yet, so start on one worth switching to. */
  suggest?: boolean
  /** A model was downloaded: read the lists again. */
  onModelPulled: () => void
  onModelSelected: (model: string, providerId: string) => void
  onToggleShowAdvanced: (checked: boolean) => void
}

/** Provider-aware model fields inside the shared embedding settings card. */
export const EmbeddingModelSelector = ({
  selectedModel,
  config,
  embeddingModels,
  hasAdvancedModels,
  isRebuilding,
  showRebuildNotice = isRebuilding,
  rebuildProgress,
  modelsLoaded,
  suggest = false,
  onModelPulled,
  onModelSelected,
  onToggleShowAdvanced
}: EmbeddingModelSelectorProps) => {
  const { t } = useTranslation()

  const showAdvancedModels = config.showAdvancedEmbeddingModels ?? false

  const selectedProvider =
    config.sharedEmbeddingProviderId || DEFAULT_PROVIDER_ID
  const selectedValue = JSON.stringify([selectedProvider, selectedModel])
  const options = useMemo(() => {
    const rows = new Map<
      string,
      { model: string; providerId: string; label: string; recommended: boolean }
    >()
    for (const model of embeddingModels) {
      const providerId = model.providerId || DEFAULT_PROVIDER_ID
      rows.set(JSON.stringify([providerId, model.name]), {
        model: model.name,
        providerId,
        label: `${model.name} (${model.providerName || getProviderDisplayName(providerId)})`,
        recommended: isMultilingualModel(model.name)
      })
    }
    for (const model of RECOMMENDED_EMBEDDING_MODELS) {
      const key = JSON.stringify([DEFAULT_PROVIDER_ID, model])
      /** Installed under another tag, it needs no second row to download. */
      const family = `${model.split(":")[0]}:`
      const installed = [...rows.values()].some(
        (row) =>
          row.providerId === DEFAULT_PROVIDER_ID && row.model.startsWith(family)
      )
      if (!installed)
        rows.set(key, {
          model,
          providerId: DEFAULT_PROVIDER_ID,
          label: `${model} (${getProviderDisplayName(DEFAULT_PROVIDER_ID)})`,
          recommended: true
        })
    }
    if (!rows.has(selectedValue))
      rows.set(selectedValue, {
        model: selectedModel,
        providerId: selectedProvider,
        label: `${selectedModel} (${getProviderDisplayName(selectedProvider)})`,
        recommended: false
      })
    return rows
  }, [embeddingModels, selectedModel, selectedProvider, selectedValue])

  /** Once, so a different choice made here stays. */
  const suggested = useRef(false)
  useEffect(() => {
    /** A rebuild stops when the model it is for changes. */
    if (!suggest || !modelsLoaded || isRebuilding || suggested.current) return
    suggested.current = true
    const [best] = [...options.values()].filter(
      ({ recommended }) => recommended
    )
    if (best) onModelSelected(best.model, best.providerId)
  }, [suggest, modelsLoaded, isRebuilding, options, onModelSelected])

  const missing =
    modelsLoaded &&
    selectedProvider === DEFAULT_PROVIDER_ID &&
    !embeddingModels.some(
      ({ name, providerId }) =>
        name === selectedModel &&
        (providerId || DEFAULT_PROVIDER_ID) === selectedProvider
    )

  const rebuildPercentage =
    rebuildProgress && rebuildProgress.total > 0
      ? (rebuildProgress.current / rebuildProgress.total) * 100
      : 0

  const handleValueChange = (value: string) => {
    const option = options.get(value)
    if (!option || value === selectedValue) return
    onModelSelected(option.model, option.providerId)
  }

  return (
    <div className="space-y-4 border-t pt-4">
      {showRebuildNotice && (
        <div className="space-y-3">
          <StatusAlert
            variant="info"
            icon={RefreshCw}
            title={t("settings.context.embedding_health.action_rebuilding")}
            description={
              rebuildProgress && rebuildProgress.total > 0
                ? t("settings.context.embedding_health.progress", {
                    current: rebuildProgress.current,
                    total: rebuildProgress.total
                  })
                : t("settings.embeddings.rebuild_index.status_starting")
            }
          />
          {rebuildProgress && rebuildProgress.total > 0 && (
            <Progress value={rebuildPercentage} />
          )}
        </div>
      )}

      <div className="space-y-4">
        <SettingsFormField
          htmlFor="embedding-server-model-select"
          label={t("settings.embeddings.bundled.server_model")}
          description={t("settings.embeddings.model_select.description")}>
          <Select
            disabled={isRebuilding}
            value={selectedValue}
            onValueChange={(value) => {
              if (value !== null) handleValueChange(value)
            }}>
            <SelectTrigger
              id="embedding-server-model-select"
              className="w-full min-w-0 whitespace-normal data-[size=default]:h-auto *:data-[slot=select-value]:line-clamp-none">
              <SelectValue
                className="min-w-0 whitespace-normal wrap-anywhere"
                placeholder={t("settings.embeddings.model_select.placeholder")}>
                {(value) =>
                  value
                    ? options.get(String(value))?.label || selectedModel
                    : null
                }
              </SelectValue>
            </SelectTrigger>
            <SelectContent
              alignItemWithTrigger={false}
              className="max-w-(--available-width)">
              <SelectGroup>
                <SelectLabel>
                  {t("settings.embeddings.model_select.recommended_group")}
                </SelectLabel>
                {Array.from(options.entries())
                  .filter(([, option]) => option.recommended)
                  .map(([value, option]) => (
                    <SelectItem
                      key={value}
                      value={value}
                      textClassName="min-w-0 shrink whitespace-normal wrap-anywhere pr-5">
                      {option.label}
                    </SelectItem>
                  ))}
              </SelectGroup>

              {(showAdvancedModels ||
                !options.get(selectedValue)?.recommended) && (
                <SelectGroup>
                  <SelectLabel>
                    {t("settings.embeddings.model_select.all_models_group")}
                  </SelectLabel>
                  {Array.from(options.entries())
                    .filter(
                      ([value, option]) =>
                        !option.recommended &&
                        (showAdvancedModels || value === selectedValue)
                    )
                    .map(([value, option]) => (
                      <SelectItem
                        key={value}
                        value={value}
                        textClassName="min-w-0 shrink whitespace-normal wrap-anywhere pr-5">
                        {option.label}
                      </SelectItem>
                    ))}
                </SelectGroup>
              )}
            </SelectContent>
          </Select>
        </SettingsFormField>

        {missing && (
          <ModelPullInline
            key={selectedModel}
            model={selectedModel}
            onPulled={onModelPulled}
          />
        )}

        {hasAdvancedModels && (
          <SettingsSwitch
            id="embeddings-show-advanced-models"
            label={t("settings.embeddings.model_select.show_advanced_label")}
            description={t(
              "settings.embeddings.model_select.show_advanced_description"
            )}
            checked={showAdvancedModels}
            onCheckedChange={onToggleShowAdvanced}
          />
        )}
      </div>
    </div>
  )
}
