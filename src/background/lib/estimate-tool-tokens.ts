import type {
  ModelsEstimateToolTokensRequest,
  ModelsEstimateToolTokensResult
} from "@ollama-client/contracts/model-rpc"
import { getSessionDisabledConnectorIds } from "@/background/handlers/handle-chat-with-model"
import { logger } from "@/lib/logger"
import { textTokens } from "@/lib/prompt-budget"
import { ProviderFactory } from "@/lib/providers/factory"
import { getResolvedModelConfig } from "@/lib/repositories/model-configs"
import { resolveModelTools } from "./resolve-model-tools"

/**
 * Tokens the tool definitions add to a turn, resolved the way a send resolves
 * them and counted the way the packer counts them. Any failure is 0 so the
 * composer's meter degrades to its old estimate instead of breaking.
 */
export const estimateToolTokens = async (
  request: ModelsEstimateToolTokensRequest,
  signal?: AbortSignal
): Promise<ModelsEstimateToolTokensResult> => {
  try {
    const { modelId, providerId, sessionId } = request
    const provider = await ProviderFactory.getProviderForModel(
      modelId,
      providerId
    )
    const disabledConnectorIds = await getSessionDisabledConnectorIds(sessionId)
    const resolved = await resolveModelTools(
      modelId,
      providerId,
      provider,
      undefined,
      undefined,
      signal,
      undefined,
      disabledConnectorIds,
      sessionId
    )
    const tools =
      resolved && resolved.mode !== "non-native" ? resolved.tools : undefined
    const toolTokens = textTokens(JSON.stringify(tools ?? []))
    const params = await getResolvedModelConfig(modelId, providerId)
    const limit = provider.getOutputTokenLimit?.({
      model: modelId,
      messages: [],
      num_predict: params.num_predict,
      reasoningEffort: params.reasoning_effort,
      tools
    })
    return {
      toolTokens,
      ...(limit && limit > 0 ? { outputReserve: Math.floor(limit) } : {})
    }
  } catch (error) {
    logger.debug("Tool token estimate failed", "estimateToolTokens", { error })
    return { toolTokens: 0 }
  }
}
