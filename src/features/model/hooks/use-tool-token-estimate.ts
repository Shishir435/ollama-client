import { RpcMethod } from "@ollama-client/contracts/rpc"
import { useQuery } from "@tanstack/react-query"
import { queryKeys } from "@/lib/query-keys"
import { extensionRpcClient } from "@/protocol/extension-client"

/**
 * Tokens the tool definitions add to a turn, resolved in the worker. Undefined
 * until known, so the capacity meter keeps its old estimate while loading.
 * `scope` carries what changes the offered tools besides the model and chat.
 */
export const useToolTokenEstimate = (
  modelId: string | undefined,
  providerId: string | undefined,
  sessionId: string | undefined,
  scope: string
) =>
  useQuery({
    queryKey: queryKeys.model.toolTokens(
      modelId ?? "",
      providerId ?? "auto",
      sessionId ?? "none",
      scope
    ),
    queryFn: ({ signal }) =>
      extensionRpcClient.call(
        RpcMethod.ModelsEstimateToolTokens,
        { modelId: modelId ?? "", providerId, sessionId },
        { signal }
      ),
    enabled: !!modelId,
    staleTime: 30_000,
    retry: false
  }).data
