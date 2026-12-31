import {
  buildBrowserContextGuidance,
  buildToolSystemGuidance,
  offersTabTools
} from "@/background/lib/build-tool-system-guidance"
import {
  replayableHistory,
  withoutAgentResults
} from "@/background/lib/conversation-history"
import type { ResolvedModelTools } from "@/background/lib/resolve-model-tools"
import {
  recallTabNotes,
  type TabNoteReader
} from "@/background/lib/turn-tab-notes"
import { logger } from "@/lib/logger"
import { requestSeed } from "@/lib/model-config-utils"
import type { ChatRequest, LLMProvider } from "@/lib/providers/types"
import {
  getDisabledConnectorIds,
  getSession
} from "@/lib/repositories/chat-history"
import type { getResolvedModelConfig } from "@/lib/repositories/model-configs"
import { workspaceFor } from "@/lib/workspaces/catalog"
import { isLocalModel } from "@/lib/workspaces/policy"
import type { ChatMessage } from "@/types"

/**
 * The parts of a chat prompt that every request to a model must agree on.
 *
 * A local model reuses its reading of a prompt up to the first byte that
 * differs. A send and the early read done while the user types both build
 * their prompt here, so what was read early is what the send starts with.
 */

const getSessionSystemPrompt = async (
  sessionId?: string
): Promise<string | undefined> => {
  if (!sessionId) return undefined
  try {
    const session = await getSession(sessionId)
    return session?.systemPrompt?.trim() || undefined
  } catch (error) {
    logger.debug("Failed to read per-chat system prompt", "chatPrompt", {
      error
    })
    return undefined
  }
}

/**
 * The connectors this chat switched off, read from the stored session. The
 * request never carries it: the background owns the choice, so a stale or
 * forged panel cannot widen what a turn may call. An unreadable choice fails
 * closed: every connector is off for the turn.
 */
export const getSessionDisabledConnectorIds = async (
  sessionId?: string
): Promise<readonly string[]> => {
  if (!sessionId) return []
  try {
    return await getDisabledConnectorIds(sessionId)
  } catch (error) {
    logger.warn(
      "Failed to read per-chat connector selection; connectors are off for this turn",
      "chatPrompt",
      { error }
    )
    const { getToolRegistry } = await import("@/lib/tools")
    return (await getToolRegistry().listDefinitions()).flatMap(
      (definition) => definition.connectorId ?? []
    )
  }
}

type ModelParams = Awaited<ReturnType<typeof getResolvedModelConfig>>

export const resolveSystemPrompt = async (
  sessionId: string | undefined,
  modelParams: ModelParams,
  workspace: Awaited<ReturnType<typeof workspaceFor>>
): Promise<string> =>
  [
    (await getSessionSystemPrompt(sessionId)) ||
      modelParams.system ||
      "You are a helpful AI assistant.",
    workspace?.instructions
  ]
    .filter(Boolean)
    .join("\n\n")

/** Saved messages as a model is shown them. */
export const promptHistory = (messages: ChatMessage[]): ChatMessage[] =>
  replayableHistory(withoutAgentResults(messages))

/**
 * Both native modes send tool definitions; they differ only in the role a
 * result returns under. Checking for `native` alone left a model probed
 * as `native-user-results` offered no tools at all.
 */
export const nativeToolsOf = (
  resolvedTools: ResolvedModelTools | null | undefined
): ResolvedModelTools["tools"] | undefined =>
  resolvedTools && resolvedTools.mode !== "non-native"
    ? resolvedTools.tools
    : undefined

export const toolGuidance = (
  resolvedTools: ResolvedModelTools | null | undefined
): string =>
  buildBrowserContextGuidance(resolvedTools?.tools) +
  buildToolSystemGuidance(nativeToolsOf(resolvedTools))

const runtimeContextBlock = (context: string): string =>
  `<runtime_context>${context}\n</runtime_context>`

const withRuntimeContext = (
  message: ChatMessage,
  context: string
): ChatMessage => ({
  ...message,
  content: `${message.content}\n\n${runtimeContextBlock(context)}`
})

/**
 * `guidance` is the same every turn and joins the system prompt.
 * `turnContext` belongs to this turn and rides on its user message, so a local
 * model can reuse everything before it.
 */
export const injectSystemMessage = (
  messages: ChatMessage[],
  systemPrompt: string,
  guidance: string,
  turnContext: string
): void => {
  const systemIndex = messages.findIndex((message) => message.role === "system")
  if (systemIndex === -1) {
    messages.unshift({ role: "system", content: systemPrompt + guidance })
  } else if (guidance) {
    messages[systemIndex] = {
      ...messages[systemIndex],
      content: messages[systemIndex].content + guidance
    }
  }
  if (!turnContext) return
  let userIndex = messages.length - 1
  while (userIndex >= 0 && messages[userIndex].role !== "user") userIndex -= 1
  if (userIndex >= 0) {
    messages[userIndex] = withRuntimeContext(messages[userIndex], turnContext)
    return
  }
  /**
   * With no user turn to carry it, the context becomes its own trailing
   * system message: the leading system prompt stays byte-stable for caching,
   * and no user turn is fabricated to change the roles.
   */
  messages.push({ role: "system", content: runtimeContextBlock(turnContext) })
}

/** Who may read back what earlier turns were sent with: only a local model that was sent it. */
export const historyReaderFor = (
  sessionId: string | undefined,
  provider: Pick<LLMProvider, "id" | "config">,
  model: string
): TabNoteReader | undefined =>
  sessionId && isLocalModel(provider.config, model)
    ? { sessionId, providerId: provider.id, model }
    : undefined

/** The same for tab lines, which only a model with tab tools gets. */
export const tabNoteReaderFor = (
  resolvedTools: ResolvedModelTools | null | undefined,
  reader: TabNoteReader | undefined
): TabNoteReader | undefined =>
  offersTabTools(resolvedTools?.tools) ? reader : undefined

/**
 * Puts back the tab line earlier questions were sent with, for the local model
 * that read them.
 */
export const replayTabNotes = async (
  messages: ChatMessage[],
  reader: TabNoteReader
): Promise<void> => {
  const noteFor = await recallTabNotes(reader)
  let current = messages.length - 1
  while (current >= 0 && messages[current].role !== "user") current -= 1
  messages.forEach((message, index) => {
    if (message.role !== "user" || message.id === undefined) return
    if (index === current) return
    const note = noteFor(message.id)
    if (note) messages[index] = withRuntimeContext(message, note)
  })
}

export const buildChatRequest = (
  model: string,
  messages: ChatMessage[],
  modelParams: ModelParams,
  contextWindowTokens: number,
  resolvedTools: ResolvedModelTools | null | undefined
): ChatRequest => ({
  model,
  messages,
  temperature: modelParams.temperature,
  top_p: modelParams.top_p,
  top_k: modelParams.top_k,
  repeat_penalty: modelParams.repeat_penalty,
  repeat_last_n: modelParams.repeat_last_n,
  seed: requestSeed(modelParams.seed),
  num_ctx: contextWindowTokens,
  num_predict: modelParams.num_predict,
  min_p: modelParams.min_p,
  stop: modelParams.stop,
  num_thread: modelParams.num_thread,
  num_gpu: modelParams.num_gpu,
  num_batch: modelParams.num_batch,
  keep_alive: modelParams.keep_alive,
  reasoningEffort: modelParams.reasoning_effort,
  tools: nativeToolsOf(resolvedTools)
})
