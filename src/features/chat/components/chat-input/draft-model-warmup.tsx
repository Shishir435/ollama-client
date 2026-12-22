import { RpcMethod } from "@ollama-client/contracts/rpc"
import { memo, useEffect } from "react"
import { useChatInputStore } from "@/features/chat/stores/chat-input-store"
import { useLoadStream } from "@/features/chat/stores/load-stream-store"
import { useSelectedModelCapabilities } from "@/features/model/hooks/use-selected-model-capabilities"
import { logger } from "@/lib/logger"
import { extensionRpcClient } from "@/protocol/extension-client"

/**
 * Loads the chosen local model while the user is still typing.
 *
 * Loading takes seconds and used to start only on send. The first typed
 * character starts it instead: opening the panel is not yet a reason to fill
 * the user's memory with a model. The background decides whether the model is
 * local and whether it was loaded recently.
 */
export const DraftModelWarmup = memo(function DraftModelWarmup() {
  const drafting = useChatInputStore((state) => state.input.trim().length > 0)
  const { isLoading } = useLoadStream()
  const { modelRef } = useSelectedModelCapabilities()
  const model = modelRef?.modelId
  const providerId = modelRef?.providerId
  const wanted = drafting && !isLoading

  useEffect(() => {
    if (!wanted || !model || !providerId) return
    extensionRpcClient
      .call(RpcMethod.ModelsWarmup, { model, providerId, reason: "draft" })
      .catch((error) => {
        logger.debug("Draft warmup failed", "DraftModelWarmup", { error })
      })
  }, [wanted, model, providerId])

  return null
})
