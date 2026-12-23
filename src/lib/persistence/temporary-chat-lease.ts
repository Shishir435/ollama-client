import { browser } from "@/lib/browser-api"
import { logger } from "@/lib/logger"
import { isTemporaryChatId } from "@/lib/temporary-chat"
import { ensurePersistenceHost } from "./client"

/**
 * A temporary chat lasts as long as the panel that opened it.
 *
 * The panel holds a port named after the chat. The browser closes that port
 * when the panel goes away, however it goes away, and the database owner then
 * forgets the chat. No cleanup has to run in a page that is already gone.
 */
const LEASE_PORT_PREFIX = "temporary-chat-lease/"

/**
 * How long the owner waits for the same panel to come back. A port can also
 * drop while the panel is open, and that must not cost the user the chat.
 */
export const LEASE_GRACE_MS = 1000
const RECONNECT_DELAY_MS = 100

/** The chat a lease port speaks for; undefined for every other port. */
export const leasedChatId = (portName: string): string | undefined => {
  if (!portName.startsWith(LEASE_PORT_PREFIX)) return undefined
  const chatId = portName.slice(LEASE_PORT_PREFIX.length)
  return isTemporaryChatId(chatId) ? chatId : undefined
}

/** Keep the chat alive until the returned function is called or the page closes. */
export const leaseTemporaryChat = async (
  chatId: string
): Promise<() => void> => {
  let released = false
  let port: ReturnType<typeof browser.runtime.connect> | undefined

  const connect = async (): Promise<void> => {
    await ensurePersistenceHost()
    if (released) return
    port = browser.runtime.connect({ name: `${LEASE_PORT_PREFIX}${chatId}` })
    port.onDisconnect.addListener(() => {
      if (released) return
      setTimeout(() => {
        connect().catch((error: unknown) =>
          logger.warn("Could not renew a temporary chat", "TemporaryChat", {
            error
          })
        )
      }, RECONNECT_DELAY_MS)
    })
  }

  await connect()
  return () => {
    released = true
    port?.disconnect()
  }
}
