import { logger } from "@/lib/logger"
import { getContextOverrides } from "@/lib/repositories/chat-history"
import { readSetting } from "@/lib/storage/setting-access"
import { SETTINGS } from "@/lib/storage/settings"
import type { ChatContextSwitch } from "@/types/chat"

const DEVICE_DEFAULT = {
  tabs: SETTINGS.TABS_ACCESS,
  knowledge: SETTINGS.USE_RAG,
  web: SETTINGS.WEB_SEARCH_ACTIVE
} as const

/**
 * One context switch as a chat has it: the chat's own choice when it made
 * one, otherwise the device default. Read from the stored session, never from
 * the request, so a stale panel cannot turn a source back on for a chat that
 * switched it off. A choice that cannot be read fails closed: the source is
 * off for this turn.
 */
export const readChatContextSwitch = async (
  sessionId: string | undefined,
  key: ChatContextSwitch
): Promise<boolean> => {
  if (sessionId) {
    try {
      const chosen = (await getContextOverrides(sessionId))[key]
      if (chosen !== undefined) return chosen
    } catch (error) {
      logger.warn(
        "Failed to read the chat's context switches; the source is off for this turn",
        "ChatContext",
        { key, name: error instanceof Error ? error.name : typeof error }
      )
      return false
    }
  }
  return Boolean(await readSetting(DEVICE_DEFAULT[key]))
}
