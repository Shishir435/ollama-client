import { chatSessionStore } from "@/features/sessions/stores/chat-session-store"
import { MESSAGE_KEYS } from "@/lib/constants/keys"
import { vectorDb } from "@/lib/embeddings/db"
import { getErrorMessage } from "@/lib/error-utils"
import { knowledgeDb } from "@/lib/knowledge/knowledge-sets"
import { logger } from "@/lib/logger"
import {
  flushChatHistory,
  getAllSessionsOrderedByRecency
} from "@/lib/repositories/chat-history"

type RuntimeMessage = { type?: string }

type FlushResponse =
  | { success: true }
  | { success: false; error: { status: number; message: string } }

interface SidepanelMessageDependencies {
  flush?: () => Promise<void>
  reload?: () => void
  closeDexie?: () => void
  reopenDexie?: () => void
  showImportedChats?: () => Promise<void>
}

const closeDexieHandles = (): void => {
  vectorDb.close()
  knowledgeDb.close()
}

const reopenDexieHandles = (): void => {
  void vectorDb.open().catch(() => undefined)
  void knowledgeDb.open().catch(() => undefined)
}

/**
 * Add chats another page imported to this panel's list. Only rows the panel
 * does not know are added, so the open chat, a running answer and a draft stay
 * as they are.
 */
export const showImportedChats = async (): Promise<void> => {
  const stored = await getAllSessionsOrderedByRecency()
  chatSessionStore.setState(({ hydrated, sessions }) => {
    /** A panel still loading reads the new rows itself. */
    if (!hydrated) return {}
    const known = new Set(sessions.map(({ id }) => id))
    const added = stored.filter(({ id }) => !known.has(id))
    return added.length > 0
      ? {
          sessions: [...sessions, ...added].sort(
            (a, b) => b.updatedAt - a.updatedAt
          )
        }
      : {}
  })
}

export const createSidepanelRuntimeMessageListener = (
  dependencies: SidepanelMessageDependencies = {}
) => {
  const flush = dependencies.flush ?? flushChatHistory
  const reload = dependencies.reload ?? (() => window.location.reload())
  const closeDexie = dependencies.closeDexie ?? closeDexieHandles
  const reopenDexie = dependencies.reopenDexie ?? reopenDexieHandles
  const showImported = dependencies.showImportedChats ?? showImportedChats

  // This listener must stay synchronous for messages it does not handle.
  // Declaring the listener `async` returns Promise<undefined> for every runtime
  // message, which claims unrelated RPC response channels before the background
  // can answer them.
  return (message: RuntimeMessage): Promise<FlushResponse> | undefined => {
    if (message.type === MESSAGE_KEYS.APP.RELOAD) {
      reload()
      return undefined
    }
    if (message.type === MESSAGE_KEYS.APP.CLOSE_DEXIE) {
      // A backup import is about to delete/recreate the Dexie databases;
      // close this context's handles so the delete is not blocked. The
      // import ends in runtime.reload(), which reopens everything fresh.
      try {
        closeDexie()
      } catch {
        // best effort — a closed or unopened handle is fine
      }
      return Promise.resolve({ success: true } as const)
    }
    if (message.type === MESSAGE_KEYS.APP.REOPEN_DEXIE) {
      // Import finished without a reload (partial failure); restore the
      // handles this context closed for the import.
      try {
        reopenDexie()
      } catch {
        // best effort
      }
      return Promise.resolve({ success: true } as const)
    }
    if (message.type === MESSAGE_KEYS.APP.CHATS_IMPORTED) {
      void showImported().catch((error: unknown) =>
        logger.warn("Imported chats appear on the next open", "Sidepanel", {
          error
        })
      )
      return undefined
    }
    if (message.type !== MESSAGE_KEYS.APP.FLUSH_SQLITE) return undefined

    return flush()
      .then(() => ({ success: true }) as const)
      .catch((error) => ({
        success: false as const,
        error: {
          status: 0,
          message: getErrorMessage(error)
        }
      }))
  }
}
