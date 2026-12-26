import type { PageIdentity } from "@ollama-client/contracts/context"
import { logger } from "@/lib/logger"
import { getContextOverrides } from "@/lib/repositories/chat-history"
import { readSetting } from "@/lib/storage/setting-access"
import { SETTINGS } from "@/lib/storage/settings"
import { workspaceFor, workspaceSwitch } from "@/lib/workspaces/catalog"
import type { ChatContextSwitch } from "@/types/chat"

const DEVICE_DEFAULT = {
  tabs: SETTINGS.TABS_ACCESS,
  knowledge: SETTINGS.USE_RAG,
  web: SETTINGS.WEB_SEARCH_ACTIVE
} as const

/** Pages the user unticked in this chat, which a follow-up may not read again. */
export const readStoppedPages = async (
  sessionId: string
): Promise<PageIdentity[]> =>
  (await getContextOverrides(sessionId)).stoppedPages ?? []

/**
 * One context switch as a chat has it: the chat's own choice when it made
 * one, otherwise the device default. Read from the stored session, never from
 * the request, so a stale panel cannot turn a source back on for a chat that
 * switched it off. A choice that cannot be read fails closed: the source is
 * off for this turn. Tab access is the exception to "the chat's choice wins":
 * the device setting is a permission the content script also enforces, so a
 * chat may narrow it but not turn it on while it is off.
 */
export const readChatContextSwitch = async (
  sessionId: string | undefined,
  key: ChatContextSwitch
): Promise<boolean> => {
  const device = Boolean(await readSetting(DEVICE_DEFAULT[key]))
  /** Tab access is a permission: a chat can switch it off, never past it on. */
  if (key === "tabs" && !device) return false
  if (sessionId) {
    try {
      const chosen = (await getContextOverrides(sessionId))[key]
      return workspaceSwitch(await workspaceFor(sessionId), key, chosen, device)
    } catch (error) {
      logger.warn(
        "Failed to read the chat's context switches; the source is off for this turn",
        "ChatContext",
        { key, name: error instanceof Error ? error.name : typeof error }
      )
      return false
    }
  }
  return device
}
