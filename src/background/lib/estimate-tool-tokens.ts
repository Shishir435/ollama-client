import type {
  ModelsEstimateToolTokensRequest,
  ModelsEstimateToolTokensResult
} from "@ollama-client/contracts/model-rpc"
import { resolveRetrievalPolicy } from "@/application/context/retrieval-policy"
import { getSessionDisabledConnectorIds } from "@/background/lib/chat-prompt"
import { logger } from "@/lib/logger"
import { matchesToolPermissionIntent } from "@/lib/optional-permission-intent"
import { textTokens } from "@/lib/prompt-budget"
import { ProviderFactory } from "@/lib/providers/factory"
import { getResolvedModelConfig } from "@/lib/repositories/model-configs"
import { readSetting } from "@/lib/storage/setting-access"
import { SETTINGS } from "@/lib/storage/settings"
import { buildNonNativeToolPrompt } from "@/lib/tools/non-native/non-native-tool-protocol"
import {
  buildBrowserContextGuidance,
  buildToolSystemGuidance
} from "./build-tool-system-guidance"
import { resolveModelTools } from "./resolve-model-tools"

/**
 * Tokens the tool definitions add to a turn, resolved the way a send resolves
 * them and counted the way the packer counts them. Any failure is 0 so the
 * composer's meter degrades to its old estimate instead of breaking.
 *
 * Retrieval tools follow the chat's scope the way a send resolves it: its
 * knowledge switch, workspace, memory setting and the staged files.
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
    const { modelId, providerId, sessionId, files } = request
    const groundedOnlyMode =
      request.groundedOnlyMode ??
      Boolean(await readSetting(SETTINGS.GROUNDED_ONLY_MODE))
    const provider = await ProviderFactory.getProviderForModel(
      modelId,
      providerId
    )
    const [disabledConnectorIds, retrievalPolicy] = await Promise.all([
      getSessionDisabledConnectorIds(sessionId),
      resolveRetrievalPolicy({
        sessionId,
        memoryEnabled: true,
        groundedOnlyMode,
        files: files?.map((fileId) => ({
          text: "",
          metadata: { fileName: "", ...(fileId ? { fileId } : {}) }
        })),
        signal
      }).catch(() => undefined)
    ])
    const resolved = await resolveModelTools(
      modelId,
      providerId,
      provider,
      undefined,
      undefined,
      signal,
      retrievalPolicy,
      disabledConnectorIds,
      sessionId,
      true
    )
    const describedInPrompt = resolved?.mode === "non-native"
    const offered = resolved?.tools
    const tools = offered?.filter((tool) =>
      matchesToolPermissionIntent(tool.name, "")
    )
    const gated = offered?.filter((tool) => !tools?.includes(tool)) ?? []
    const nativeTools = describedInPrompt ? undefined : tools
    /**
     * The instructions that come with tools take room in the request too. A
     * model without tool calling gets the definitions as prompt text instead.
     */
    const toolTokens =
      textTokens(
        describedInPrompt
          ? buildNonNativeToolPrompt(tools ?? [])
          : JSON.stringify(tools ?? [])
      ) +
      textTokens(
        buildBrowserContextGuidance(tools) +
          buildToolSystemGuidance(nativeTools)
      )
    const params = await getResolvedModelConfig(modelId, providerId)
    const limit = provider.getOutputTokenLimit?.({
      model: modelId,
      messages: [],
      num_ctx: params.num_ctx,
      num_predict: params.num_predict,
      reasoningEffort: params.reasoning_effort,
      tools: nativeTools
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
