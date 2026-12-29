import { useEffect, useState } from "react"
import { useProviderModels } from "@/features/model/hooks/use-provider-models"
import { useSelectedModelCapabilities } from "@/features/model/hooks/use-selected-model-capabilities"
import { useWorkspace } from "@/features/workspaces/store"
import { logger } from "@/lib/logger"
import { readsOpenPage } from "@/lib/open-page"
import { subscribeModelPreferences } from "@/lib/repositories/model-preferences"

/** Whether a question to the chosen model takes the page beside the panel along. */
export const useReadsOpenPage = (): boolean => {
  const { capabilities, isResolving, modelRef } = useSelectedModelCapabilities()
  const { selectedProviderBaseUrl, selectedProviderKnown } = useProviderModels()
  const workspace = useWorkspace()
  const providerId = modelRef?.providerId
  const modelId = modelRef?.modelId
  const ready =
    selectedProviderKnown &&
    !isResolving &&
    capabilities &&
    !workspace?.localOnly
  const toolCalling = capabilities?.toolCalling ?? false
  const key =
    ready && providerId && modelId
      ? `${providerId}::${selectedProviderBaseUrl}::${modelId}::${toolCalling}`
      : null
  /** Kept with what it was read for, so another model never shows this answer. */
  const [read, setRead] = useState<{ key: string; reads: boolean }>()

  useEffect(() => {
    if (!key || !providerId || !modelId) return
    let active = true
    const load = () => {
      void readsOpenPage(
        { id: providerId, baseUrl: selectedProviderBaseUrl },
        modelId,
        toolCalling
      )
        .then((reads) => {
          if (active) setRead({ key, reads })
        })
        .catch((error) => {
          logger.warn("Tool settings read failed", "useReadsOpenPage", {
            error
          })
        })
    }
    load()
    const unsubscribe = subscribeModelPreferences((kind) => {
      if (kind === "tools") load()
    })
    return () => {
      active = false
      unsubscribe()
    }
  }, [key, providerId, modelId, selectedProviderBaseUrl, toolCalling])

  return key !== null && read?.key === key && read.reads
}
