import { RpcMethod } from "@ollama-client/contracts/rpc"
import { useQuery } from "@tanstack/react-query"
import { contextSwitchesSaved } from "@/features/chat/hooks/use-chat-context-switch"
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
  scope: string,
  retrieval: {
    /** Staged files by index id, empty while a file is not indexed. */
    files?: string[]
    /** Grounded mode after the selected pages' site rules. */
    groundedOnlyMode?: boolean
    /** The workspace a chat not created yet will join. */
    workspaceId?: string
  } = {}
) =>
  useQuery({
    queryKey: queryKeys.model.toolTokens(
      modelId ?? "",
      providerId ?? "auto",
      sessionId ?? "none",
      JSON.stringify([scope, retrieval])
    ),
    /**
     * The worker reads the chat's saved switches, so a switch clicked just now
     * must be saved first or its old value is cached under the new key.
     */
    queryFn: async ({ signal }) => {
      await contextSwitchesSaved()
      return extensionRpcClient.call(
        RpcMethod.ModelsEstimateToolTokens,
        {
          modelId: modelId ?? "",
          providerId,
          sessionId,
          ...(retrieval.files?.length ? { files: retrieval.files } : {}),
          ...(retrieval.groundedOnlyMode !== undefined
            ? { groundedOnlyMode: retrieval.groundedOnlyMode }
            : {}),
          ...(retrieval.workspaceId
            ? { workspaceId: retrieval.workspaceId }
            : {})
        },
        { signal }
      )
    },
    enabled: !!modelId,
    staleTime: 30_000,
    retry: false
  }).data
