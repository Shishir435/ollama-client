import type { RefObject } from "react"
import { useCallback, useEffect, useRef } from "react"
import {
  isHandoffTaken,
  recordHandoffTaken
} from "@/features/chat/lib/taken-handoffs"
import {
  addToInactiveDraft,
  chatInputStore
} from "@/features/chat/stores/chat-input-store"
import { selectionContextStore } from "@/features/chat/stores/selection-context-store"
import { chatSessionStore } from "@/features/sessions/stores/chat-session-store"
import { assignChat, useWorkspaceStore } from "@/features/workspaces/store"
import { browser } from "@/lib/browser-api"
import { focusOwnTab, isChatTab, takesHandoff } from "@/lib/chat-tab"
import { MESSAGE_KEYS, STORAGE_KEYS } from "@/lib/constants"
import { getPlasmoStorageForKey } from "@/lib/plasmo-global-storage"
import {
  type SelectionChatHandoff,
  SelectionChatHandoffSchema
} from "@/protocol/selection-handoff"

const storage = getPlasmoStorageForKey(
  STORAGE_KEYS.BROWSER.PENDING_SELECTION_TEXT
)

/** What a stored delivery is known by. Text that could not be stored has none. */
const handoffId = (handoff: SelectionChatHandoff): string | undefined =>
  typeof handoff === "string"
    ? undefined
    : "kind" in handoff
      ? handoff.id
      : handoff.sessionId

const isPending = async (handoff: SelectionChatHandoff): Promise<boolean> => {
  const pending = SelectionChatHandoffSchema.safeParse(
    await storage.get<unknown>(STORAGE_KEYS.BROWSER.PENDING_SELECTION_TEXT)
  )
  return pending.success && handoffId(pending.data) === handoffId(handoff)
}

/** Remove only the delivery being consumed, preserving a newer pending selection. */
const clearPendingHandoff = async (handoff: SelectionChatHandoff) => {
  if (await isPending(handoff))
    await storage.remove(STORAGE_KEYS.BROWSER.PENDING_SELECTION_TEXT)
}

/** Keep legacy quote formatting while the new-chat handoff gets a clean composer. */
const selectionDraft = (text: string) => {
  const breakAt = text.indexOf("\n\n")
  return breakAt === -1
    ? `> ${text.split("\n").join("\n> ")}\n`
    : `> ${text.slice(0, breakAt).split("\n").join("\n> ")}\n\n${text.slice(breakAt + 2).trim()}`
}

/** Consume storage, port and runtime deliveries once; the background creates new sessions. */
export function useSelectionHandoff({
  textareaRef,
  onNewChat,
  onError
}: {
  textareaRef: RefObject<HTMLTextAreaElement | null>
  onNewChat: () => void
  onError: () => void
}) {
  const lastAppend = useRef<{ text: string; at: number } | null>(null)
  const consume = useCallback(
    async (raw: unknown) => {
      const parsed = SelectionChatHandoffSchema.safeParse(raw)
      if (!parsed.success) return
      const handoff = parsed.data
      const id = handoffId(handoff)
      const inTab = isChatTab()
      const isWaiting = async () =>
        !!(await storage.get(STORAGE_KEYS.BROWSER.PENDING_SELECTION_TEXT))
      if (!(await takesHandoff(isWaiting))) return
      const input = chatInputStore.getState()
      if (id && !input.claimSelectionHandoff(id)) return
      let applied = false
      const take = async () => {
        /** Another chat may have used it since this page was told of it. */
        if (id && (await isHandoffTaken(id))) return
        /** Delivered to every window's panel; only the source window's takes it. */
        if (
          id &&
          typeof handoff !== "string" &&
          !inTab &&
          handoff.windowId !== undefined
        ) {
          const window = await browser.windows.getCurrent()
          if (window.id !== handoff.windowId) {
            input.releaseSelectionHandoff(id)
            return
          }
        }
        if (typeof handoff === "string") {
          const last = lastAppend.current
          if (!(last?.text === handoff && Date.now() - last.at < 2000)) {
            lastAppend.current = { text: handoff, at: Date.now() }
            input.appendInput(selectionDraft(handoff))
          }
        } else if ("kind" in handoff && handoff.kind === "quote") {
          await recordHandoffTaken(handoff.id)
          input.appendInput(selectionDraft(handoff.text))
        } else if ("kind" in handoff) {
          await recordHandoffTaken(handoff.id)
          selectionContextStore.getState().add({
            id: handoff.id,
            text: handoff.text,
            title: handoff.title,
            url: handoff.url
          })
        } else {
          await chatSessionStore.getState().refreshSessions()
          const sessions = chatSessionStore.getState()
          if (
            !sessions.sessions.some(
              (session) => session.id === handoff.sessionId
            )
          ) {
            await clearPendingHandoff(handoff)
            throw new Error("Selection chat unavailable")
          }
          const { active, catalog } = useWorkspaceStore.getState()
          if (active && !catalog.membership[handoff.sessionId])
            await assignChat(handoff.sessionId, active)
          await sessions.setCurrentSessionId(handoff.sessionId)
          /** Decided here: the user can open another chat while the use is recorded. */
          const answeredIn = chatSessionStore.getState().currentSessionId
          await recordHandoffTaken(handoff.sessionId)
          const current = chatSessionStore.getState().currentSessionId
          const text = selectionDraft(handoff.text)
          if (current === handoff.sessionId) {
            onNewChat()
            input.clearPendingChatSend()
            input.setInput(text)
          } else if (current === answeredIn) {
            /** The user stayed in a temporary chat, so the text comes to it. */
            input.appendInput(text)
            void sessions.deleteSession(handoff.sessionId)
          } else {
            addToInactiveDraft(handoff.sessionId, text)
          }
        }
        applied = true
        if (inTab) await focusOwnTab().catch(() => undefined)
        textareaRef.current?.focus()
        await clearPendingHandoff(handoff)
      }
      try {
        /**
         * Held across every open chat, which can be as long as the user looks at
         * the "leave this temporary chat?" question. A page that closes gives
         * its hold back, so the next one still gets the text.
         */
        await (id
          ? navigator.locks.request(
              `ollama-client:selection-handoff:${id}`,
              take
            )
          : take())
      } catch {
        if (!applied) {
          if (id) input.releaseSelectionHandoff(id)
          onError()
        }
      }
    },
    [onError, onNewChat, textareaRef]
  )

  useEffect(() => {
    void storage
      .get<unknown>(STORAGE_KEYS.BROWSER.PENDING_SELECTION_TEXT)
      .then(consume)
      .catch(onError)
    const watch = {
      [STORAGE_KEYS.BROWSER.PENDING_SELECTION_TEXT]: (change: {
        newValue?: unknown
      }) => {
        if (change.newValue) void consume(change.newValue)
      }
    }
    storage.watch(watch)
    const port = browser.runtime.connect({
      name: MESSAGE_KEYS.BROWSER.SELECTION_BRIDGE_PORT
    })
    const receive = (raw: unknown) => {
      if (!raw || typeof raw !== "object") return
      const message = raw as {
        type?: unknown
        payload?: unknown
        fromBackground?: unknown
      }
      if (
        message.type === MESSAGE_KEYS.BROWSER.ADD_SELECTION_TO_CHAT &&
        message.fromBackground === true
      )
        void consume(message.payload)
    }
    port.onMessage.addListener(receive)
    browser.runtime.onMessage.addListener(receive)
    return () => {
      storage.unwatch(watch)
      port.onMessage.removeListener(receive)
      port.disconnect()
      browser.runtime.onMessage.removeListener(receive)
    }
  }, [consume, onError])
}
