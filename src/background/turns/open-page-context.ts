import type { PageDocument } from "@ollama-client/contracts/context"
import { ACTIVITY_LABELS } from "@/application/context/activity-labels"
import type { BuildRagContextOptions } from "@/application/context/build-context"
import { readChatContextSwitch } from "@/application/context/chat-context-switches"
import { classifyQuery } from "@/application/context/rag/query-classifier"
import { hasOwnSources } from "@/application/context/retrieval-policy"
import type { TurnSubmission } from "@/application/turns/turn-contract"
import { isImageOnlyModel } from "@/background/lib/image-only-model"
import { resolveModelCapabilities } from "@/background/lib/resolve-model-tools"
import { browser } from "@/lib/browser-api"
import { classifyTabAccess, queryActiveTab } from "@/lib/browser-tab-access"
import { isAbortError } from "@/lib/error-utils"
import { logger } from "@/lib/logger"
import { readsOpenPage } from "@/lib/open-page"
import { identifyPage } from "@/lib/page-identity"
import { namesCurrentPage } from "@/lib/page-summary/summary-request"
import { ProviderFactory } from "@/lib/providers/factory"
import { readTabContent } from "@/lib/tools/internal/tab-utils"
import { workspaceFor } from "@/lib/workspaces/catalog"

/**
 * The page beside the panel, for a message that names it and brought none.
 * Left to the model, only one that can call tools reads it, and it is handed
 * the first few thousand characters.
 */
export const readCurrentPage = async (
  submission: Pick<TurnSubmission, "sessionId">,
  tabId: number | undefined,
  { signal, onActivityEvent }: BuildRagContextOptions,
  /** Take the page as it stands instead of scrolling it to load the rest. */
  asShown = false
): Promise<PageDocument | undefined> => {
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
    const response = await readTabContent(tabId, { signal, asShown })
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
    logger.debug("The current page could not be read", "openPageContext", {
      error
    })
    return undefined
  }
}

/**
 * Brings the page open beside the chat to a model that cannot ask for it.
 *
 * Not when the message or the chat brings something of its own to answer from:
 * a page, a picture, a file or a knowledge set. Greetings bring nothing.
 */
export const withOpenPage = async (
  submission: TurnSubmission,
  options: BuildRagContextOptions
): Promise<BuildRagContextOptions> => {
  const { retrievalPolicy, rawInput, signal } = options
  if (
    options.hasTabContext ||
    options.files?.length ||
    hasOwnSources(retrievalPolicy) ||
    submission.request.userMessage.images?.length ||
    !rawInput.trim() ||
    classifyQuery(rawInput).suggestedTopK === 0
  )
    return options
  if ((await workspaceFor(submission.sessionId))?.localOnly) return options

  const context = submission.request.context
  const model =
    context.customModel ||
    context.selectedModelRef?.modelId ||
    context.selectedModel
  try {
    const provider = await ProviderFactory.getProviderForModel(
      model,
      submission.providerId
    )
    const { capabilities, states } = await resolveModelCapabilities(
      model,
      submission.providerId,
      provider,
      signal
    )
    if (
      isImageOnlyModel(capabilities, states) ||
      !(await readsOpenPage(provider.config, model, capabilities.toolCalling))
    )
      return options

    const openPage = await readCurrentPage(
      submission,
      /** A panel does not name its tab when it asks for an answer again. */
      context.browserTabId ?? (await queryActiveTab())?.id,
      options,
      !namesCurrentPage(rawInput)
    )
    return openPage ? { ...options, openPage } : options
  } catch (error) {
    if (signal?.aborted || isAbortError(error)) throw error
    /** The question is still worth asking, and its own request says what broke. */
    logger.debug("The open page was left out", "openPageContext", { error })
    return options
  }
}
