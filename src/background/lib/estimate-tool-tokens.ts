import type {
  ModelsEstimateToolTokensRequest,
  ModelsEstimateToolTokensResult
} from "@ollama-client/contracts/model-rpc"
import { getSessionDisabledConnectorIds } from "@/background/handlers/handle-chat-with-model"
import { logger } from "@/lib/logger"
import { matchesToolPermissionIntent } from "@/lib/optional-permission-intent"
import { textTokens } from "@/lib/prompt-budget"
import { ProviderFactory } from "@/lib/providers/factory"
import { getResolvedModelConfig } from "@/lib/repositories/model-configs"
import { resolveModelTools } from "./resolve-model-tools"

/**
 * Tokens the tool definitions add to a turn, resolved the way a send resolves
 * them and counted the way the packer counts them. Any failure is 0 so the
 * composer's meter degrades to its old estimate instead of breaking.
 *
 * Browser-data tools join a send only when the draft asks for them, so they
 * are priced one by one in `intentToolTokens`; the composer adds those its
 * draft matches without asking the worker again on every keystroke.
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
      sessionId,
      true
    )
    const offered =
      resolved && resolved.mode !== "non-native" ? resolved.tools : undefined
    const tools = offered?.filter((tool) =>
      matchesToolPermissionIntent(tool.name, "")
    )
    const gated = offered?.filter((tool) => !tools?.includes(tool)) ?? []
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
      ...(limit && limit > 0 ? { outputReserve: Math.floor(limit) } : {}),
      ...(gated.length
        ? {
            intentToolTokens: Object.fromEntries(
              gated.map((tool) => [
                tool.name,
                textTokens(JSON.stringify(tool)) + 1
              ])
            )
          }
        : {})
    }
  } catch (error) {
    logger.debug("Tool token estimate failed", "estimateToolTokens", { error })
    return { toolTokens: 0 }
  }
}
