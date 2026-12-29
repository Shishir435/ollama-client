import type { BuildRagContextOptions } from "@/application/context/build-context"
import type { TurnSubmission } from "@/application/turns/turn-contract"
import { resolveSystemPrompt } from "@/background/lib/chat-prompt"
import { readCurrentPage } from "@/background/turns/open-page-context"
import { planPageSummary } from "@/lib/page-summary/summary-plan"
import {
  asksForCurrentPage,
  pageSummaryStyle
} from "@/lib/page-summary/summary-request"
import { resolveProviderNumCtx } from "@/lib/providers/effective-context"
import { ProviderFactory } from "@/lib/providers/factory"
import { getResolvedModelConfig } from "@/lib/repositories/model-configs"
import { saveTurnPage } from "@/lib/repositories/turn-runs"
import { workspaceFor } from "@/lib/workspaces/catalog"
import { isLocalModel } from "@/lib/workspaces/policy"

/** Plans how a page is summed up when the message asks for that and no more. */
export const withPageSummary = async (
  submission: TurnSubmission,
  options: BuildRagContextOptions
): Promise<BuildRagContextOptions> => {
  const { rawInput, files, signal } = options
  /** "Summarize this" beside a file or a picture may well mean that instead. */
  if (
    files?.length ||
    (submission.request.userMessage.images?.length &&
      !asksForCurrentPage(rawInput, false))
  )
    return options
  /** A retry keeps the pages it had, so it is not given others. */
  if (!options.hasTabContext) {
    const emptyChat = !options.messages.some(({ role }) => role !== "system")
    if (
      options.replayOfUserMessageId !== undefined ||
      !asksForCurrentPage(rawInput, emptyChat)
    )
      return options
    const page = await readCurrentPage(
      submission,
      submission.request.context.browserTabId,
      options
    )
    if (!page) return options
    await saveTurnPage(submission.id, page)
    options = {
      ...options,
      hasTabContext: true,
      tabDocuments: [page],
      contextText: page.content
    }
  }
  const style = pageSummaryStyle(rawInput, true)
  if (!style || !options.tabDocuments.length) return options

  const context = submission.request.context
  const model =
    context.customModel ||
    context.selectedModelRef?.modelId ||
    context.selectedModel
  const provider = await ProviderFactory.getProviderForModel(
    model,
    submission.providerId
  )
  const modelParams = await getResolvedModelConfig(model, submission.providerId)
  const [windowTokens, systemPrompt] = await Promise.all([
    resolveProviderNumCtx(provider, model, modelParams.num_ctx, {
      signal,
      hint: options.contextLengthHint
    }),
    resolveSystemPrompt(
      submission.sessionId,
      modelParams,
      await workspaceFor(submission.sessionId)
    )
  ])
  return {
    ...options,
    pageSummary: planPageSummary({
      documents: options.tabDocuments,
      request: rawInput,
      style,
      windowTokens,
      systemPrompt,
      local: isLocalModel(provider.config, model)
    })
  }
}
