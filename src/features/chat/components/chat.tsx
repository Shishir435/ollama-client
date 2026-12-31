import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react"
import { useTranslation } from "react-i18next"
import { ConfirmActionDialog } from "@/components/settings/confirm-action-dialog"
import { useAutoEmbedMessages } from "@/features/chat/hooks/use-auto-embed-messages"
import { useChat } from "@/features/chat/hooks/use-chat"
import {
  isAnsweringElsewhere,
  useChatActivity,
  useRefuseWhileAnsweringElsewhere
} from "@/features/chat/hooks/use-chat-activity"
import { useChatKeyboardShortcuts } from "@/features/chat/hooks/use-chat-keyboard-shortcuts"
import {
  useAfterDeletes,
  useDeferredMessageDelete
} from "@/features/chat/hooks/use-deferred-message-delete"
import { useOmniboxQuery } from "@/features/chat/hooks/use-omnibox-query"
import { regenerateTurn } from "@/features/chat/lib/regenerate-turn"
import {
  type PermissionResumeResult,
  resumePermissionTurn
} from "@/features/chat/lib/resume-permission-turn"
import {
  chatInputStore,
  isOpeningChat,
  newChatOpened,
  usePendingChatSend
} from "@/features/chat/stores/chat-input-store"
import { useLoadStream } from "@/features/chat/stores/load-stream-store"
import { useFindPageStore } from "@/features/find-by-meaning/stores/find-page-store"
import { useFindPageRequest } from "@/features/find-by-meaning/use-find-page-request"
import { hydrateMessageImages } from "@/features/sessions/lib/image-bytes"
import { keepTemporaryChat } from "@/features/sessions/lib/keep-temporary-chat"
import { countMessageDescendants } from "@/features/sessions/stores/chat-session-message-actions"
import {
  chatSessionStore,
  useChatSessions
} from "@/features/sessions/stores/chat-session-store"
import { useMediaQuery } from "@/hooks/use-media-query"
import { isChatTab } from "@/lib/chat-tab"
import { logger } from "@/lib/logger"
import { requestPermissions } from "@/lib/permissions"
import { runThen } from "@/lib/run-then"
import { isTemporaryChatId } from "@/lib/temporary-chat"
import { useSearchDialogStore } from "@/stores/search-dialog-store"
import type { ChatMessage, SelectedModelRef } from "@/types"
import { ChatEmptyState } from "./chat-empty-state"
import { ChatHeader } from "./chat-header"
import { ChatInputBox } from "./chat-input-box"
import { DraftModelWarmup } from "./chat-input/draft-model-warmup"
import { ChatMessageList } from "./chat-message-list"
import { ChatModelMenuProvider } from "./chat-model-menu-provider"
import { PendingToolConfirmation } from "./pending-tool-confirmation"
import {
  LeaveTemporaryChatDialog,
  TemporaryChatBanner
} from "./temporary-chat-banner"

const CurrentPageNote = lazy(async () => ({
  default: (await import("./current-page-note")).CurrentPageNote
}))

const SemanticChatSearchDialog = lazy(async () => ({
  default: (await import("./semantic-chat-search-dialog"))
    .SemanticChatSearchDialog
}))

const FindPageSheet = lazy(async () => ({
  default: (
    await import("@/features/find-by-meaning/components/find-page-sheet")
  ).FindPageSheet
}))

export const Chat = () => (
  <ChatModelMenuProvider>
    <ChatContent />
  </ChatModelMenuProvider>
)

const ChatContent = () => {
  const { t } = useTranslation()
  const {
    messages,
    pendingActivityEvents,
    sendMessage,
    generateResponse,
    claimResponseStream,
    claimChat,
    releaseResponseStreamClaim,
    stopGeneration,
    isModelReady,
    hasMore,
    onLoadMore
  } = useChat()
  /** Any answer of this panel; `here` is only one in the chat on screen. */
  const { isLoading, isStreaming } = useLoadStream()
  const here = useChatActivity()
  const refuseWhileAnsweringElsewhere = useRefuseWhileAnsweringElsewhere()
  const { pendingChatSend, clearPendingChatSend } = usePendingChatSend()
  const {
    currentSessionId,
    highlightedMessage,
    createSession,
    deleteSession,
    updateMessage,
    deleteMessage,
    forkMessage,
    navigateToNode
  } = useChatSessions()
  const { isOpen: isSearchOpen, closeSearchDialog } = useSearchDialogStore()
  const { isOpen: isFindOpen, setOpen: setFindOpen } = useFindPageStore()
  useFindPageRequest()
  const { embedMessage, embedMessages } = useAutoEmbedMessages()
  /**
   * `later` is the count of messages the delete takes with it: undefined while
   * it is being read, null when it could not be.
   */
  const [pendingDelete, setPendingDelete] = useState<{
    id: number
    later: number | null | undefined
  } | null>(null)
  const {
    hiddenIds,
    schedule: scheduleDelete,
    flush: flushDeletes
  } = useDeferredMessageDelete(deleteMessage)
  const visibleMessages = useMemo(
    () =>
      hiddenIds.size === 0
        ? messages
        : messages.filter(
            (message) => message.id === undefined || !hiddenIds.has(message.id)
          ),
    [messages, hiddenIds]
  )
  /** Every new turn starts through this; see `useAfterDeletes`. */
  const afterDeletes = useAfterDeletes(messages, flushDeletes)
  /** A chat tab with room for it keeps the chat list open beside the chat. */
  const isWide = useMediaQuery("(min-width: 64rem)")
  const [dock, setDock] = useState<HTMLElement | null>(null)
  const pendingSendInFlightRef = useRef(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const filePickerRef = useRef<HTMLInputElement>(null)
  const contextTriggerRef = useRef<HTMLButtonElement>(null)
  const composerRef = useRef<HTMLDivElement>(null)

  /** Publishes the composer's real height for the message list's footer. */
  useEffect(() => {
    const root = rootRef.current
    const composer = composerRef.current
    if (!root || !composer || typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(() => {
      root.style.setProperty(
        "--composer-height",
        `${composer.getBoundingClientRect().height}px`
      )
    })
    observer.observe(composer)
    return () => observer.disconnect()
  }, [])

  // Handle all keyboard shortcuts
  const { clearChatPending, setClearChatPending, confirmClearChat } =
    useChatKeyboardShortcuts({
      messages: visibleMessages,
      currentSessionId,
      createSession,
      deleteSession
    })

  const regenerateNow = (
    message: (typeof messages)[number],
    model?: SelectedModelRef
  ) =>
    regenerateTurn({
      message,
      messages,
      sessionId: currentSessionId,
      model,
      claimStream: claimResponseStream,
      claimChat,
      releaseStreamClaim: releaseResponseStreamClaim,
      navigateToNode,
      generateResponse
    })

  const handleUpdateMessage = async (message: ChatMessage, content: string) => {
    if (!message.id) return
    if (message.content === content) return
    if (typeof message.id !== "number") return

    await updateMessage(message.id, { content })
    if (currentSessionId) {
      await embedMessage({ ...message, content }, currentSessionId)
    }
  }

  const resolvePermissionNow = (
    message: ChatMessage
  ): Promise<PermissionResumeResult> =>
    resumePermissionTurn({
      message,
      messages,
      sessionId: currentSessionId,
      /**
       * A request saved for the retired browser agent needs no browser
       * permission: it continues as an ordinary answer.
       */
      requestPermissions:
        message.metrics?.permissionNotice?.capabilityId === "browserAgent"
          ? async () => true
          : requestPermissions,
      claimStream: claimResponseStream,
      claimChat,
      releaseStreamClaim: releaseResponseStreamClaim,
      updateMessage,
      navigateToNode,
      generateResponse
    })

  const forkNow = async (message: ChatMessage, content: string) => {
    if (
      isLoading ||
      isStreaming ||
      message.role !== "user" ||
      typeof message.id !== "number" ||
      !currentSessionId
    ) {
      return
    }

    const messageId = message.id
    const streamClaim = claimResponseStream()
    if (!streamClaim) return
    let submitted = false
    await runThen(
      async () => {
        if (!(await claimChat(streamClaim, currentSessionId, messages))) return
        const messageIndex = messages.findIndex((item) => item.id === messageId)
        // Read the pictures first, so a failure leaves no half-made fork behind.
        const branch =
          messageIndex === -1
            ? []
            : await hydrateMessageImages(messages.slice(0, messageIndex + 1))
        const newLeafId = await forkMessage(
          currentSessionId,
          messageId,
          content
        )
        if (messageIndex !== -1 && newLeafId) {
          const prior = branch.slice(0, -1)
          const newMessage = { ...branch[messageIndex], id: newLeafId, content }
          await embedMessage(newMessage, currentSessionId)
          submitted = await generateResponse(
            undefined,
            currentSessionId,
            [...prior, newMessage],
            { mode: "fork", editedFromMessageId: messageId, streamClaim }
          )
        }
      },
      () => {
        if (!submitted) releaseResponseStreamClaim(streamClaim)
      }
    )
  }

  /**
   * This render's turn starters, for a turn that waited out a delete. The
   * wait can outlast a chat switch; the turn is then dropped rather than run
   * on the other chat's handler, which would carry this chat's files and
   * images into that chat's history.
   */
  const turns = useRef({
    sessionId: currentSessionId,
    sendMessage,
    regenerateNow,
    resolvePermissionNow,
    forkNow,
    stopGeneration
  })
  useEffect(() => {
    turns.current = {
      sessionId: currentSessionId,
      sendMessage,
      regenerateNow,
      resolvePermissionNow,
      forkNow,
      stopGeneration
    }
  })
  /** One identity for the composer, so streamed text does not redraw it. */
  const stopCurrent = useCallback(() => {
    if (isAnsweringElsewhere()) return
    turns.current.stopGeneration()
  }, [])
  /** True when the chat the turn was asked for is still the chat on screen. */
  const afterDeletesInSameChat = useCallback(async () => {
    const startedIn = turns.current.sessionId
    await afterDeletes()
    return turns.current.sessionId === startedIn
  }, [afterDeletes])
  /**
   * False when the send must be dropped. One made while a new chat opens waits
   * until that chat is drawn, so it takes nothing of the chat being left.
   */
  const afterNewChatOpens = useCallback(async () => {
    if (!isOpeningChat()) return true
    if (!(await newChatOpened())) return false
    for (let check = 0; check < 50; check++) {
      await new Promise((resolve) => setTimeout(resolve, 10))
      const { currentSessionId: opened } = chatSessionStore.getState()
      if (turns.current.sessionId === opened) return true
    }
    return false
  }, [])
  const sendAfterDeletes = useCallback(
    async (...args: Parameters<typeof sendMessage>) => {
      if (!(await afterNewChatOpens())) return false
      if (!(await afterDeletesInSameChat())) return false
      return turns.current.sendMessage(...args)
    },
    [afterNewChatOpens, afterDeletesInSameChat]
  )
  const handleRegenerate = async (
    message: (typeof messages)[number],
    model?: SelectedModelRef
  ) => {
    if (refuseWhileAnsweringElsewhere()) return
    if (!(await afterDeletesInSameChat())) return
    return turns.current.regenerateNow(message, model)
  }
  const handleResolvePermission = async (
    message: ChatMessage
  ): Promise<PermissionResumeResult> => {
    if (refuseWhileAnsweringElsewhere()) return "resume-failed"
    if (!(await afterDeletesInSameChat())) return "resume-failed"
    return turns.current.resolvePermissionNow(message)
  }
  const handleForkMessage = async (message: ChatMessage, content: string) => {
    if (!(await afterDeletesInSameChat())) return
    return turns.current.forkNow(message, content)
  }

  /**
   * Omnibox quick-ask ("olc <query>") plumbing lives in its own hook to keep
   * the chat UI decoupled from address-bar integration.
   */
  const sendWhenFree = useCallback(
    (query: string) => {
      if (isLoading || isStreaming)
        chatInputStore.getState().queueChatSend(query)
      else void sendAfterDeletes(query)
    },
    [isLoading, isStreaming, sendAfterDeletes]
  )
  useOmniboxQuery({ sendMessage: sendWhenFree, isModelReady })

  useEffect(() => {
    if (
      !currentSessionId ||
      !isModelReady ||
      isLoading ||
      isStreaming ||
      !pendingChatSend ||
      pendingSendInFlightRef.current
    ) {
      return
    }
    pendingSendInFlightRef.current = true
    void sendAfterDeletes(pendingChatSend)
      .then((accepted) => {
        if (accepted) clearPendingChatSend()
      })
      .catch(() => undefined)
      .finally(() => {
        pendingSendInFlightRef.current = false
      })
  }, [
    clearPendingChatSend,
    currentSessionId,
    isModelReady,
    isLoading,
    isStreaming,
    pendingChatSend,
    sendAfterDeletes
  ])

  /**
   * window.confirm can be silently suppressed inside an extension side panel,
   * so route deletes through the shared in-app confirm dialog instead.
   */
  const handleDeleteMessage = (message: ChatMessage) => {
    const id = message.id
    if (typeof id !== "number") return
    setPendingDelete({ id, later: undefined })
    if (!currentSessionId) return
    void countMessageDescendants(currentSessionId, id).then((later) =>
      setPendingDelete((current) =>
        current?.id === id ? { id, later } : current
      )
    )
  }

  /**
   * Hidden at once and removed when the Undo window closes. The hidden rows
   * are the message and every loaded message after it on this branch.
   */
  const confirmDeleteMessage = () => {
    if (!pendingDelete) return
    const index = messages.findIndex(
      (message) => message.id === pendingDelete.id
    )
    const hide = (index === -1 ? [] : messages.slice(index))
      .map((message) => message.id)
      .filter((id): id is number | string => id !== undefined)
    scheduleDelete(
      pendingDelete.id,
      hide.length > 0 ? hide : [pendingDelete.id]
    )
    setPendingDelete(null)
  }

  const deleteDescription =
    pendingDelete?.later === undefined || pendingDelete.later === 0
      ? t("chat.actions.delete_confirm_description")
      : pendingDelete.later === null
        ? t("chat.actions.delete_confirm_description_unknown")
        : t("chat.actions.delete_confirm_description_later", {
            count: pendingDelete.later
          })

  const handleNavigateBranch = async (nodeId: number | string) => {
    if (currentSessionId) {
      await navigateToNode(currentSessionId, nodeId)
    }
  }

  /** Saving holds the turn claim, so no turn can start in the copy being left. */
  const handleKeepChat = async (): Promise<boolean> => {
    if (!currentSessionId || !(await afterDeletesInSameChat())) return false
    const streamClaim = claimResponseStream()
    if (!streamClaim) return false
    return runThen(
      async () => {
        const saved = await keepTemporaryChat(currentSessionId)
        void embedMessages(saved.messages, saved.id).catch((error: unknown) =>
          logger.error("Failed to index a kept chat", "TemporaryChat", {
            error
          })
        )
        return true
      },
      () => releaseResponseStreamClaim(streamClaim)
    )
  }

  /** A new chat, or none yet, shows the empty state until its first turn starts. */
  const showMessages =
    !!currentSessionId &&
    (visibleMessages.length > 0 || here.isLoading || here.isStreaming)

  const chat = (
    <div
      ref={rootRef}
      className="@container flex h-screen min-h-0 min-w-0 flex-1 flex-col bg-surface-chat">
      <ChatHeader dock={dock} />
      {isTemporaryChatId(currentSessionId) && (
        <TemporaryChatBanner
          hasMessages={showMessages}
          busy={isLoading || isStreaming}
          onKeep={handleKeepChat}
        />
      )}

      {showMessages ? (
        <ChatMessageList
          messages={visibleMessages}
          sessionId={currentSessionId ?? undefined}
          pendingActivityEvents={pendingActivityEvents}
          isLoading={here.isLoading}
          isStreaming={here.isStreaming}
          isBusy={isLoading || isStreaming}
          highlightedMessage={highlightedMessage}
          onUpdateMessage={handleUpdateMessage}
          onForkMessage={handleForkMessage}
          onDeleteMessage={handleDeleteMessage}
          onResolvePermission={handleResolvePermission}
          onRegenerate={handleRegenerate}
          hasMore={hasMore}
          onLoadMore={onLoadMore}
          onNavigate={handleNavigateBranch}
          onContinue={() => {
            if (refuseWhileAnsweringElsewhere()) return
            void sendAfterDeletes(t("chat.errors.continue_prompt"))
          }}
        />
      ) : (
        <ChatEmptyState
          onAskAboutFile={() => filePickerRef.current?.click()}
          onOpenContext={() => contextTriggerRef.current?.click()}
        />
      )}

      <div
        ref={composerRef}
        className="sticky bottom-0 z-10 w-full shrink-0 bg-surface-chat pb-2 pt-1.5">
        <DraftModelWarmup />
        <PendingToolConfirmation messages={messages} />
        <div className="mx-auto max-w-chat px-2">
          <Suspense fallback={null}>
            <CurrentPageNote messages={messages} />
          </Suspense>
          <ChatInputBox
            filePickerRef={showMessages ? undefined : filePickerRef}
            contextTriggerRef={contextTriggerRef}
            onSend={sendAfterDeletes}
            stopGeneration={stopCurrent}
          />
        </div>
      </div>
      {isSearchOpen && (
        <Suspense fallback={null}>
          <SemanticChatSearchDialog
            open
            onClose={closeSearchDialog}
            currentSessionId={currentSessionId}
          />
        </Suspense>
      )}
      {isFindOpen && (
        <Suspense fallback={null}>
          <FindPageSheet onClose={() => setFindOpen(false)} />
        </Suspense>
      )}
      <LeaveTemporaryChatDialog />
      <ConfirmActionDialog
        open={clearChatPending}
        onOpenChange={setClearChatPending}
        title={t("chat.shortcuts.clear_confirm")}
        confirmLabel={t("sessions.delete.tooltip")}
        destructive
        onConfirm={confirmClearChat}
      />
      <ConfirmActionDialog
        open={pendingDelete !== null}
        onOpenChange={(open) => {
          if (!open) setPendingDelete(null)
        }}
        title={t("chat.actions.delete_confirm_title")}
        description={deleteDescription}
        confirmLabel={t("chat.actions.delete")}
        destructive
        onConfirm={confirmDeleteMessage}
      />
    </div>
  )

  if (!isChatTab()) return chat
  return (
    <div className="flex">
      {isWide && <div ref={setDock} className="contents" />}
      {chat}
    </div>
  )
}
