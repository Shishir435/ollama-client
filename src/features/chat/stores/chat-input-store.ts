import { create } from "zustand"
import { useShallow } from "zustand/react/shallow"
import type {
  StagedSummaryPage,
  SummaryPageFeedback
} from "@/features/chat/lib/summary-page"
import { DRAFT_SCOPE } from "@/hooks/use-scoped-state"
import type { ChatInput } from "@/types"

interface ComposerState extends ChatInput {
  draftSessionId: string | null
  stagedSummaryPage?: StagedSummaryPage
  pageReadRequest?: symbol
  summaryPageFeedback?: SummaryPageFeedback
  /**
   * The chat created out of the no-chat composer, which inherits what was
   * staged there. Opening an existing chat inherits nothing: attachments
   * staged for a new conversation must never be sent into an old one.
   */
  draftAdoptedBy: string | null
  promptLibraryOpen: boolean
  focused: boolean
  pendingChatSend?: string
  /**
   * Bumped to ask the composer for the caret. A counter rather than a flag,
   * so two requests in a row are two requests — something outside the input
   * (a run's card offering to ask about it) has no ref to focus through.
   */
  focusRequest: number
  requestFocus: () => void
  /**
   * The browser-agent run a card's Continue or Retry drafted a message for,
   * with the exact text drafted and the chat it was drafted in. It rides on
   * the next message only if that message is still the drafted text, sent to
   * the same chat: a draft edited into another request, or sent elsewhere,
   * is a new request and follows nothing.
   */
  agentFollowUp?: { runId: string; text: string; sessionId?: string }
  draftFollowUp: (text: string, runId?: string, sessionId?: string) => void
  dropAgentFollowUp: () => void
  /** Spends the follow-up, returning its run only for the drafted message. */
  takeAgentFollowUpRunId: (
    sentText: string,
    sessionId: string
  ) => string | undefined
  setPromptLibraryOpen: (open: boolean) => void
  setFocused: (focused: boolean) => void
  queueChatSend: (input: string) => void
  clearPendingChatSend: () => void
  /** Applied/in-flight handoffs outlive composer remounts; retain the latest 64 ids. */
  selectionHandoffIds: string[]
  claimSelectionHandoff: (id: string) => boolean
  releaseSelectionHandoff: (id: string) => void
}

export const chatInputStore = create<ComposerState>((set, get) => ({
  input: "",
  draftSessionId: null,
  draftAdoptedBy: null,
  setInput: (text) => set({ input: text }),
  appendInput: (text) => set((state) => ({ input: state.input + text })),
  promptLibraryOpen: false,
  focused: false,
  pendingChatSend: undefined,
  focusRequest: 0,
  requestFocus: () =>
    set((state) => ({ focusRequest: state.focusRequest + 1 })),
  agentFollowUp: undefined,
  draftFollowUp: (text, runId, sessionId) =>
    set({
      input: text,
      agentFollowUp: runId
        ? { runId, text, ...(sessionId ? { sessionId } : {}) }
        : undefined
    }),
  dropAgentFollowUp: () => set({ agentFollowUp: undefined }),
  takeAgentFollowUpRunId: (sentText, sessionId) => {
    const parked = inactiveDrafts.get(sessionId)
    const { draftSessionId } = get()
    if (!parked && draftSessionId && draftSessionId !== sessionId)
      return undefined
    const followUp = parked ? parked.agentFollowUp : get().agentFollowUp
    if (parked) delete parked.agentFollowUp
    else if (!followUp?.sessionId || followUp.sessionId === sessionId) {
      set({ agentFollowUp: undefined })
    }
    if (!followUp || followUp.text.trim() !== sentText.trim()) return undefined
    if (followUp.sessionId && followUp.sessionId !== sessionId) return undefined
    return followUp.runId
  },
  setPromptLibraryOpen: (promptLibraryOpen) => set({ promptLibraryOpen }),
  setFocused: (focused) => set({ focused }),
  queueChatSend: (pendingChatSend) => set({ pendingChatSend }),
  clearPendingChatSend: () => set({ pendingChatSend: undefined }),
  selectionHandoffIds: [],
  /** Reject repeat deliveries across composer mounts without retaining unbounded receipts. */
  claimSelectionHandoff: (id) => {
    if (get().selectionHandoffIds.includes(id)) return false
    set((state) => ({
      selectionHandoffIds: [...state.selectionHandoffIds.slice(-63), id]
    }))
    return true
  },
  releaseSelectionHandoff: (id) =>
    set((state) => ({
      selectionHandoffIds: state.selectionHandoffIds.filter(
        (claimed) => claimed !== id
      )
    }))
}))

/** Park only inactive text drafts. They expire with this panel. */
const inactiveDrafts = new Map<
  string,
  Pick<ComposerState, "input" | "agentFollowUp" | "stagedSummaryPage">
>()

export const selectComposerDraft = (
  sessionId: string | null,
  created = false
) => {
  const { draftSessionId, input, agentFollowUp, stagedSummaryPage } =
    chatInputStore.getState()
  if (sessionId === draftSessionId) return
  if (draftSessionId && (input || stagedSummaryPage))
    inactiveDrafts.set(draftSessionId, {
      input,
      agentFollowUp,
      stagedSummaryPage
    })
  const next = sessionId ? inactiveDrafts.get(sessionId) : undefined
  if (sessionId) inactiveDrafts.delete(sessionId)
  // Adopt text typed before the first session exists into that session.
  chatInputStore.setState({
    draftSessionId: sessionId,
    stagedSummaryPage:
      next?.stagedSummaryPage ??
      (draftSessionId === null && created ? stagedSummaryPage : undefined),
    pageReadRequest: undefined,
    summaryPageFeedback: undefined,
    draftAdoptedBy:
      draftSessionId === null && created && sessionId ? sessionId : null,
    input: next?.input ?? (draftSessionId === null ? input : ""),
    agentFollowUp:
      next?.agentFollowUp ??
      (draftSessionId === null ? agentFollowUp : undefined)
  })
}

export const discardComposerDraft = (sessionId: string) => {
  inactiveDrafts.delete(sessionId)
}

/**
 * A delayed save may finish after the user switched chats or edited the draft.
 * The sent text and the sent page are cleared independently, each only when it
 * is still what was sent, so newer text or a newly staged page survives.
 */
export const clearSentDraft = (
  sessionId: string,
  submitted: string,
  sentPage?: StagedSummaryPage
) => {
  const state = chatInputStore.getState()
  if (sessionId === state.draftSessionId) {
    if (state.input === submitted) state.setInput("")
    if (sentPage && state.stagedSummaryPage === sentPage)
      chatInputStore.setState({ stagedSummaryPage: undefined })
    return
  }
  const parked = inactiveDrafts.get(sessionId)
  if (!parked) return
  if (parked.input === submitted) parked.input = ""
  if (sentPage && parked.stagedSummaryPage === sentPage)
    parked.stagedSummaryPage = undefined
  if (!parked.input && !parked.stagedSummaryPage && !parked.agentFollowUp)
    inactiveDrafts.delete(sessionId)
}

export const useReadingSummaryPage = () =>
  chatInputStore((state) => Boolean(state.pageReadRequest))

export const useChatInput = () => {
  return chatInputStore(
    useShallow((s) => ({
      input: s.input,
      setInput: s.setInput,
      appendInput: s.appendInput,
      stagedSummaryPage: s.stagedSummaryPage,
      readingPage: Boolean(s.pageReadRequest)
    }))
  )
}

export const useComposerUi = () =>
  chatInputStore(
    useShallow((state) => ({
      promptLibraryOpen: state.promptLibraryOpen,
      focused: state.focused,
      focusRequest: state.focusRequest,
      setPromptLibraryOpen: state.setPromptLibraryOpen,
      setFocused: state.setFocused
    }))
  )

export const usePendingChatSend = () =>
  chatInputStore(
    useShallow((state) => ({
      pendingChatSend: state.pendingChatSend,
      queueChatSend: state.queueChatSend,
      clearPendingChatSend: state.clearPendingChatSend
    }))
  )

/** The chat staged attachments belong to: the one whose draft the composer holds. */
export const useComposerScope = () =>
  chatInputStore((state) => state.draftSessionId ?? DRAFT_SCOPE)

/** Whether the chat on screen was just created from the no-chat composer and inherits its attachments. */
export const useComposerAdoptsDraft = () =>
  chatInputStore(
    (state) =>
      state.draftSessionId !== null &&
      state.draftAdoptedBy === state.draftSessionId
  )
