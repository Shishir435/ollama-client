import { useEffect, useEffectEvent, useMemo, useRef } from "react"
import { useChatConfig } from "@/features/chat/hooks/use-chat-config"
import { useChatContextSwitch } from "@/features/chat/hooks/use-chat-context-switch"
import { useChatResponse } from "@/features/chat/hooks/use-chat-response"
import { useChatSessionLifecycle } from "@/features/chat/hooks/use-chat-session-lifecycle"
import { useChatStreaming } from "@/features/chat/hooks/use-chat-streaming"
import { useChatTabAddress } from "@/features/chat/hooks/use-chat-tab-address"
import { useChatTurnController } from "@/features/chat/hooks/use-chat-turn-controller"
import { usePromptPriming } from "@/features/chat/hooks/use-prompt-priming"
import { useSharedChat } from "@/features/chat/hooks/use-shared-chat"
import { attachedPages } from "@/features/chat/lib/page-documents"
import { primingRequest } from "@/features/chat/lib/priming-request"
import {
  clearSentDraft,
  useChatInputStore
} from "@/features/chat/stores/chat-input-store"
import { useLoadStream } from "@/features/chat/stores/load-stream-store"
import { useChatSessions } from "@/features/sessions/stores/chat-session-store"
import { useOpenTabs } from "@/features/tabs/hooks/use-open-tab"
import { useSelectedTabs } from "@/features/tabs/stores/selected-tabs-store"
import { useTabContent } from "@/features/tabs/stores/tab-content-store"
import { useSetting } from "@/hooks/use-setting"
import { useToast } from "@/hooks/use-toast"
import {
  type PerSiteProfileSettings,
  parsePerSiteProfileSettings,
  resolveGroundedOnlyModeForUrls
} from "@/lib/per-site-profiles"
import { motionSafeScrollBehavior } from "@/lib/reduced-motion"
import { SETTINGS } from "@/lib/storage/settings"
import { isTemporaryChatId, savedChatId } from "@/lib/temporary-chat"

const EMPTY_PROFILE_LIST: PerSiteProfileSettings["profiles"] = []
const NO_PAGES: {
  selectedTabIds: string[]
  contextText: string
  tabDocuments: ReturnType<typeof useTabContent>["documents"]
} = { selectedTabIds: [], contextText: "", tabDocuments: [] }

export const useChat = () => {
  const config = useChatConfig()
  const { toast } = useToast()

  const stagedPage = useChatInputStore((state) => state.stagedSummaryPage)
  const hasAttachments = useChatInputStore((state) =>
    Boolean(state.hasStagedAttachments)
  )
  const { selectedTabIds, setSelectedTabIds } = useSelectedTabs()
  const { builtContent: contextText, documents: tabDocuments } = useTabContent()
  const [tabAccess] = useChatContextSwitch("tabs")
  const [perSiteProfiles] = useSetting(SETTINGS.PER_SITE_PROFILES)
  const { tabs: openTabs } = useOpenTabs(Boolean(tabAccess))
  const perSiteProfileList =
    parsePerSiteProfileSettings(perSiteProfiles).profiles ?? EMPTY_PROFILE_LIST
  const { isLoading, setIsLoading, isStreaming, setIsStreaming } =
    useLoadStream()

  const {
    currentSessionId,
    sessions,
    addMessage,
    updateMessage,
    renameSessionTitle,
    createSession,
    setCurrentSessionId,
    hasMoreMessages,
    loadMoreMessages
  } = useChatSessions()

  const scrollRef = useRef<HTMLDivElement>(null)
  const previousSessionIdRef = useRef<string | null>(null)

  const currentSession = sessions.find((s) => s.id === currentSessionId)
  const messages = currentSession?.messages ?? []

  const {
    startStream,
    followStream,
    unfollowStream,
    stopStream,
    claimStream,
    claimChat,
    releaseStreamClaim,
    currentStreamingMessageIdRef,
    currentStreamingSessionIdRef
  } = useChatStreaming({
    currentSessionId,
    updateMessage,
    setIsLoading,
    setIsStreaming
  })

  /** An answer for a temporary chat that was left has nowhere to go. */
  const stopAbandonedAnswer = useEffectEvent(() => {
    const answering = currentStreamingSessionIdRef.current
    if (
      (isLoading || isStreaming) &&
      isTemporaryChatId(answering) &&
      answering !== currentSessionId
    )
      stopStream()
  })
  useEffect(() => {
    if (currentSessionId !== undefined) stopAbandonedAnswer()
  }, [currentSessionId])
  useSharedChat({
    sessionId: currentSessionId,
    messages,
    followStream,
    unfollowStream
  })
  useChatTabAddress()

  useEffect(() => {
    scrollRef.current?.scrollIntoView({ behavior: motionSafeScrollBehavior() })
  }, [])

  useEffect(() => {
    if (
      previousSessionIdRef.current &&
      currentSessionId &&
      previousSessionIdRef.current !== currentSessionId &&
      /** A kept temporary chat is the same chat under its lasting id. */
      savedChatId(previousSessionIdRef.current) !== currentSessionId &&
      selectedTabIds.length > 0
    ) {
      setSelectedTabIds([])
    }
    previousSessionIdRef.current = currentSessionId
  }, [currentSessionId, selectedTabIds.length, setSelectedTabIds])

  const { ensureSessionId, autoRenameSession } = useChatSessionLifecycle({
    currentSessionId,
    sessions,
    createSession,
    setCurrentSessionId,
    renameSessionTitle
  })

  const { generateResponse } = useChatResponse({
    config,
    currentSessionId,
    messages,
    addMessage,
    startStream,
    claimStream,
    releaseStreamClaim,
    currentStreamingMessageIdRef,
    currentStreamingSessionIdRef
  })

  const effectiveConfig = useMemo(() => {
    const selectedUrls = selectedTabIds
      .map((id) => openTabs.find((tab) => String(tab.id) === id)?.url)
      .filter(Boolean) as string[]
    return {
      ...config,
      groundedOnlyMode: resolveGroundedOnlyModeForUrls(
        selectedUrls,
        perSiteProfileList,
        config.groundedOnlyMode
      )
    }
  }, [config, openTabs, perSiteProfileList, selectedTabIds])

  /** A chat with Page off sends no page text, whatever is still selected. */
  const pages = tabAccess
    ? { selectedTabIds, contextText, tabDocuments }
    : NO_PAGES

  usePromptPriming(
    primingRequest({
      busy: isLoading || isStreaming,
      config: effectiveConfig,
      sessionId: currentSessionId,
      messages,
      hasAttachments,
      hasPageRules: perSiteProfileList.some(
        (profile) => profile.enabled && profile.localOnly
      ),
      pages: attachedPages(
        tabAccess ? stagedPage : undefined,
        pages.selectedTabIds.length ? pages.tabDocuments : [],
        pages.contextText
      )
    }),
    stagedPage?.url
  )

  const { pendingActivityEvents, sendMessage } = useChatTurnController({
    config: effectiveConfig,
    clearSentDraft,
    ...pages,
    messages,
    setIsLoading,
    setIsStreaming,
    ensureSessionId,
    autoRenameSession,
    addMessage,
    generateResponse,
    claimResponseStream: claimStream,
    claimChat,
    releaseResponseStreamClaim: releaseStreamClaim,
    toast
  })

  const isModelReady = Boolean(
    config.selectedModelRef?.modelId || config.selectedModel
  )

  return {
    messages,
    pendingActivityEvents,
    isLoading,
    isStreaming,
    isModelReady,
    sendMessage,
    generateResponse,
    claimResponseStream: claimStream,
    claimChat,
    releaseResponseStreamClaim: releaseStreamClaim,
    stopGeneration: stopStream,
    scrollRef,
    hasMore: hasMoreMessages,
    onLoadMore: loadMoreMessages
  }
}
