import { useCallback } from "react"
import {
  chatSessionStore,
  useChatSessions
} from "@/features/sessions/stores/chat-session-store"
import { useSetting } from "@/hooks/use-setting"
import { logger } from "@/lib/logger"
import { SETTINGS } from "@/lib/storage/settings"
import type { ChatContextSwitch } from "@/types/chat"

/**
 * The device setting each switch falls back to. These stay the defaults a new
 * chat starts from; the options page and its shortcuts still change them.
 */
const DEVICE_DEFAULT = {
  tabs: SETTINGS.TABS_ACCESS,
  knowledge: SETTINGS.USE_RAG,
  web: SETTINGS.WEB_SEARCH_ACTIVE
} as const

let queue: Promise<void> = Promise.resolve()
let draft: Promise<string> | null = null

/**
 * Save one switch for the chat open at the click. One save runs at a time so
 * quick clicks land in order. A first chat has no row yet; switching here
 * creates it, as the connector picker does, and every click made before it
 * exists waits for that same creation.
 */
export const setChatContextSwitch = (
  key: ChatContextSwitch,
  value: boolean
): Promise<void> => {
  const clicked = chatSessionStore.getState().currentSessionId
  const target =
    clicked ??
    (draft ??= queue
      .then(() => chatSessionStore.getState().createSession())
      .finally(() => {
        draft = null
      }))
  if (clicked) draft = null
  queue = queue
    .then(async () => {
      const sessionId = await target
      await chatSessionStore
        .getState()
        .setSessionContextSwitch(sessionId, key, value)
    })
    .catch((error: unknown) => {
      logger.warn("Could not save the chat's context switch", "ChatContext", {
        key,
        name: error instanceof Error ? error.name : typeof error
      })
    })
  return queue
}

/**
 * One context switch as the open chat sees it: the chat's own choice when it
 * made one, otherwise the device default. Setting it changes this chat only.
 */
export const useChatContextSwitch = (
  key: ChatContextSwitch
): readonly [boolean, (value: boolean) => Promise<void>] => {
  const [deviceDefault] = useSetting(DEVICE_DEFAULT[key])
  const { sessions, currentSessionId } = useChatSessions(false)
  const chosen = sessions.find((session) => session.id === currentSessionId)
    ?.contextOverrides?.[key]
  const set = useCallback(
    (value: boolean) => setChatContextSwitch(key, value),
    [key]
  )
  return [chosen ?? Boolean(deviceDefault), set] as const
}
