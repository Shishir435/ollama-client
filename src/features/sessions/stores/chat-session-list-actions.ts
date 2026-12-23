import {
  assignChat,
  inWorkspace,
  loadWorkspaces,
  reloadWorkspaces,
  useWorkspaceStore
} from "@/features/workspaces/store"
import { addressedChat } from "@/lib/chat-tab"
import { isAppError } from "@/lib/error-utils"
import { logger } from "@/lib/logger"
import * as repo from "@/lib/repositories/chat-history"
import { getPagesUsedFromTabs } from "@/lib/repositories/turn-runs"
import { createTemporaryChatId, isTemporaryChatId } from "@/lib/temporary-chat"
import {
  chatWorkspaceKey,
  isWorkspaceUnavailable
} from "@/lib/workspaces/catalog"
import { requestSessionDelete } from "@/protocol/session-client"
import type { ChatSession, ChatSessionState } from "@/types"
import type { ChatSessionGet, ChatSessionSet } from "./chat-session-store-types"
import {
  confirmLeavingTemporaryChat,
  holdTemporaryChat,
  releaseTemporaryChat,
  wouldLoseTemporaryChat
} from "./temporary-chat"

/**
 * Whether a chat whose delete request failed is gone, or about to be.
 *
 * A timeout says nothing about the delete: the background received the
 * request and runs it to the end without its sender — the delete takes no
 * signal — so it is treated as done. Any other failure is settled by asking
 * storage whether the row is still there; a row that cannot be read either
 * is kept. Dropping a chat whose delete did fail costs nothing: its row is
 * still there and the next refresh lists it again. Keeping one whose delete
 * went through would show a chat that can no longer load.
 */
const deleteOutcomeAfterFailure = async (
  id: string,
  error: unknown
): Promise<"deleted" | "kept"> => {
  if (isAppError(error) && error.status === 408) return "deleted"
  try {
    return (await repo.getSession(id)) ? "kept" : "deleted"
  } catch {
    return "kept"
  }
}

/** The longest a chat title may be, matching the automatic title's cap. */
export const MAX_SESSION_TITLE_LENGTH = 100

/** Trimmed, single-line and capped; empty when nothing usable is left. */
export const normalizeSessionTitle = (title: string): string =>
  title.replace(/\s+/g, " ").trim().slice(0, MAX_SESSION_TITLE_LENGTH).trim()

/**
 * Title writes for one chat run in order, so the automatic title's check reads
 * the store only after any earlier manual save has finished.
 */
const titleWrites = new Map<string, Promise<unknown>>()
const inTitleOrder = <T>(id: string, run: () => Promise<T>): Promise<T> => {
  const next = (titleWrites.get(id) ?? Promise.resolve()).then(run, run)
  const tail = next.catch(() => undefined)
  titleWrites.set(id, tail)
  void tail.then(() => {
    if (titleWrites.get(id) === tail) titleWrites.delete(id)
  })
  return next
}

/** All mounted consumers share the initial history read. The store can be
 * populated by a refresh or a new draft while the database is opening. */
function createSessionLoader(set: ChatSessionSet, get: ChatSessionGet) {
  let pending: Promise<void> | undefined
  const load = async () => {
    await loadWorkspaces()
    const all = await repo.getAllSessionsOrderedByRecency()
    const current = get()
    if (current.hydrated) return
    if (current.sessions.length || current.currentSessionId) {
      const known = new Set(current.sessions.map((session) => session.id))
      set({
        sessions: [
          ...current.sessions,
          ...all.filter((session) => !known.has(session.id))
        ],
        hydrated: true
      })
      return
    }
    const asked = addressedChat()
    if (all.some((session) => session.id === asked)) {
      set({ sessions: all, hydrated: true })
      get().setCurrentSessionId(asked)
      return
    }
    const first = all.find((s) => inWorkspace(s))
    set({
      sessions: all,
      currentSessionId: first?.id ?? null,
      hasSession: !!first,
      hydrated: true
    })
    if (first) await get().loadSessionMessages(first.id)
  }
  return () => {
    if (pending) return pending
    if (get().sessions.length || get().hydrated) return Promise.resolve()
    pending = load().finally(() => {
      pending = undefined
    })
    return pending
  }
}

const emptySession = (id: string): ChatSession => {
  const now = Date.now()
  return {
    id,
    title: "New Chat",
    createdAt: now,
    updatedAt: now,
    messages: [],
    currentLeafId: undefined
  }
}

const openNewSession = (set: ChatSessionSet, session: ChatSession): void =>
  set((state) => ({
    sessions: [
      session,
      ...state.sessions.map((other) =>
        other.messages?.length ? { ...other, messages: [] } : other
      )
    ],
    highlightedMessage: null,
    hasMoreMessages: false,
    currentSessionId: session.id,
    hasSession: true
  }))

export const createChatSessionListActions = (
  set: ChatSessionSet,
  get: ChatSessionGet
): Pick<
  ChatSessionState,
  | "setCurrentSessionId"
  | "setHighlightedMessage"
  | "loadSessions"
  | "refreshSessions"
  | "createSession"
  | "createTemporarySession"
  | "deleteSession"
  | "renameSessionTitle"
  | "setSessionTitle"
  | "setSessionDisabledConnectors"
  | "setSessionContextSwitch"
  | "setSessionPagesStopped"
  | "togglePinSession"
  | "setSessionSystemPrompt"
  | "setSessionTags"
> => ({
  setCurrentSessionId: (id) => {
    if (id !== get().currentSessionId && wouldLoseTemporaryChat(get()))
      return confirmLeavingTemporaryChat(get()).then((leave) =>
        leave ? get().setCurrentSessionId(id) : undefined
      )
    if (id) {
      const { catalog, active } = useWorkspaceStore.getState()
      const assigned = chatWorkspaceKey(catalog, id)
      const owner = catalog.items.some((w) => w.id === assigned) ? assigned : ""
      if (owner !== active) useWorkspaceStore.setState({ active: owner })
    }
    set((state) => ({
      currentSessionId: id,
      hasSession: id !== null,
      highlightedMessage: null,
      hasMoreMessages: false,
      sessions: state.sessions.map((session) =>
        session.id !== id && session.messages?.length
          ? { ...session, messages: [] }
          : session
      )
    }))
    if (id) get().loadSessionMessages(id)
  },

  setHighlightedMessage: (message) => set({ highlightedMessage: message }),

  loadSessions: createSessionLoader(set, get),

  refreshSessions: async () => {
    const saved = await repo.getAllSessionsOrderedByRecency()
    const previousCurrent = get().currentSessionId
    /** An open temporary chat is in no saved list. */
    const all = [
      ...get().sessions.filter((session) => isTemporaryChatId(session.id)),
      ...saved
    ]
    const visible = all.filter((s) => inWorkspace(s))
    const stillExists = visible.some((s) => s.id === previousCurrent)
    const nextCurrent = stillExists ? previousCurrent : (visible[0]?.id ?? null)
    set({
      sessions: all,
      currentSessionId: nextCurrent,
      hasSession: !!nextCurrent,
      hydrated: true
    })
    if (nextCurrent) await get().loadSessionMessages(nextCurrent)
  },

  createSession: async () => {
    const left = get().currentSessionId
    if (left && !(await confirmLeavingTemporaryChat(get()))) return left
    const id = crypto.randomUUID()
    const newSession = emptySession(id)
    // Bind before publishing the session so a first turn cannot escape its policy.
    let { active } = useWorkspaceStore.getState()
    if (active)
      try {
        await assignChat(id, active)
      } catch (error) {
        if (!isWorkspaceUnavailable(error)) throw error
        /** Deleted in another window: start in Default instead of failing. */
        active = ""
        useWorkspaceStore.setState({ active })
        await reloadWorkspaces().catch(() => undefined)
      }
    try {
      await repo.addSession(newSession)
    } catch (error) {
      if (active) await assignChat(id, "")
      throw error
    }
    openNewSession(set, newSession)
    return id
  },

  createTemporarySession: async () => {
    const left = get().currentSessionId
    if (left && !(await confirmLeavingTemporaryChat(get()))) return left
    /** The id names the workspace for good, so one deleted elsewhere must not get in. */
    if (useWorkspaceStore.getState().active) await reloadWorkspaces()
    const id = createTemporaryChatId(useWorkspaceStore.getState().active)
    const newSession = emptySession(id)
    await holdTemporaryChat(id)
    try {
      await repo.addSession(newSession)
    } catch (error) {
      releaseTemporaryChat(id)
      throw error
    }
    openNewSession(set, newSession)
    return id
  },

  deleteSession: async (id: string) => {
    /**
     * The background owns the whole delete — runs, rows, files and vectors —
     * so a panel closed straight after this call cannot leave it half-done.
     * Called first, before anything here awaits: the request is posted
     * synchronously, which is what lets the Undo window commit from
     * `pagehide`.
     */
    try {
      /** A temporary chat has nothing stored: leaving it is the whole delete. */
      if (!isTemporaryChatId(id)) await requestSessionDelete(id)
    } catch (error) {
      const outcome = await deleteOutcomeAfterFailure(id, error)
      logger.warn("Chat delete request failed", "sessionDelete", {
        name: error instanceof Error ? error.name : typeof error,
        outcome
      })
      if (outcome === "kept") return
    }
    let switchedCurrent = false
    set((state) => {
      const remaining = state.sessions.filter((s) => s.id !== id)
      if (state.currentSessionId !== id) return { sessions: remaining }
      switchedCurrent = true
      const first = remaining.find((s) => inWorkspace(s))
      return {
        sessions: remaining.map((session) =>
          session !== first && session.messages?.length
            ? { ...session, messages: [] }
            : session
        ),
        highlightedMessage: null,
        hasMoreMessages: false,
        currentSessionId: first?.id ?? null,
        hasSession: !!first
      }
    })
    if (useWorkspaceStore.getState().catalog.membership[id])
      await assignChat(id, "")
    const newCurrentId = get().currentSessionId
    if (switchedCurrent && newCurrentId)
      await get().loadSessionMessages(newCurrentId)
  },

  renameSessionTitle: (id: string, title: string) =>
    inTitleOrder(id, async () => {
      /**
       * The automatic title. A chat the user named is never retitled from its
       * first message, whatever stale snapshot the caller decided from: the
       * check reads the store as it is now.
       */
      if (get().sessions.find((s) => s.id === id)?.titleSource === "manual") {
        return
      }
      await repo.updateSession(id, { title })
      set((state) => ({
        sessions: state.sessions.map((s) => (s.id === id ? { ...s, title } : s))
      }))
    }),

  setSessionTitle: (id: string, title: string) =>
    inTitleOrder(id, async () => {
      const normalized = normalizeSessionTitle(title)
      if (!normalized) return false
      await repo.updateSession(id, { title: normalized, titleSource: "manual" })
      set((state) => ({
        sessions: state.sessions.map((s) =>
          s.id === id ? { ...s, title: normalized, titleSource: "manual" } : s
        )
      }))
      return true
    }),

  setSessionDisabledConnectors: async (id: string, connectorIds: string[]) => {
    const normalized = Array.from(new Set(connectorIds)).sort()
    await repo.updateSession(id, { disabledConnectorIds: normalized })
    set((state) => ({
      sessions: state.sessions.map((s) => {
        if (s.id !== id) return s
        const { disabledConnectorIds: _previous, ...rest } = s
        return normalized.length > 0
          ? { ...rest, disabledConnectorIds: normalized }
          : rest
      })
    }))
  },

  setSessionContextSwitch: async (id, key, value) => {
    const apply = (contextOverrides: ChatSession["contextOverrides"]) =>
      set((state) => ({
        sessions: state.sessions.map((s) =>
          s.id === id ? { ...s, contextOverrides } : s
        )
      }))
    const previous = get().sessions.find((s) => s.id === id)?.contextOverrides
    /**
     * Shown at once, so a second press reads the value the first one chose
     * instead of the one still being saved.
     */
    apply({ ...previous, [key]: value })
    try {
      /** Merged in the database, not from this panel's copy, which may be stale. */
      apply(await repo.setContextSwitch(id, key, value))
    } catch (error) {
      apply(previous)
      throw error
    }
  },

  setSessionPagesStopped: async (id, { pages, tabIds = [], stopped }) => {
    const used =
      stopped && tabIds.length ? await getPagesUsedFromTabs(id, tabIds) : []
    const contextOverrides = await repo.setPagesStopped(
      id,
      [...pages, ...used],
      stopped
    )
    set((state) => ({
      sessions: state.sessions.map((s) =>
        s.id === id ? { ...s, contextOverrides } : s
      )
    }))
  },

  togglePinSession: async (id: string) => {
    const current = get().sessions.find((s) => s.id === id)
    if (!current) return
    const pinned = !current.pinned
    await repo.updateSession(id, { pinned })
    set((state) => ({
      sessions: state.sessions.map((s) => (s.id === id ? { ...s, pinned } : s))
    }))
  },

  setSessionSystemPrompt: async (id: string, systemPrompt: string) => {
    // Empty string clears the override (falls back to the model's prompt).
    const trimmed = systemPrompt.trim()
    const value = trimmed.length > 0 ? trimmed : undefined
    await repo.updateSession(id, { systemPrompt: value })
    set((state) => ({
      sessions: state.sessions.map((s) =>
        s.id === id ? { ...s, systemPrompt: value } : s
      )
    }))
  },

  setSessionTags: async (id: string, tags: string[]) => {
    const normalized = Array.from(
      new Set(tags.map((tag) => tag.trim()).filter(Boolean))
    ).slice(0, 12)
    await repo.updateSession(id, { tags: normalized })
    set((state) => ({
      sessions: state.sessions.map((session) =>
        session.id === id ? { ...session, tags: normalized } : session
      )
    }))
  }
})
