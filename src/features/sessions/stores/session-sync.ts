import { loadStreamStore } from "@/features/chat/stores/load-stream-store"
import { logger } from "@/lib/logger"
import * as repo from "@/lib/repositories/chat-history"
import { isTemporaryChatId } from "@/lib/temporary-chat"
import type { ChatSession, ChatSessionState } from "@/types"

const CHANNEL_NAME = "ollama-client-chats-changed"

let channel: BroadcastChannel | null | undefined

const chatChannel = (): BroadcastChannel | null => {
  if (channel === undefined)
    channel =
      typeof BroadcastChannel === "undefined"
        ? null
        : new BroadcastChannel(CHANNEL_NAME)
  return channel
}

/** Tell the other open chats that stored history changed. This one is not told. */
const announce = (sessionId?: string): void => {
  /** No other surface can show a temporary chat. */
  if (isTemporaryChatId(sessionId)) return
  try {
    chatChannel()?.postMessage({ sessionId })
  } catch {
    /** A closed channel during teardown has no reader left to tell. */
  }
}

/** Run `listener` when another chat surface changed history. */
export const onChatsChangedElsewhere = (
  listener: (sessionId?: string) => void
): (() => void) => {
  const current = chatChannel()
  if (!current) return () => undefined
  const handler = (event: MessageEvent<{ sessionId?: string }>) =>
    listener(event.data?.sessionId)
  current.addEventListener("message", handler)
  return () => current.removeEventListener("message", handler)
}

const announcing =
  <Args extends unknown[], Result>(
    action: (...args: Args) => Promise<Result>
  ) =>
  async (...args: Args): Promise<Result> => {
    const result = await action(...args)
    announce(typeof args[0] === "string" ? args[0] : undefined)
    return result
  }

/**
 * Every store action that writes history, announcing after its write lands.
 * `updateMessage` is separate: most of its calls only redraw streamed text.
 */
export const announceWrites = <Actions extends Partial<ChatSessionState>>(
  actions: Actions
): Actions => {
  const announced = { ...actions }
  for (const name of [
    "createSession",
    "deleteSession",
    "renameSessionTitle",
    "setSessionTitle",
    "setSessionDisabledConnectors",
    "setSessionContextSwitch",
    "togglePinSession",
    "setSessionSystemPrompt",
    "setSessionTags",
    "addMessage",
    "forkMessage",
    "navigateToNode",
    "deleteMessage"
  ] as const) {
    const action = announced[name]
    if (action)
      Object.assign(announced, {
        [name]: announcing(action as (...args: unknown[]) => Promise<unknown>)
      })
  }
  const { updateMessage } = actions
  if (updateMessage)
    announced.updateMessage = async (id, updates, skipDb) => {
      await updateMessage(id, updates, skipDb)
      if (!skipDb) announce()
    }
  return announced
}

/**
 * Keep what this surface has loaded, and chats it made or removed meanwhile. An
 * open temporary chat is in no saved list.
 */
const mergeSessions = (
  stored: ChatSession[],
  before: Set<string>,
  state: ChatSessionState
): ChatSession[] => {
  const held = new Map(state.sessions.map((session) => [session.id, session]))
  const storedIds = new Set(stored.map((session) => session.id))
  return [
    ...state.sessions.filter(
      (session) =>
        !storedIds.has(session.id) &&
        (!before.has(session.id) || isTemporaryChatId(session.id))
    ),
    ...stored.flatMap((session) => {
      const mine = held.get(session.id)
      if (!mine) return before.has(session.id) ? [] : [session]
      return session.id === state.currentSessionId
        ? {
            ...session,
            messages: mine.messages,
            currentLeafId: mine.currentLeafId
          }
        : session
    })
  ]
}

interface SessionStore {
  getState: () => ChatSessionState
  setState: (partial: Partial<ChatSessionState>) => void
}

const readFromStorage = async (
  store: SessionStore,
  changed?: string
): Promise<void> => {
  if (!store.getState().hydrated) return
  const before = new Set(store.getState().sessions.map(({ id }) => id))
  const stored = await repo.getAllSessionsOrderedByRecency()
  const state = store.getState()
  const current = state.currentSessionId
  store.setState({ sessions: mergeSessions(stored, before, state) })
  if (!current) return
  if (
    !isTemporaryChatId(current) &&
    before.has(current) &&
    !stored.some(({ id }) => id === current)
  ) {
    await store.getState().refreshSessions()
    return
  }
  /** Mid-answer the streamed text is newer than the stored row. */
  const { isLoading, isStreaming } = loadStreamStore.getState()
  if (isLoading || isStreaming) return
  if (changed === undefined || changed === current)
    await store.getState().loadSessionMessages(current, { refresh: true })
}

let queue: Promise<void> = Promise.resolve()

/** Read history another surface changed. Reads run in order, so the last one wins. */
export const syncFromStorage = (
  store: SessionStore,
  changed?: string
): Promise<void> => {
  queue = queue
    .then(() => readFromStorage(store, changed))
    .catch((error) =>
      logger.warn("Could not read chats changed elsewhere", "SessionSync", {
        error
      })
    )
  return queue
}
