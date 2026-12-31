import type { ContextReceipt } from "@ollama-client/contracts/turns"
import type { BuildRagContextOptions } from "@/application/context/build-context"
import { readChatContextSwitch } from "@/application/context/chat-context-switches"
import { restoreReplayContext } from "@/application/context/context-replay"
import { ContextService } from "@/application/context/context-service"
import { resolveRetrievalPolicy } from "@/application/context/retrieval-policy"
import type { TurnSubmission } from "@/application/turns/turn-contract"
import { TurnService } from "@/application/turns/turn-service"
import { resolveRetrievalToolsActive } from "@/background/handlers/handle-build-context"
import { setAbortController } from "@/background/lib/abort-controller-registry"
import { resolveContextTokenLimit } from "@/background/lib/context-token-limit"
import { resolveContextLengthHint } from "@/background/lib/resolve-model-tools"
import { withOpenPage } from "@/background/turns/open-page-context"
import { withPageSummary } from "@/background/turns/page-summary-context"
import { makeGenerationOwner } from "@/background/turns/turn-generation"
import { ProviderFactory } from "@/lib/providers/factory"
import { createTurnRun, updateTurnRun } from "@/lib/repositories/turn-runs"
import { workspaceFor } from "@/lib/workspaces/catalog"
import { isLocalModel } from "@/lib/workspaces/policy"

/**
 * Bind the environment-independent turn runtime to this extension's adapters.
 *
 * Kept apart from the composition entry so the recovery coordinator can build a
 * service without importing the module that re-exports it — the cycle that a
 * single hub file made unavoidable.
 */
export const createTurnService = (): TurnService =>
  new TurnService(
    { create: createTurnRun, update: updateTurnRun },
    new ContextService(),
    makeGenerationOwner()
  )

/** Everything a turn's context build needs that only the background knows. */
export const prepareTurnContext = async (
  submission: TurnSubmission & { contextReceipt?: ContextReceipt },
  options: BuildRagContextOptions
): Promise<BuildRagContextOptions> =>
  withOpenPage(
    submission,
    await withPageSummary(
      submission,
      await withRetrievalToolState(submission, options)
    )
  )

/**
 * Decide whether retrieval tools are live for this turn's model.
 *
 * Resolved per attempt rather than persisted with the submission: a resumed
 * turn should honor the tool support the model has now, not the answer cached
 * when it was first submitted.
 */
export const withRetrievalToolState = async (
  submission: TurnSubmission & { contextReceipt?: ContextReceipt },
  options: BuildRagContextOptions
): Promise<BuildRagContextOptions> => {
  const signal = contextAbortSignal(submission.id)
  options = await restoreReplayContext(
    { ...options, signal },
    submission.sessionId
  )
  /**
   * The chat's Page switch is read here, where the background owns the turn,
   * so page text a panel still held after the switch went off never reaches
   * the model.
   */
  if (!(await readChatContextSwitch(submission.sessionId, "tabs"))) {
    options = {
      ...options,
      hasTabContext: false,
      contextText: "",
      tabDocuments: []
    }
  }
  const context = submission.request.context
  const storedPolicy =
    submission.contextReceipt?.selection?.policy ?? options.retrievalPolicy
  /** A policy stored before policies named their chat is bound to this one. */
  const retrievalPolicy = storedPolicy
    ? { sessionId: submission.sessionId, ...storedPolicy }
    : await resolveRetrievalPolicy({
        ...options,
        sessionId: submission.sessionId,
        signal
      })
  const model =
    context.customModel ||
    context.selectedModelRef?.modelId ||
    context.selectedModel
  const workspace = await workspaceFor(submission.sessionId)
  if (workspace?.localOnly) {
    const provider = await ProviderFactory.getProviderForModel(
      model,
      submission.providerId
    )
    if (!isLocalModel(provider.config, model))
      throw new Error("Choose a local model for this workspace.")
    return {
      ...options,
      signal,
      retrievalPolicy: {
        ...retrievalPolicy,
        memoryEnabled: false,
        ragEnabled: false,
        fileIds: []
      },
      retrievalToolsActive: false
    }
  }
  const [retrievalToolsActive, contextLengthHint] = await Promise.all([
    resolveRetrievalToolsActive(
      model,
      submission.providerId,
      context.rawInput,
      signal,
      retrievalPolicy
    ),
    resolveContextLengthHint(model, submission.providerId, signal)
  ])
  const maxContextTokens = await resolveContextTokenLimit({
    model,
    providerId: submission.providerId,
    messages: options.messages,
    hint: contextLengthHint,
    signal
  })
  return {
    ...options,
    retrievalPolicy,
    retrievalToolsActive,
    signal,
    ...(contextLengthHint ? { contextLengthHint } : {}),
    ...(maxContextTokens === undefined ? {} : { maxContextTokens })
  }
}

/**
 * The signal a stop reaches this turn's context build through.
 *
 * Registered under the turn id, which is the key the stop path already aborts
 * for generation, so the same "stop" the user pressed covers both phases.
 * Until now nothing was registered under that key while context was building:
 * the abort found no controller, and the build ran to completion against a
 * possibly-metered embedding endpoint before the next status transition
 * refused generation. The entry is replaced by generation's own controller
 * when it starts, so nothing accumulates per turn.
 */
const contextAbortSignal = (turnId: string): AbortSignal => {
  const controller = new AbortController()
  setAbortController(turnId, controller)
  return controller.signal
}
