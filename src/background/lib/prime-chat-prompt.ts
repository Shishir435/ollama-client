import type {
  ModelsPrimePromptRequest,
  ModelsPrimePromptResult
} from "@ollama-client/contracts/model-rpc"
import { resolveRetrievalPolicy } from "@/application/context/retrieval-policy"
import {
  buildChatRequest,
  getSessionDisabledConnectorIds,
  injectSystemMessage,
  promptHistory,
  replayTabNotes,
  resolveSystemPrompt,
  tabNoteReaderFor,
  toolGuidance
} from "@/background/lib/chat-prompt"
import { isImageOnlyModel } from "@/background/lib/image-only-model"
import { packProviderRequest } from "@/background/lib/request-budget"
import {
  resolveModelCapabilities,
  resolveModelTools
} from "@/background/lib/resolve-model-tools"
import { withNonNativeToolPrompt } from "@/background/lib/stream-chat-with-non-native-tools"
import { estimateTokens } from "@/lib/embeddings/chunker"
import { isImageFile } from "@/lib/image-utils"
import { logger } from "@/lib/logger"
import { contextLengthHint } from "@/lib/providers/capabilities"
import { resolveProviderNumCtx } from "@/lib/providers/effective-context"
import { ProviderFactory } from "@/lib/providers/factory"
import { parseKeepAliveMs } from "@/lib/providers/model-rpc-service"
import { assertProviderEnabled } from "@/lib/providers/provider-policy"
import {
  getFileMetadataByMessageIds,
  getMessagesByIds
} from "@/lib/repositories/chat-history"
import { getResolvedModelConfig } from "@/lib/repositories/model-configs"
import { readSetting } from "@/lib/storage/setting-access"
import { SETTINGS } from "@/lib/storage/settings"
import { workspaceFor } from "@/lib/workspaces/catalog"
import { isLocalModel } from "@/lib/workspaces/policy"
import type { ChatMessage } from "@/types"

/**
 * Ollama forgets a model after five idle minutes unless told otherwise, and
 * what it read with it. A draft open longer than this is read again.
 */
const PRIMED_FOR_MS = 4 * 60_000

/**
 * A page this short goes into every prompt whole. A longer one sends passages
 * picked for the question, which is not known yet. Kept under the smallest
 * allowance in the query classifier, since overlapping passages add a little.
 */
const WHOLE_PAGE_TOKENS = 1300

let running: AbortController | undefined
let primed: { key: string; at: number } | undefined

/** A real request is about to use the model, or the draft it was for is gone. */
export const stopPriming = (): void => {
  running?.abort()
  running = undefined
  primed = undefined
}

/**
 * The saved messages the panel shows, up to the first with a picture: a
 * picture is costly to read, and everything before it is still a true start.
 */
const readHistory = async (ids: number[]): Promise<ChatMessage[]> => {
  if (!ids.length) return []
  const [rows, files] = await Promise.all([
    getMessagesByIds(ids),
    getFileMetadataByMessageIds(ids)
  ])
  const byId = new Map(rows.map((row) => [row.id, row]))
  const pictured = new Set(
    files.filter(isImageFile).map((file) => file.messageId)
  )
  const history: ChatMessage[] = []
  for (const id of ids) {
    const row = byId.get(id)
    if (!row || pictured.has(id)) break
    if (!row.metrics?.permissionNotice) history.push(row)
  }
  return history
}

/** Stands where the question will be, and is cut off again. */
const QUESTION = "What is this?"

/** What a question about these pages starts with, when that is already certain. */
const pageStart = async (
  request: ModelsPrimePromptRequest,
  policy: Awaited<ReturnType<typeof resolveRetrievalPolicy>>,
  signal: AbortSignal
): Promise<string | undefined> => {
  const { page } = request
  if (!page?.documents.length || policy.knowledgeSetId) return undefined
  const tokens = page.documents.reduce(
    (sum, document) => sum + estimateTokens(document.content),
    0
  )
  if (tokens > WHOLE_PAGE_TOKENS) return undefined
  const { buildRagContext } =
    await import("@/application/context/build-context")
  const { contentWithRAG, promptContextStats } = await buildRagContext({
    rawInput: QUESTION,
    files: [],
    messages: [],
    hasTabContext: true,
    contextText: page.text,
    tabDocuments: page.documents,
    groundedOnlyMode: request.groundedOnlyMode,
    memoryEnabled: false,
    maxTabContextChars: page.maxTabContextChars,
    maxRagContextChars: page.maxRagContextChars,
    selectedModel: request.modelId,
    selectedModelRef: null,
    retrievalPolicy: { ...policy, memoryEnabled: false },
    retrievalToolsActive: true,
    signal
  })
  return promptContextStats.tabContextLength > 0 &&
    contentWithRAG.endsWith(QUESTION)
    ? contentWithRAG.slice(0, -QUESTION.length)
    : undefined
}

const prime = async (
  request: ModelsPrimePromptRequest,
  signal: AbortSignal
): Promise<boolean> => {
  const { modelId: model, providerId, sessionId } = request
  const provider = await ProviderFactory.getProviderForModel(model, providerId)
  assertProviderEnabled(provider, model)
  /**
   * Only a server known to load models itself, on this computer. A local
   * address alone can be a proxy that bills a cloud account for each request.
   */
  if (
    !provider.modelLifecycle?.warmModel ||
    !isLocalModel(provider.config, model)
  )
    return false
  const modelParams = await getResolvedModelConfig(model, providerId)
  if (parseKeepAliveMs(modelParams.keep_alive) === 0) return false

  const [workspace, resolvedCapabilities, history] = await Promise.all([
    workspaceFor(sessionId),
    resolveModelCapabilities(model, providerId, provider, signal),
    readHistory(request.messageIds)
  ])
  const { capabilities, states } = resolvedCapabilities
  if (isImageOnlyModel(capabilities, states)) return false

  const [systemPrompt, policy, disabledConnectorIds] = await Promise.all([
    resolveSystemPrompt(sessionId, modelParams, workspace),
    resolveRetrievalPolicy({
      sessionId,
      memoryEnabled: await readSetting(SETTINGS.MEMORY_ENABLED),
      groundedOnlyMode: request.groundedOnlyMode,
      messages: history,
      signal
    }),
    getSessionDisabledConnectorIds(sessionId)
  ])
  const resolvedTools = await resolveModelTools(
    model,
    providerId,
    provider,
    undefined,
    resolvedCapabilities,
    signal,
    policy,
    disabledConnectorIds,
    sessionId
  )

  const messages = promptHistory(history)
  if (messages.at(-1)?.role !== "user") {
    const wholeHistory = history.length === request.messageIds.length
    messages.push({
      role: "user",
      /** Without a page, any text: only what comes before it is reused. */
      content:
        (wholeHistory && (await pageStart(request, policy, signal))) || "."
    })
  }
  const reader = tabNoteReaderFor(resolvedTools, sessionId, provider, model)
  if (reader) await replayTabNotes(messages, reader)
  injectSystemMessage(messages, systemPrompt, toolGuidance(resolvedTools), "")

  const contextWindowTokens = await resolveProviderNumCtx(
    provider,
    model,
    modelParams.num_ctx,
    { signal, hint: contextLengthHint(capabilities) }
  )
  const chatRequest = buildChatRequest(
    model,
    resolvedTools?.mode === "non-native"
      ? withNonNativeToolPrompt(messages, resolvedTools.tools)
      : messages,
    modelParams,
    contextWindowTokens,
    resolvedTools
  )
  packProviderRequest(provider, chatRequest, contextWindowTokens)
  signal.throwIfAborted()
  await provider.streamChat(
    /** One token, not zero: Ollama takes zero for no limit. */
    { ...chatRequest, num_predict: 1 },
    () => undefined,
    signal
  )
  return true
}

/**
 * Has a local model read the start of the next prompt while the user is still
 * typing: instructions, tools, earlier messages and a short attached page.
 * What the user is typing is never part of it.
 *
 * The answer to the one token asked for is dropped. The request is built by
 * the code a send uses, so the server recognizes it and starts from there.
 * Every failure is quiet: the send then reads the prompt itself, as before.
 */
export const primeChatPrompt = async (
  request: ModelsPrimePromptRequest,
  callerSignal: AbortSignal
): Promise<ModelsPrimePromptResult> => {
  const key = JSON.stringify(request)
  if (primed?.key === key && Date.now() - primed.at < PRIMED_FOR_MS)
    return { primed: false }
  stopPriming()
  const controller = new AbortController()
  running = controller
  const abort = () => controller.abort()
  if (callerSignal.aborted) abort()
  callerSignal.addEventListener("abort", abort, { once: true })
  try {
    const done = await prime(request, controller.signal)
    if (done && !controller.signal.aborted) primed = { key, at: Date.now() }
    return { primed: done }
  } catch (error) {
    logger.debug("Reading the prompt early failed", "primeChatPrompt", {
      error
    })
    return { primed: false }
  } finally {
    callerSignal.removeEventListener("abort", abort)
    if (running === controller) running = undefined
  }
}
