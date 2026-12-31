import type {
  ModelsPrimePromptRequest,
  ModelsPrimePromptResult
} from "@ollama-client/contracts/model-rpc"
import { PageSearchNeededError } from "@/application/context/context-contract"
import { resolveRetrievalPolicy } from "@/application/context/retrieval-policy"
import {
  buildChatRequest,
  getSessionDisabledConnectorIds,
  historyReaderFor,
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
import { hasSentContext, reuseSentContext } from "@/background/lib/sent-context"
import { withNonNativeToolPrompt } from "@/background/lib/stream-chat-with-non-native-tools"
import { estimateTokens } from "@/lib/embeddings/chunker"
import { isImageFile } from "@/lib/image-utils"
import { logger } from "@/lib/logger"
import { PRIMED_FOR_MS } from "@/lib/prompt-priming"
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
 * A page this short goes into every prompt whole. A longer one sends passages
 * picked for the question, which is not known yet. Kept under the smallest
 * allowance in the query classifier, since overlapping passages add a little.
 */
const WHOLE_PAGE_TOKENS = 1300

let running: AbortController | undefined
let answering = 0
let primed: { key: string; at: number } | undefined

/** Drops what is being read early, and what is known to have been read. */
export const stopPriming = (): void => {
  running?.abort()
  running = undefined
  primed = undefined
}

/**
 * Runs a real request with the model to itself. Another chat's draft must not
 * slow the answer down, or make the server load a second model beside it.
 */
export const whileAnswering = async <T>(
  answer: () => Promise<T>
): Promise<T> => {
  stopPriming()
  answering += 1
  try {
    return await answer()
  } finally {
    answering -= 1
  }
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

/**
 * The start is read twice, with two different letters where the question goes.
 * Ollama's own engine cannot step back inside a prompt for models with a
 * sliding window, such as Gemma. It resumes only at places it saved, and it
 * saves the place where a second prompt parts from an earlier one. After a
 * single read the send would start over. An engine that can step back reads
 * one token for the second.
 */
const STAND_INS = ["Q", "Z"]

/**
 * What a question about these pages starts with, when that is already certain.
 * It never is once something must be searched, the chat's earlier files too.
 */
const pageStart = async (
  request: ModelsPrimePromptRequest,
  policy: Awaited<ReturnType<typeof resolveRetrievalPolicy>>,
  signal: AbortSignal
): Promise<string | undefined> => {
  const { page } = request
  if (!page?.documents.length || policy.knowledgeSetId || policy.fileIds.length)
    return undefined
  const tokens = page.documents.reduce(
    (sum, document) => sum + estimateTokens(document.content),
    0
  )
  if (tokens > WHOLE_PAGE_TOKENS) return undefined
  const { buildRagContext } =
    await import("@/application/context/build-context")
  const built = await buildRagContext({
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
    wholePagesOnly: true,
    signal
  }).catch((error: unknown) => {
    if (error instanceof PageSearchNeededError) return undefined
    throw error
  })
  if (!built) return undefined
  const { contentWithRAG, promptContextStats } = built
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
  /** After an unanswered question the next message starts later than any stand-in. */
  const standIns = messages.at(-1)?.role === "user" ? [] : STAND_INS
  const wholeHistory = history.length === request.messageIds.length
  const start =
    (standIns.length &&
      wholeHistory &&
      (await pageStart(request, policy, signal))) ||
    ""
  const reader = historyReaderFor(sessionId, provider, model)
  /**
   * The next question may bring the page of an earlier one again, which cannot
   * be known here. Reading the history without it would throw away the reading
   * the send could have started from.
   */
  if (!start && reader && (await hasSentContext(reader, messages))) return false
  if (standIns.length) messages.push({ role: "user", content: start })
  const lead = reader ? await reuseSentContext(messages, reader, start) : start
  const tabNoteReader = tabNoteReaderFor(resolvedTools, reader)
  if (tabNoteReader) await replayTabNotes(messages, tabNoteReader)
  injectSystemMessage(messages, systemPrompt, toolGuidance(resolvedTools), "")

  const contextWindowTokens = await resolveProviderNumCtx(
    provider,
    model,
    modelParams.num_ctx,
    { signal, hint: contextLengthHint(capabilities) }
  )
  const read = async (prompt: ChatMessage[]) => {
    const chatRequest = buildChatRequest(
      model,
      resolvedTools?.mode === "non-native"
        ? withNonNativeToolPrompt(prompt, resolvedTools.tools)
        : prompt,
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
  }
  if (!standIns.length) await read(messages)
  for (const standIn of standIns)
    await read([
      ...messages.slice(0, -1),
      { role: "user", content: lead + standIn }
    ])
  return true
}

/**
 * Has a local model read the start of the next prompt while the user is still
 * typing: instructions, tools, earlier messages and a short attached page.
 * What the user is typing is never part of it.
 *
 * The answers, one token each, are dropped. The request is built by
 * the code a send uses, so the server recognizes it and starts from there.
 * Every failure is quiet: the send then reads the prompt itself, as before.
 */
export const primeChatPrompt = async (
  request: ModelsPrimePromptRequest,
  callerSignal: AbortSignal
): Promise<ModelsPrimePromptResult> => {
  if (answering > 0) return { primed: false }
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
