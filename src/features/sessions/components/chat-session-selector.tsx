import { PanelLeftClose, PanelLeftOpen, Search, X } from "lucide-react"
import {
  lazy,
  Suspense,
  type KeyboardEvent,
  useId,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react"
import { createPortal } from "react-dom"
import { useTranslation } from "react-i18next"
import { TooltipActionButton } from "@/components/actions"
import { ConfirmActionDialog } from "@/components/settings/confirm-action-dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Sheet, SheetContent, SheetTrigger } from "@/components/ui/sheet"
import { useDeferredSessionDelete } from "@/features/sessions/hooks/use-deferred-session-delete"
import { useKeywordChatSearch } from "@/features/sessions/hooks/use-keyword-chat-search"
import { useOpenMessageHit } from "@/features/sessions/hooks/use-open-message-hit"
import { useStartNewChat } from "@/features/sessions/hooks/use-start-new-chat"
import {
  buildSessionListRows,
  type SessionListRow
} from "@/features/sessions/lib/group-chat-sessions"
import {
  chatSessionStore,
  useChatSessions
} from "@/features/sessions/stores/chat-session-store"
import { wouldLoseTemporaryChat } from "@/features/sessions/stores/temporary-chat"
import {
  useWorkspaceStore,
  inWorkspace,
  watchWorkspaces
} from "@/features/workspaces/store"
import { useKeyboardShortcuts } from "@/hooks/use-keyboard-shortcuts"
import type { MessageSearchHit } from "@/lib/repositories/chat-history"
import { isTemporaryChatId } from "@/lib/temporary-chat"
import { useSearchDialogStore } from "@/stores/search-dialog-store"
import {
  ChatMessageSearchResults,
  type MessageSearchRow
} from "./chat-message-search-results"
import { ChatSessionFooter } from "./chat-session-footer"
import { ChatSessionList } from "./chat-session-list"
import { ChatSessionSidebarHeader } from "./chat-session-sidebar-header"
import { CurrentChatTitle } from "./current-chat-title"

const WorkspacePicker = lazy(
  () => import("@/features/workspaces/workspace-picker")
)
const COMPOSER_ID = "chat-input-textarea"

type HistoryResult =
  | Extract<SessionListRow, { type: "session" }>
  | { type: "message"; row: MessageSearchRow }

const resultKey = (result: HistoryResult) =>
  result.type === "session"
    ? `session-${result.session.id}`
    : `message-${result.row.hit.messageId}`

/**
 * The chat list, with the open chat's title beside its button: a drawer, or
 * the column in `dock` when the chat has room to keep the list open.
 */
export const ChatSessionSelector = ({
  dock
}: {
  dock?: HTMLElement | null
}) => {
  const { t } = useTranslation()
  const openSearchDialog = useSearchDialogStore((s) => s.openSearchDialog)
  const [isOpen, setIsOpen] = useState(false)
  const [isDockHidden, setIsDockHidden] = useState(false)
  const [sessionQuery, setSessionQuery] = useState("")
  const [activeResultKey, setActiveResultKey] = useState<string | null>(null)
  const keyboardHintId = useId()
  const [pendingDelete, setPendingDelete] = useState<{
    id: string
    title: string
  } | null>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const openHit = useOpenMessageHit()
  const createButtonRef = useRef<HTMLButtonElement>(null)
  const {
    sessions: allSessions,
    currentSessionId,
    setCurrentSessionId,
    createSession,
    deleteSession
  } = useChatSessions(false)

  const { hiddenIds, schedule: scheduleDelete } =
    useDeferredSessionDelete(deleteSession)
  /** Chats waiting out their Undo window are already gone from every list. */
  const scope = useWorkspaceStore()
  const activeName = scope.catalog.items.find(
    (w) => w.id === scope.active
  )?.name
  useEffect(
    () => watchWorkspaces(() => chatSessionStore.getState().currentSessionId),
    []
  )
  const sessions = useMemo(
    () =>
      allSessions.filter(
        (session) =>
          !hiddenIds.has(session.id) &&
          !isTemporaryChatId(session.id) &&
          inWorkspace(session, scope)
      ),
    [allSessions, hiddenIds, scope]
  )
  const sessionRows = useMemo(
    () => buildSessionListRows(sessions, sessionQuery),
    [sessions, sessionQuery]
  )

  const keyword = useKeywordChatSearch(sessionQuery)
  const messageRows = useMemo<MessageSearchRow[]>(() => {
    const titles = new Map(
      sessions.map((session) => [session.id, session.title])
    )
    return keyword.hits.flatMap((hit) => {
      const sessionTitle = titles.get(hit.sessionId)
      return sessionTitle === undefined ? [] : [{ hit, sessionTitle }]
    })
  }, [keyword.hits, sessions])
  const results = useMemo<HistoryResult[]>(
    () => [
      ...sessionRows.filter((row) => row.type === "session"),
      ...messageRows.map((row): HistoryResult => ({ type: "message", row }))
    ],
    [sessionRows, messageRows]
  )
  const activeResultIndex = results.findIndex(
    (result) => resultKey(result) === activeResultKey
  )
  const activeResult = results[activeResultIndex]

  const updateQuery = (query: string) => {
    setSessionQuery(query)
    setActiveResultKey(null)
  }

  const handleOpenChange = (open: boolean) => {
    setIsOpen(open)
    if (!open) updateQuery("")
  }

  /**
   * Starting or picking a chat is a step towards typing in it, so the drawer
   * closes and hands the caret to the composer rather than back to the
   * drawer's trigger. Other closes (Escape, the scrim) keep the default.
   */
  const focusComposerOnClose = useRef(false)
  const closeToComposer = () => {
    if (dock) {
      document.getElementById(COMPOSER_ID)?.focus()
      return
    }
    focusComposerOnClose.current = true
    handleOpenChange(false)
  }
  /**
   * The drawer stays open until the new chat is stored and current: a message
   * typed before then would land in the chat the user just left.
   */
  const createChat = useStartNewChat({ focusComposer: false })
  const startNewChat = () => {
    void createChat().then(closeToComposer)
    /** The question about the open temporary chat needs the screen to itself. */
    if (wouldLoseTemporaryChat(chatSessionStore.getState()))
      handleOpenChange(false)
  }
  const openChat = (sessionId: string) => {
    setCurrentSessionId(sessionId)
    closeToComposer()
  }
  const finalFocus = () => {
    if (!focusComposerOnClose.current) return true
    focusComposerOnClose.current = false
    return document.getElementById(COMPOSER_ID) ?? true
  }

  /** Open the chat a keyword hit is in, scrolled to that message. */
  const openMessageHit = async (hit: MessageSearchHit) => {
    if (!dock) handleOpenChange(false)
    await openHit({
      sessionId: hit.sessionId,
      messageId: hit.messageId,
      timestamp: hit.timestamp,
      role: hit.role,
      content: hit.snippet.map((part) => part.text).join("")
    })
  }

  const handleSearchKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (
      event.nativeEvent.isComposing ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey
    ) {
      return
    }

    if (event.key === "Enter" && activeResult) {
      event.preventDefault()
      if (activeResult.type === "session") openChat(activeResult.session.id)
      else void openMessageHit(activeResult.row.hit)
      return
    }

    if (
      results.length === 0 ||
      (event.key !== "ArrowDown" && event.key !== "ArrowUp")
    ) {
      return
    }
    event.preventDefault()
    const nextIndex =
      event.key === "ArrowDown"
        ? (activeResultIndex + 1) % results.length
        : (activeResultIndex <= 0 ? results.length : activeResultIndex) - 1
    setActiveResultKey(resultKey(results[nextIndex]))
  }

  const currentTitle = sessions.find(
    (session) => session.id === currentSessionId
  )?.title

  const searchByMeaning = () => {
    const query = sessionQuery.trim()
    if (!query) return
    openSearchDialog(query)
    if (!dock) handleOpenChange(false)
  }

  useKeyboardShortcuts({
    closeSidebar: (e) => {
      e.preventDefault()
      if (dock) setIsDockHidden(!isDockHidden)
      else handleOpenChange(!isOpen)
    }
  })

  const list = (
    <div className="flex h-full flex-col">
      {!dock && <ChatSessionSidebarHeader />}
      {(isOpen || dock) && (
        <Suspense fallback={null}>
          <WorkspacePicker onChange={() => updateQuery("")} />
        </Suspense>
      )}

      <div className="space-y-2 p-2">
        <Button
          ref={createButtonRef}
          onClick={startNewChat}
          className="flex h-9 w-full items-center justify-start rounded-control bg-sidebar-primary text-sidebar-primary-foreground transition-colors duration-200 hover:opacity-90">
          {t("sessions.selector.create_new")}
        </Button>
        {sessions.length > 0 && (
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 icon-sm -translate-y-1/2 text-muted-foreground" />
            <Input
              ref={searchInputRef}
              type="search"
              value={sessionQuery}
              onChange={(event) => updateQuery(event.target.value)}
              onKeyDown={handleSearchKey}
              placeholder={t("sessions.selector.search_placeholder")}
              aria-label={t("sessions.selector.search_placeholder")}
              aria-describedby={keyboardHintId}
              className="h-9 bg-surface-sunken pl-8 pr-8 [&::-webkit-search-cancel-button]:appearance-none"
            />
            {sessionQuery && (
              <TooltipActionButton
                type="button"
                variant="ghost"
                size="icon-sm"
                label={t("sessions.selector.clear_search")}
                onClick={() => updateQuery("")}
                className="absolute right-1 top-1/2 size-7 -translate-y-1/2 text-muted-foreground"
                icon={X}
                iconClassName="icon-xs"
              />
            )}
          </div>
        )}
        <p id={keyboardHintId} className="sr-only">
          {t("sessions.selector.search_keyboard_hint")}
        </p>
        <output className="sr-only">
          {activeResult &&
            t("sessions.selector.search_active_result", {
              result:
                activeResult.type === "session"
                  ? activeResult.session.title
                  : `${activeResult.row.sessionTitle}. ${activeResult.row.hit.snippet
                      .map((part) => part.text)
                      .join("")}`,
              position: activeResultIndex + 1,
              total: results.length
            })}
        </output>
        {!scope.active && sessionQuery.trim() && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={searchByMeaning}
            className="h-8 w-full justify-start gap-2 rounded-control px-2 text-xs text-muted-foreground">
            <Search className="icon-xs shrink-0" />
            {t("sessions.selector.search_by_meaning")}
          </Button>
        )}
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-1 px-2">
        <div
          className={
            messageRows.length > 0 || keyword.searching
              ? "min-h-0 flex-[2_1_0%]"
              : "min-h-0 flex-1"
          }>
          <ChatSessionList
            rows={sessionRows}
            hasSessions={sessions.length > 0}
            currentSessionId={currentSessionId}
            activeResultId={
              activeResult?.type === "session"
                ? activeResult.session.id
                : undefined
            }
            onSelect={openChat}
            onDelete={(id) =>
              setPendingDelete({
                id,
                title: sessions.find((s) => s.id === id)?.title ?? ""
              })
            }
            onCreate={startNewChat}
            suppressEmptySearch={messageRows.length > 0 || keyword.searching}
          />
        </div>
        {(messageRows.length > 0 || keyword.searching) && (
          <div className="min-h-0 flex-[3_1_0%] overflow-y-auto">
            <ChatMessageSearchResults
              rows={messageRows}
              searching={keyword.searching}
              activeResultId={
                activeResult?.type === "message"
                  ? activeResult.row.hit.messageId
                  : undefined
              }
              onOpen={(hit) => void openMessageHit(hit)}
            />
          </div>
        )}
      </div>

      <ChatSessionFooter />
    </div>
  )
  const openChatName = (
    <>
      {activeName && (
        <span
          title={activeName}
          className="max-w-24 truncate rounded-control bg-app-primary-soft px-1.5 py-1 text-xs text-app-primary">
          {activeName}
        </span>
      )}
      {currentTitle && currentSessionId && (
        <CurrentChatTitle sessionId={currentSessionId} title={currentTitle} />
      )}
      {isTemporaryChatId(currentSessionId) && (
        <span className="min-w-0 truncate text-sm font-medium text-foreground">
          {t("temporary_chat.label")}
        </span>
      )}
    </>
  )
  const deleteDialog = (
    <ConfirmActionDialog
      open={pendingDelete !== null}
      onOpenChange={(next) => {
        if (!next) setPendingDelete(null)
      }}
      title={t("sessions.delete.confirm_title")}
      description={t("sessions.delete.confirm_description", {
        title: pendingDelete?.title ?? ""
      })}
      confirmLabel={t("sessions.delete.tooltip")}
      destructive
      onConfirm={() => {
        if (pendingDelete) {
          const { id } = pendingDelete
          /**
           * Leave the chat being hidden first: the panel must not keep
           * showing a conversation that is already out of the list.
           */
          if (id === currentSessionId) {
            const next = sessions.find((session) => session.id !== id)
            if (next) setCurrentSessionId(next.id)
            else createSession()
          }
          scheduleDelete(id)
        }
        setPendingDelete(null)
      }}
    />
  )

  if (dock) {
    return (
      <>
        <TooltipActionButton
          variant="ghost"
          size="icon"
          data-workspace-history=""
          label={t("sessions.selector.title")}
          aria-expanded={!isDockHidden}
          onClick={() => setIsDockHidden(!isDockHidden)}
          icon={isDockHidden ? PanelLeftOpen : PanelLeftClose}
          iconClassName="icon-sm"
        />
        {openChatName}
        {!isDockHidden &&
          createPortal(
            <aside
              aria-label={t("sessions.selector.title")}
              className="h-screen w-72 shrink-0 border-e border-sidebar-border bg-surface-sidebar text-xs/relaxed text-sidebar-foreground">
              {list}
            </aside>,
            dock
          )}
        {deleteDialog}
      </>
    )
  }

  return (
    <Sheet open={isOpen} onOpenChange={handleOpenChange}>
      <TooltipActionButton
        label={t("sessions.selector.title")}
        trigger={
          <SheetTrigger
            render={
              <Button
                variant="ghost"
                size="icon"
                data-workspace-history=""
                aria-label={t("sessions.selector.title")}
              />
            }>
            <PanelLeftOpen className="icon-sm" />
          </SheetTrigger>
        }
      />

      {openChatName}
      <SheetContent
        side="left"
        showCloseButton={false}
        /**
         * Land on the search field (or the create button when there is
         * nothing to search), not the header's first icon: focusing that
         * opens its tooltip, and the first Escape then only closes the tooltip.
         */
        initialFocus={() => searchInputRef.current ?? createButtonRef.current}
        finalFocus={finalFocus}
        className="w-80 border-r border-sidebar-border bg-surface-sidebar p-0 text-sidebar-foreground">
        {list}
      </SheetContent>
      {deleteDialog}
    </Sheet>
  )
}
