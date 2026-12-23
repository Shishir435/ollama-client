import { useState } from "react"
import { useTranslation } from "react-i18next"
import { ACTIVITY_LABELS } from "@/application/context/activity-labels"
import {
  capturePermissionResumeSnapshot,
  prepareTurnSubmission
} from "@/application/turns/prepare-turn-submission"
import type { DurableTurnStart } from "@/application/turns/turn-contract"
import {
  buildUserMessage,
  evaluateSendPreconditions,
  resolveTurnModel,
  type TurnToast
} from "@/features/chat/hooks/turn-preparation"
import type { useChatConfig } from "@/features/chat/hooks/use-chat-config"
import type { ChatStreamClaim } from "@/features/chat/hooks/use-chat-stream"
import { findOptionalPermissionNotice } from "@/features/chat/lib/optional-permission-notice"
import { markPages } from "@/features/chat/lib/page-documents"
import { withSelectionContext } from "@/features/chat/lib/selection-context"
import {
  type StagedSummaryPage,
  summaryPageIssue
} from "@/features/chat/lib/summary-page"
import { chatInputStore } from "@/features/chat/stores/chat-input-store"
import { loadStreamStore } from "@/features/chat/stores/load-stream-store"
import { selectionContextStore } from "@/features/chat/stores/selection-context-store"
import { hydrateMessageImages } from "@/features/sessions/lib/image-bytes"
import { chatSessionStore } from "@/features/sessions/stores/chat-session-store"
import { capturedTabUrl } from "@/features/tabs/hooks/use-tab-contents"
import { useWorkspace, useWorkspaceStore } from "@/features/workspaces/store"
import { browser } from "@/lib/browser-api"
import { queryCurrentPageTab } from "@/lib/current-page"
import type { ProcessedFile } from "@/lib/file-processors/types"
import { logger } from "@/lib/logger"
import {
  getPerSiteProfileSettings,
  getMatchingPerSiteProfile
} from "@/lib/per-site-profiles"
import { ProviderFactory } from "@/lib/providers/factory"
import { createTurnId } from "@/lib/temporary-chat"
import { isLocalModel } from "@/lib/workspaces/policy"
import type { ActivityEvent, ChatMessage, ImageAttachment } from "@/types"

type ToastFn = (input: {
  variant?: "default" | "destructive"
  title: string
  description?: string
}) => void

interface UseChatTurnControllerOptions {
  config: ReturnType<typeof useChatConfig>
  input: string
  clearSentDraft: (
    sessionId: string,
    submitted: string,
    sentPage?: StagedSummaryPage
  ) => void
  selectedTabIds: string[]
  contextText: string | undefined
  tabDocuments: Array<{ id: string; title: string; content: string }>
  messages: ChatMessage[]
  setIsLoading: (value: boolean) => void
  setIsStreaming: (value: boolean) => void
  ensureSessionId: () => Promise<string | null>
  autoRenameSession: (sessionId: string, content: string) => Promise<void>
  addMessage: (sessionId: string, message: ChatMessage) => Promise<number>
  generateResponse: (
    customModel?: string,
    sessionId?: string,
    overrideMessages?: ChatMessage[],
    options?: {
      contextPrepared?: boolean
      durableTurn?: DurableTurnStart
      mode?: Exclude<import("@ollama-client/contracts/turns").TurnMode, "new">
      streamClaim?: ChatStreamClaim
    }
  ) => Promise<boolean>
  claimResponseStream: () => ChatStreamClaim | null
  claimChat: (
    claim: ChatStreamClaim,
    sessionId: string,
    shown: ChatMessage[]
  ) => Promise<boolean>
  releaseResponseStreamClaim: (claim: ChatStreamClaim) => void
  toast: ToastFn
}

const preparingActivity = (
  rawInput: string,
  files?: ProcessedFile[]
): ActivityEvent => ({
  id: "preparing-context",
  kind: "preparing_context",
  label: ACTIVITY_LABELS.preparingContext.text,
  labelKey: ACTIVITY_LABELS.preparingContext.key,
  status: "running",
  startedAt: Date.now(),
  inputPreview: rawInput || files?.[0]?.metadata.fileName
})

/** Resolve the page this chat is about before handing the turn to the worker. */
const panelTabId = async (): Promise<number | undefined> => {
  try {
    const tab = await queryCurrentPageTab()
    return typeof tab?.id === "number" ? tab.id : undefined
  } catch {
    return undefined
  }
}

export const useChatTurnController = ({
  config,
  input,
  clearSentDraft,
  selectedTabIds,
  contextText,
  tabDocuments,
  messages,
  setIsLoading,
  setIsStreaming,
  ensureSessionId,
  autoRenameSession,
  addMessage,
  generateResponse,
  claimResponseStream,
  claimChat,
  releaseResponseStreamClaim,
  toast
}: UseChatTurnControllerOptions) => {
  const [pendingActivityEvents, setPendingActivityEvents] = useState<
    ActivityEvent[]
  >([])
  const { t } = useTranslation()
  const workspace = useWorkspace()

  const showTurnToast = (turnToast: TurnToast) => {
    toast({
      ...(turnToast.variant ? { variant: turnToast.variant } : {}),
      title: t(turnToast.titleKey, turnToast.descriptionValues),
      ...(turnToast.descriptionKey
        ? {
            description: t(
              turnToast.descriptionKey,
              turnToast.descriptionValues
            )
          }
        : {})
    })
  }

  const releasePreparation = (
    streamClaim: ChatStreamClaim,
    stopStreaming = false
  ) => {
    setPendingActivityEvents([])
    setIsLoading(false)
    if (stopStreaming) setIsStreaming(false)
    releaseResponseStreamClaim(streamClaim)
  }

  const createSession = async (
    streamClaim: ChatStreamClaim
  ): Promise<string | null> => {
    try {
      const sessionId = await ensureSessionId()
      if (!sessionId) releasePreparation(streamClaim)
      return sessionId
    } catch (error) {
      logger.error("Failed to create chat session", "useChat", { error })
      releasePreparation(streamClaim)
      toast({
        variant: "destructive",
        title: t("chat.errors.chat_create_failed_title"),
        description: t("chat.errors.chat_create_failed_description")
      })
      return null
    }
  }

  const persistUserMessage = async ({
    sessionId,
    userMessage,
    streamClaim
  }: {
    sessionId: string
    userMessage: ChatMessage
    streamClaim: ChatStreamClaim
  }): Promise<number | null> => {
    try {
      return await addMessage(sessionId, userMessage)
    } catch (error) {
      logger.error("Failed to persist user message", "useChat", { error })
      releasePreparation(streamClaim)
      toast({
        variant: "destructive",
        title: t("chat.errors.message_save_failed_title"),
        description: t("chat.errors.message_save_failed_description")
      })
      return null
    }
  }

  const renameSession = async (sessionId: string, titleContent: string) => {
    try {
      await autoRenameSession(sessionId, titleContent)
    } catch (error) {
      logger.error("Failed to rename chat session", "useChat", { error })
    }
  }

  const persistPermissionNotice = async ({
    sessionId,
    resolvedModel,
    durableTurn,
    permissionNotice,
    streamClaim
  }: {
    sessionId: string
    resolvedModel: string
    durableTurn: DurableTurnStart
    permissionNotice: NonNullable<
      Awaited<ReturnType<typeof findOptionalPermissionNotice>>
    >
    streamClaim: ChatStreamClaim
  }): Promise<boolean> => {
    const feature = t(permissionNotice.labelKey)
    try {
      await addMessage(sessionId, {
        role: "assistant",
        content: t("chat.permissions.disabled_notice", { feature }),
        done: true,
        model: resolvedModel,
        metrics: {
          permissionNotice: {
            ...permissionNotice,
            resume: capturePermissionResumeSnapshot(durableTurn)
          }
        }
      })
      releasePreparation(streamClaim)
      return true
    } catch (error) {
      logger.error("Failed to persist permission notice", "useChat", { error })
      toast({
        variant: "destructive",
        title: t("chat.errors.message_save_failed_title"),
        description: t("chat.errors.message_save_failed_description")
      })
      releasePreparation(streamClaim)
      return false
    }
  }

  const submitResponse = async ({
    customModel,
    sessionId,
    conversationMessages,
    userMessage,
    durableTurn,
    streamClaim
  }: {
    customModel?: string
    sessionId: string
    conversationMessages: ChatMessage[]
    userMessage: ChatMessage
    durableTurn: DurableTurnStart
    streamClaim: ChatStreamClaim
  }): Promise<boolean> => {
    try {
      const submitted = await generateResponse(
        customModel,
        sessionId,
        [...conversationMessages, userMessage],
        { durableTurn, streamClaim }
      )
      if (submitted) {
        setPendingActivityEvents([])
        return true
      }
      releasePreparation(streamClaim, true)
      return false
    } catch (error) {
      logger.error("Failed to submit durable turn", "useChat", { error })
      releasePreparation(streamClaim, true)
      toast({
        variant: "destructive",
        title: t("chat.errors.response_failed_title"),
        description: t("chat.errors.unknown_error_description")
      })
      return false
    }
  }

  const sendMessage = async (
    customInput?: string,
    customModel?: string,
    files?: ProcessedFile[],
    images?: ImageAttachment[],
    /**
     * Runs once the user message is stored, so the composer clears exactly
     * what this turn took. A send refused or failed before then keeps the
     * attachments where they were, as staged page text already does.
     */
    onUserMessagePersisted?: () => void
  ) => {
    const live = loadStreamStore.getState()
    const composer = chatInputStore.getState()
    const stagedPage =
      customInput === undefined ? composer.stagedSummaryPage : undefined
    if (customInput === undefined && composer.pageReadRequest) return false
    /**
     * Passages the user added from a page are quoted ahead of what they typed.
     * A resend with its own text (`customInput`) is not a new composer message,
     * so it neither takes nor clears them.
     */
    const stagedSelections =
      customInput === undefined ? selectionContextStore.getState().items : []
    const typedInput = customInput?.trim() ?? input.trim()
    const rawInput = withSelectionContext(typedInput, stagedSelections)
    const visibleMessages = messages.filter(
      (message) => !message.metrics?.permissionNotice
    )
    const resolvedModel = resolveTurnModel(
      customModel,
      config.selectedModelRef,
      config.selectedModel
    )
    const verdict = evaluateSendPreconditions({
      isBusy: live.isLoading || live.isStreaming,
      selectionConflictModel: config.selectionConflictModel,
      rawInput,
      hasFiles: Boolean(files?.length),
      hasImages: Boolean(images?.length),
      resolvedModel
    })
    if (!verdict.proceed) {
      if (verdict.toast) showTurnToast(verdict.toast)
      return false
    }

    if (workspace?.localOnly) {
      const provider = await ProviderFactory.getProviderForModel(
        resolvedModel,
        config.selectedModelRef?.providerId
      ).catch(() => undefined)
      if (!provider || !isLocalModel(provider.config, resolvedModel)) {
        toast({ variant: "destructive", title: t("workspaces.choose") })
        return false
      }
    }

    // Recheck staged content against rules edited while the composer was open.
    if (
      selectedTabIds.length ||
      stagedSelections.length ||
      tabDocuments.length
    ) {
      let blockedTitle: string | undefined
      try {
        const rules = await getPerSiteProfileSettings()
        if (rules.profiles.some((p) => p.enabled && p.localOnly)) {
          const restricted = (url: string | undefined) =>
            !url || Boolean(getMatchingPerSiteProfile(url, rules)?.localOnly)
          const blockedSelection = stagedSelections.find((s) =>
            restricted(s.url)
          )
          if (blockedSelection) blockedTitle = blockedSelection.title ?? ""
          const titles = new Map(tabDocuments.map((d) => [d.id, d.title]))
          const ids = new Set([
            ...selectedTabIds,
            ...tabDocuments.map((d) => d.id)
          ])
          for (const id of ids) {
            if (blockedTitle !== undefined) break
            const captured = capturedTabUrl(id)
            const live = await browser.tabs
              .get(Number(id))
              .then((tab) => tab.url)
              .catch(() => undefined)
            const urls = [captured, live].filter(
              (url): url is string => typeof url === "string"
            )
            if (urls.some((url) => restricted(url))) {
              blockedTitle = titles.get(id) ?? ""
            }
          }
        }
      } catch {
        blockedTitle = ""
      }
      if (blockedTitle !== undefined) {
        toast({
          variant: "destructive",
          title: blockedTitle
            ? t("smart.localBlocked", { title: blockedTitle })
            : t("smart.localHint"),
          ...(blockedTitle && { description: t("smart.localHint") })
        })
        return false
      }
    }

    // Opening a chat reads image references, not bytes; the history a turn
    // carries has to hold the pictures themselves.
    let conversationMessages: ChatMessage[]
    try {
      const omitted = composer.omittedImages
      conversationMessages = await hydrateMessageImages(
        omitted?.length
          ? visibleMessages.map((message) =>
              message.images?.length
                ? {
                    ...message,
                    images: message.images.filter(
                      (image) => !omitted.includes(image.imageId)
                    )
                  }
                : message
            )
          : visibleMessages
      )
    } catch (error) {
      logger.error("Failed to read stored images for a turn", "useChat", {
        error
      })
      showTurnToast({
        variant: "destructive",
        titleKey: "chat.errors.response_failed_title",
        descriptionKey: "chat.errors.unknown_error_description"
      })
      return false
    }

    const permissionNotice = await findOptionalPermissionNotice(rawInput)
    if (customInput === undefined && chatInputStore.getState().pageReadRequest)
      return false
    if (stagedPage) {
      const draftSessionId = composer.draftSessionId
      const issue = await summaryPageIssue(
        draftSessionId,
        stagedPage.url
      ).catch(() => "tabs.read_issue.tab_reload")
      const liveComposer = chatInputStore.getState()
      if (
        liveComposer.stagedSummaryPage !== stagedPage ||
        chatSessionStore.getState().currentSessionId !== draftSessionId
      )
        return false
      if (issue) {
        toast({
          title: t("welcome.prompts.summarize.label"),
          description: t(issue)
        })
        return false
      }
    }
    if (useWorkspaceStore.getState().active !== (workspace?.id ?? "")) {
      toast({ title: t("smart.workspaceChanged") })
      return false
    }
    if (chatInputStore.getState().draftSessionId !== composer.draftSessionId)
      return false
    const streamClaim = claimResponseStream()
    if (!streamClaim) return false
    /**
     * An open chat is claimed before the busy state shows: a send that waits
     * for the panel to be idle would otherwise retry itself on every refusal.
     */
    const openSessionId = chatSessionStore.getState().currentSessionId
    if (
      openSessionId &&
      !(await claimChat(streamClaim, openSessionId, messages))
    ) {
      releaseResponseStreamClaim(streamClaim)
      return false
    }

    setIsLoading(true)
    setPendingActivityEvents([preparingActivity(rawInput, files)])
    const sessionId = await createSession(streamClaim)
    if (!sessionId) return false
    if (
      sessionId !== openSessionId &&
      !(await claimChat(streamClaim, sessionId, []))
    ) {
      releasePreparation(streamClaim)
      return false
    }

    const userContent = rawInput || ""
    /**
     * A summarized page that is also a selected tab goes in once. Its tab is
     * dropped from the documents, and the page text is rebuilt from the tabs
     * left, so a second copy does not spend the shared page budget.
     */
    const otherTabs = stagedPage
      ? tabDocuments.filter((tab) => tab.id !== stagedPage.id)
      : tabDocuments
    const selectedTabsText =
      otherTabs.length === tabDocuments.length
        ? contextText
        : otherTabs
            .map(
              (tab, index) =>
                `Context-${index + 1}\nTitle: ${tab.title}\nContent:\n${tab.content}`
            )
            .join("\n\n---\n\n")
    const pageContext = stagedPage
      ? [
          `Title: ${stagedPage.title}
Content:
${stagedPage.content}`,
          selectedTabsText
        ]
          .filter(Boolean)
          .join("\n\n---\n\n")
      : contextText || ""
    const pageDocuments = stagedPage
      ? [
          {
            id: stagedPage.id,
            title: stagedPage.title,
            content: stagedPage.content
          },
          ...otherTabs
        ]
      : tabDocuments
    const hasTabContext =
      Boolean(stagedPage || selectedTabIds.length) &&
      Boolean(pageContext.trim()) &&
      pageDocuments.length > 0
    const userMessage = buildUserMessage({
      content: userContent,
      files,
      images
    })
    const userMessageId = await persistUserMessage({
      sessionId,
      userMessage,
      streamClaim
    })
    if (userMessageId === null) return false
    if (customInput === undefined) {
      clearSentDraft(sessionId, input, stagedPage)
      if (
        composer.omittedImages &&
        chatInputStore.getState().omittedImages === composer.omittedImages
      )
        chatInputStore.setState({ omittedImages: undefined })
    }
    if (stagedSelections.length > 0) {
      selectionContextStore
        .getState()
        .clear(stagedSelections.map((item) => item.id))
    }
    onUserMessagePersisted?.()

    await renameSession(
      sessionId,
      typedInput || rawInput || files?.[0]?.metadata.fileName || ""
    )

    const turnId = createTurnId(sessionId)
    const browserTabId = await panelTabId()
    const durableTurn = prepareTurnSubmission({
      id: turnId,
      sessionId,
      mode: "new",
      model: resolvedModel,
      selectedModel: config.selectedModel,
      selectedModelRef: config.selectedModelRef,
      customModel,
      memoryEnabled: config.memoryEnabled,
      maxTabContextChars: config.maxTabContextChars,
      maxRagContextChars: config.maxRagContextChars,
      createdAt: Date.now(),
      userMessage,
      userMessageId,
      priorMessages: conversationMessages,
      rawInput: userContent,
      files: files?.map((file) => ({
        text: file.pages?.length ? "" : file.text,
        pages: file.pages,
        metadata: {
          fileName: file.metadata.fileName,
          fileId: file.metadata.fileId
        }
      })),
      hasTabContext,
      contextText: pageContext,
      tabDocuments: hasTabContext
        ? await markPages(sessionId, pageDocuments, stagedPage)
        : pageDocuments,
      groundedOnlyMode: config.groundedOnlyMode,
      ...(browserTabId !== undefined ? { browserTabId } : {})
    })

    if (permissionNotice) {
      return persistPermissionNotice({
        sessionId,
        resolvedModel,
        durableTurn,
        permissionNotice,
        streamClaim
      })
    }
    return submitResponse({
      customModel,
      sessionId,
      conversationMessages,
      userMessage,
      durableTurn,
      streamClaim
    })
  }

  return { pendingActivityEvents, sendMessage }
}
