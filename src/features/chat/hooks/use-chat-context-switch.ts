import { useCallback } from "react"
import { useTranslation } from "react-i18next"
import {
  chatSessionStore,
  useChatSessions
} from "@/features/sessions/stores/chat-session-store"
import { createDraftSession } from "@/features/sessions/stores/draft-session"
import { useWorkspace } from "@/features/workspaces/store"
import { useSetting } from "@/hooks/use-setting"
import { toast } from "@/hooks/use-toast"
import { logger } from "@/lib/logger"
import { SETTINGS } from "@/lib/storage/settings"
import { workspaceSwitch } from "@/lib/workspaces/catalog"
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

/** Resolves once every switch clicked so far is saved, so a send can wait for them. */
export const contextSwitchesSaved = (): Promise<void> => queue

/** Save one of the chat's context choices after those made before it. */
export const saveContextChoice = (
  save: () => Promise<void>,
  onFailure?: () => void
): Promise<void> => {
  queue = queue.then(save).catch((error: unknown) => {
    logger.warn("Could not save the chat's context choice", "ChatContext", {
      name: error instanceof Error ? error.name : typeof error
    })
    onFailure?.()
  })
  return queue
}

/**
 * Save one switch for the chat open at the click. One save runs at a time so
 * quick clicks land in order. A first chat has no row yet; switching here
 * creates it through the creation sending shares, so both land on one chat.
 */
export const setChatContextSwitch = (
  key: ChatContextSwitch,
  value: boolean,
  onFailure?: () => void
): Promise<void> => {
  const target =
    chatSessionStore.getState().currentSessionId ?? createDraftSession()
  return saveContextChoice(async () => {
    const sessionId = await target
    await chatSessionStore
      .getState()
      .setSessionContextSwitch(sessionId, key, value)
  }, onFailure)
}

/**
 * One context switch as the open chat sees it: the chat's own choice when it
 * made one, otherwise the device default. Setting it changes this chat only.
 * Tab access is a permission the content script enforces device-wide, so while
 * it is off there the chat reads it as off whatever it chose; the third value
 * says whether the device allows it.
 */
export const useChatContextSwitch = (
  key: ChatContextSwitch
): readonly [boolean, (value: boolean) => Promise<void>, boolean] => {
  const [deviceDefault] = useSetting(DEVICE_DEFAULT[key])
  const device = Boolean(deviceDefault)
  const { sessions, currentSessionId } = useChatSessions(false)
  const chosen = sessions.find((session) => session.id === currentSessionId)
    ?.contextOverrides?.[key]
  const { t } = useTranslation()
  const set = useCallback(
    (value: boolean) =>
      setChatContextSwitch(key, value, () =>
        toast({ title: t("settings.write_failed"), variant: "destructive" })
      ),
    [key, t]
  )
  const value = workspaceSwitch(useWorkspace(), key, chosen, device)
  return [value, set, device] as const
}
