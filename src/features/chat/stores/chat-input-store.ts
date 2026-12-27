import { create } from "zustand"
import { useShallow } from "zustand/react/shallow"
import type {
  StagedSummaryPage,
  SummaryPageFeedback
} from "@/features/chat/lib/summary-page"
import { DRAFT_SCOPE } from "@/hooks/use-scoped-state"
import type { ChatInput } from "@/types"

interface ComposerState extends ChatInput {
  hasStagedAttachments?: boolean
  omittedImages?: string[]
  draftSessionId: string | null
  stagedSummaryPage?: StagedSummaryPage
  pageReadRequest?: symbol
  /** Whether the page being read is a video, whose captions take longer. */
  readingVideo?: boolean
  summaryPageFeedback?: SummaryPageFeedback
  /**
   * The chat created out of the no-chat composer, which inherits what was
   * staged there. Opening an existing chat inherits nothing: attachments
   * staged for a new conversation must never be sent into an old one.
   */
  draftAdoptedBy: string | null
  promptLibraryOpen: boolean
  /** Set by a failed message to open the context panel with a compacted draft. */
  compactRequested?: boolean
  focused: boolean
  pendingChatSend?: string
  /**
   * Bumped to ask the composer for the caret. A counter rather than a flag,
   * so two requests in a row are two requests — something outside the input
   * (a run's card offering to ask about it) has no ref to focus through.
   */
  focusRequest: number
  requestFocus: () => void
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

/** Components subscribe through this name: React Compiler caches a call it cannot tell is a hook. */
export const useChatInputStore = chatInputStore

/** Park only inactive text drafts. They expire with this panel. */
const inactiveDrafts = new Map<
  string,
  Pick<ComposerState, "input" | "stagedSummaryPage">
>()

/** A new chat asked for from another chat, until it is on screen or has failed. */
let openingChat:
  | { from: string; composerWasEmpty: boolean; opened: Promise<boolean> }
  | undefined

/**
 * Runs `open` as the opening of a new chat. Saving the chat takes a moment, and
 * what is typed into an empty composer meanwhile is meant for the new chat.
 */
export const whileOpeningChat = (
  open: () => Promise<string>
): Promise<string> => {
  const { draftSessionId, input, stagedSummaryPage, hasStagedAttachments } =
    chatInputStore.getState()
  const opening = open()
  /** Without a chat the composer's draft already goes to the one created. */
  if (!draftSessionId) return opening
  const current = {
    from: draftSessionId,
    composerWasEmpty: !input && !stagedSummaryPage && !hasStagedAttachments,
    opened: opening.then(
      (id) => id !== draftSessionId,
      () => false
    )
  }
  openingChat = current
  const done = () => {
    if (openingChat === current) openingChat = undefined
  }
  void current.opened.then(done)
  return opening
}

export const isOpeningChat = (): boolean => openingChat !== undefined

/**
 * Resolves once no new chat is being opened: true when a send asked for
 * meanwhile may go into the chat then on screen. It may not when the composer
 * held something of the old chat, whose text or files would go along.
 */
export const newChatOpened = async (): Promise<boolean> => {
  const opening = openingChat
  if (!opening) return true
  return (await opening.opened) && opening.composerWasEmpty
}

export const selectComposerDraft = (
  sessionId: string | null,
  created = false,
  isNew = created
) => {
  const { draftSessionId, input, stagedSummaryPage } = chatInputStore.getState()
  if (sessionId === draftSessionId) return
  const typedForNewChat =
    isNew &&
    openingChat?.composerWasEmpty === true &&
    openingChat.from === draftSessionId
  if (draftSessionId && !typedForNewChat && (input || stagedSummaryPage))
    inactiveDrafts.set(draftSessionId, {
      input,
      stagedSummaryPage
    })
  const next = sessionId ? inactiveDrafts.get(sessionId) : undefined
  if (sessionId) inactiveDrafts.delete(sessionId)
  // Adopt text typed before the first session exists into that session.
  chatInputStore.setState({
    draftSessionId: sessionId,
    omittedImages: undefined,
    compactRequested: undefined,
    stagedSummaryPage:
      next?.stagedSummaryPage ??
      (draftSessionId === null && created ? stagedSummaryPage : undefined),
    pageReadRequest: undefined,
    summaryPageFeedback: undefined,
    draftAdoptedBy:
      draftSessionId === null && created && sessionId ? sessionId : null,
    input:
      next?.input ?? (draftSessionId === null || typedForNewChat ? input : "")
  })
}

/** Leave text for a chat that is not open; it is there when the chat is opened. */
export const addToInactiveDraft = (sessionId: string, text: string) => {
  const parked = inactiveDrafts.get(sessionId)
  inactiveDrafts.set(sessionId, {
    stagedSummaryPage: parked?.stagedSummaryPage,
    input: (parked?.input ?? "") + text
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
  if (!parked.input && !parked.stagedSummaryPage)
    inactiveDrafts.delete(sessionId)
}

/** What a click on Summarize is reading at the moment. */
export const useReadingSummaryPage = (): "page" | "video" | undefined =>
  useChatInputStore((state) =>
    state.pageReadRequest ? (state.readingVideo ? "video" : "page") : undefined
  )

export const useChatInput = () => {
  return useChatInputStore(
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
  useChatInputStore(
    useShallow((state) => ({
      promptLibraryOpen: state.promptLibraryOpen,
      focused: state.focused,
      focusRequest: state.focusRequest,
      setPromptLibraryOpen: state.setPromptLibraryOpen,
      setFocused: state.setFocused
    }))
  )

export const usePendingChatSend = () =>
  useChatInputStore(
    useShallow((state) => ({
      pendingChatSend: state.pendingChatSend,
      queueChatSend: state.queueChatSend,
      clearPendingChatSend: state.clearPendingChatSend
    }))
  )

/** The chat staged attachments belong to: the one whose draft the composer holds. */
export const useComposerScope = () =>
  useChatInputStore((state) => state.draftSessionId ?? DRAFT_SCOPE)

/** Whether the chat on screen was just created from the no-chat composer and inherits its attachments. */
export const useComposerAdoptsDraft = () =>
  useChatInputStore(
    (state) =>
      state.draftSessionId !== null &&
      state.draftAdoptedBy === state.draftSessionId
  )
