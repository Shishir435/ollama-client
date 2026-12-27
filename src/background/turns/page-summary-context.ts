import type { PageDocument } from "@ollama-client/contracts/context"
import { ACTIVITY_LABELS } from "@/application/context/activity-labels"
import type { BuildRagContextOptions } from "@/application/context/build-context"
import { readChatContextSwitch } from "@/application/context/chat-context-switches"
import type { TurnSubmission } from "@/application/turns/turn-contract"
import { resolveSystemPrompt } from "@/background/lib/chat-prompt"
import { browser } from "@/lib/browser-api"
import { classifyTabAccess } from "@/lib/browser-tab-access"
import { isAbortError } from "@/lib/error-utils"
import { logger } from "@/lib/logger"
import { identifyPage } from "@/lib/page-identity"
import { planPageSummary } from "@/lib/page-summary/summary-plan"
import {
  asksForCurrentPage,
  pageSummaryStyle
} from "@/lib/page-summary/summary-request"
import { resolveProviderNumCtx } from "@/lib/providers/effective-context"
import { ProviderFactory } from "@/lib/providers/factory"
import { getResolvedModelConfig } from "@/lib/repositories/model-configs"
import { saveTurnPage } from "@/lib/repositories/turn-runs"
import { readTabContent } from "@/lib/tools/internal/tab-utils"
import { workspaceFor } from "@/lib/workspaces/catalog"
import { isLocalModel } from "@/lib/workspaces/policy"

/**
 * The page beside the panel, for a message that names it and brought none.
 * Left to the model, only one that can call tools reads it, and it is handed
 * the first few thousand characters.
 */
const readCurrentPage = async (
  submission: TurnSubmission,
  { signal, onActivityEvent }: BuildRagContextOptions
): Promise<PageDocument | undefined> => {
  const tabId = submission.request.context.browserTabId
  if (
    tabId === undefined ||
    !(await readChatContextSwitch(submission.sessionId, "tabs"))
  )
    return undefined
  try {
    const tab = await browser.tabs.get(tabId)
    if (!tab.url || tab.incognito) return undefined
    if ((await classifyTabAccess(tab.url)) !== "ok") return undefined
    onActivityEvent?.([
      {
        id: "page-context",
        kind: "reading_page",
        label: ACTIVITY_LABELS.readingPage.text,
        labelKey: ACTIVITY_LABELS.readingPage.key,
        status: "running",
        startedAt: Date.now(),
        inputPreview: tab.title
      }
    ])
    const response = await readTabContent(tabId, { signal })
    signal?.throwIfAborted()
    const content = response.html?.trim()
    if (response.success === false || !content) return undefined
    /** The tab may have moved on while its page was read. */
    if ((await browser.tabs.get(tabId)).url !== tab.url) return undefined
    return {
      id: String(tabId),
      title: response.title?.trim() || tab.title || tab.url,
      content: response.html as string,
      capturedAt: Date.now(),
      page: await identifyPage(submission.sessionId, {
        url: tab.url,
        title: tab.title
      })
    }
  } catch (error) {
    if (signal?.aborted || isAbortError(error)) throw error
    logger.debug("The current page could not be read", "pageSummaryContext", {
      error
    })
    return undefined
  }
}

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
    const page = await readCurrentPage(submission, options)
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
