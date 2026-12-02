import { readChatContextSwitch } from "@/application/context/chat-context-switches"
import type { ToolSource } from "../types"
import { getWebSearchConfig } from "./config"
import { getWebSearchBackend } from "./registry"
import { runWebSearch, webSearchDefinition } from "./web-search-tool"

export const createWebSearchToolSource = (): ToolSource => ({
  id: "web-search",
  listTools: async () => {
    const config = await getWebSearchConfig()
    /**
     * Listed once it is configured. Whether a chat has it switched on is that
     * chat's own choice, which a listing has no chat to read: the turn's tool
     * resolution drops it for a chat that has it off, and a call refuses.
     */
    if (!config.enabled) return []
    // Native/automatic modes must not require a configured client backend just
    // to express intent. Automatic fallback validates only if it actually runs.
    if ((config.executionSource ?? "client") !== "client") {
      return [webSearchDefinition]
    }
    const backend = getWebSearchBackend(config.provider)
    if (!backend) return []
    if (!backend.validateConfig(config).ok) return []
    return [webSearchDefinition]
  },
  callTool: async (name, args, ctx) => {
    if (name !== webSearchDefinition.name) {
      return { content: `Unknown web tool: ${name}`, isError: true }
    }
    if (!(await readChatContextSwitch(ctx.sessionId, "web"))) {
      return {
        content: "Web search is switched off for this chat.",
        isError: true
      }
    }
    return runWebSearch(args, ctx)
  }
})
