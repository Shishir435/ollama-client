import { providerEndpointScope } from "@/lib/providers/base-url"
import { isOllamaCloudModel } from "@/lib/providers/provider-errors"
import type { ProviderConfig } from "@/lib/providers/types"
import { getToolFamily } from "@/lib/tools/tool-families"
import type { ToolDefinition } from "@/lib/tools/types"
import type { Workspace } from "./catalog"

const isCloudModel = (model: string) =>
  isOllamaCloudModel(model) || /(?:-cloud|:cloud)(?::|$)/i.test(model.trim())

export const isLocalModel = (
  provider: Pick<ProviderConfig, "id" | "baseUrl">,
  model: string
) => providerEndpointScope(provider) === "loopback" && !isCloudModel(model)

/** A model on this computer or on another one in the user's own network. */
export const isOwnNetworkModel = (
  provider: Pick<ProviderConfig, "id" | "baseUrl">,
  model: string
) =>
  ["loopback", "local-network"].includes(providerEndpointScope(provider)) &&
  !isCloudModel(model)

export const workspaceAllowsTool = (
  workspace: Workspace | undefined,
  tool: ToolDefinition
) =>
  !workspace ||
  (!workspace.localOnly &&
    !workspace.disabledTools.includes(getToolFamily(tool)) &&
    !(
      tool.connectorId &&
      workspace.disabledConnectors.includes(tool.connectorId)
    ))
