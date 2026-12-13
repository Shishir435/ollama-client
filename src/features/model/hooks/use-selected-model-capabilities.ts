import { DEFAULT_PROVIDER_ID } from "@/lib/constants"
import { reportedContextLengthFromModelInfo } from "@/lib/model-context"
import {
  getModelCapabilities,
  getProviderCapabilities,
  type ModelCapabilities
} from "@/lib/providers/capabilities"
import { useModelCapabilityOverrides } from "./use-model-capability-overrides"
import { useModelInfo } from "./use-model-info"
import { useProviderModels } from "./use-provider-models"

export interface SelectedModelCapabilities {
  capabilities: ModelCapabilities | null
  /**
   * True while the saved model is loading or its provider is still reporting
   * capabilities. Consumers should defer hard-blocking a capability until the
   * selected model and its capabilities are known.
   */
  isResolving: boolean
  /** The model these capabilities belong to, or null with none selected. */
  modelRef: { providerId: string; modelId: string } | null
}

/**
 * Resolved capabilities of the currently selected chat model, applying the same
 * override → metadata → provider-default chain used in the model menu. Drives
 * feature gating in the composer (e.g. image attach requires `vision`).
 *
 * For Ollama the high-confidence capability tags come from `useModelInfo`
 * (`/api/show`), which is cached and shared with the model-detail panel.
 */
export const useSelectedModelCapabilities = (): SelectedModelCapabilities => {
  const {
    models,
    selectedModel,
    isSelectedModelLoading,
    selectedProviderId,
    canProbeSelectedProvider
  } = useProviderModels()
  const { modelInfo, loading } = useModelInfo(
    canProbeSelectedProvider ? selectedModel : "",
    selectedProviderId
  )
  const { getOverride, getProbe } = useModelCapabilityOverrides()

  if (!selectedModel) {
    return {
      capabilities: null,
      isResolving: isSelectedModelLoading,
      modelRef: null
    }
  }

  const providerId = selectedProviderId || DEFAULT_PROVIDER_ID
  const model = models.find(
    (m) =>
      m.name === selectedModel &&
      (m.providerId || DEFAULT_PROVIDER_ID) === providerId
  )
  const ollamaCapabilities = (modelInfo as { capabilities?: string[] } | null)
    ?.capabilities

  const capabilities = getModelCapabilities({
    providerId,
    ollamaCapabilities,
    lmStudioModelType: model?.capabilityHints?.modelType,
    capabilityTags: model?.capabilityHints?.capabilityTags,
    contextLength:
      reportedContextLengthFromModelInfo(modelInfo?.model_info) ??
      model?.capabilityHints?.contextLength,
    modalities: model?.capabilityHints?.modalities,
    outputModalities: model?.capabilityHints?.outputModalities,
    supportedParameters: model?.capabilityHints?.supportedParameters,
    override: getOverride(providerId, selectedModel),
    probed: getProbe(providerId, selectedModel)
  })

  // Only providers that self-report can transition from unknown → known, so a
  // pending fetch only matters for them. Others resolve immediately from
  // defaults/override and never "resolve" further.
  const canSelfReport =
    getProviderCapabilities(providerId)?.modelDetails === true
  const isResolving = canSelfReport && loading

  return {
    capabilities,
    isResolving,
    modelRef: { providerId, modelId: selectedModel }
  }
}
