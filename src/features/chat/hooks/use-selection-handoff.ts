import type { RefObject } from "react"
import { useCallback, useEffect, useRef } from "react"
import { chatInputStore } from "@/features/chat/stores/chat-input-store"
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

/** What identifies a delivery, so only the one consumed is cleared. */
const handoffKey = (handoff: SelectionChatHandoff): string =>
  typeof handoff === "string"
    ? `text:${handoff}`
    : "kind" in handoff
      ? `context:${handoff.id}`
      : `chat:${handoff.sessionId}`

const isPending = async (handoff: SelectionChatHandoff): Promise<boolean> => {
  const pending = SelectionChatHandoffSchema.safeParse(
    await storage.get<unknown>(STORAGE_KEYS.BROWSER.PENDING_SELECTION_TEXT)
  )
  return pending.success && handoffKey(pending.data) === handoffKey(handoff)
}

/** Remove only the delivery being consumed, preserving a newer pending selection. */
const clearPendingHandoff = async (handoff: SelectionChatHandoff) => {
  if (await isPending(handoff))
    await storage.remove(STORAGE_KEYS.BROWSER.PENDING_SELECTION_TEXT)
}

/**
 * Hold a delivery across every open chat while `take` runs, which can be as long
 * as the user looks at the "leave this temporary chat?" question. A page that
 * had to wait is told so, because the delivery may be used up by then. A page
 * that closes gives its hold back, so the next one still gets the text.
 */
const holdHandoff = async (
  id: string,
  take: (waited: boolean) => Promise<void>
): Promise<void> => {
  const name = `ollama-client:selection-handoff:${id}`
  const taken = await navigator.locks.request(
    name,
    { ifAvailable: true },
    async (lock) => {
      if (!lock) return false
      await take(false)
      return true
    }
  )
  if (!taken) await navigator.locks.request(name, () => take(true))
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
      const id =
        typeof handoff === "string"
          ? undefined
          : "kind" in handoff
            ? handoff.id
            : handoff.sessionId
      const inTab = isChatTab()
      const isWaiting = async () =>
        !!(await storage.get(STORAGE_KEYS.BROWSER.PENDING_SELECTION_TEXT))
      if (!(await takesHandoff(isWaiting))) return
      const input = chatInputStore.getState()
      if (id && !input.claimSelectionHandoff(id)) return
      let applied = false
      const take = async (waited: boolean) => {
        if (
          waited ? !(await isPending(handoff)) : inTab && !(await isWaiting())
        )
          return
        if (typeof handoff !== "string" && "kind" in handoff) {
          /** Delivered to every window's panel; only the source window's takes it. */
          if (!inTab && handoff.windowId !== undefined) {
            const window = await browser.windows.getCurrent()
            if (window.id !== handoff.windowId) {
              input.releaseSelectionHandoff(handoff.id)
              return
            }
          }
          selectionContextStore.getState().add({
            id: handoff.id,
            text: handoff.text,
            title: handoff.title,
            url: handoff.url
          })
        } else if (typeof handoff === "string") {
          const last = lastAppend.current
          if (!(last?.text === handoff && Date.now() - last.at < 2000)) {
            lastAppend.current = { text: handoff, at: Date.now() }
            input.appendInput(selectionDraft(handoff))
          }
        } else {
          if (!inTab && handoff.windowId !== undefined) {
            const window = await browser.windows.getCurrent()
            if (window.id !== handoff.windowId) {
              input.releaseSelectionHandoff(handoff.sessionId)
              return
            }
          }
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
          if (
            chatSessionStore.getState().currentSessionId === handoff.sessionId
          ) {
            onNewChat()
            input.clearPendingChatSend()
            input.setInput(selectionDraft(handoff.text))
          } else {
            /** The user stayed in a temporary chat, so the text comes to it. */
            input.appendInput(selectionDraft(handoff.text))
            void sessions.deleteSession(handoff.sessionId)
          }
        }
        applied = true
        if (inTab) await focusOwnTab().catch(() => undefined)
        textareaRef.current?.focus()
        await clearPendingHandoff(handoff)
      }
      try {
        await (id ? holdHandoff(id, take) : take(false))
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
