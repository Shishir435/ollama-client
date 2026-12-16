import { z } from "zod"
import { browser } from "@/lib/browser-api"
import { STORAGE_KEYS } from "@/lib/constants"
import { feedbackService } from "@/lib/embeddings/feedback-service"
import { getAllResetKeys } from "@/lib/get-all-reset-keys"
import { logger } from "@/lib/logger"
import {
  plasmoDeviceStorage,
  plasmoSyncStorage,
  removePlasmoStoredValue
} from "@/lib/plasmo-global-storage"
import {
  resetProviderStorageUnlocked,
  withProviderPersistenceLock
} from "@/lib/providers/provider-secret-store"
import {
  clearModelPreferences,
  type ModelPreferenceKind
} from "@/lib/repositories/model-preferences"
import { clearSettingChanges } from "@/lib/settings-history/settings-history"
import { resetSQLiteDatabase } from "@/lib/sqlite/db"
import { settingWriteLockName } from "@/lib/storage/setting-access"
import { withStorageWriteLock } from "@/lib/storage/storage-write-lock"

export type ResetKey =
  | Extract<keyof ReturnType<typeof getAllResetKeys>, string>
  | "all"

const ResetKeySchema = z
  .string()
  .refine(
    (value): value is ResetKey =>
      value === "all" || Object.hasOwn(getAllResetKeys(), value),
    "Unknown reset key"
  )
const SidePanelWindowIdsSchema = z.array(z.number().int().nonnegative())
const PendingResetSchema = z.object({
  key: ResetKeySchema,
  reopenUrl: z.string().min(1).optional(),
  sidePanelWindowIds: SidePanelWindowIdsSchema.optional()
})
const ReopenOptionsSchema = z.object({
  url: z.string().min(1),
  sidePanelWindowIds: SidePanelWindowIdsSchema.optional()
})
const ResetFailureRecordSchema = z.object({
  key: ResetKeySchema,
  error: z.string(),
  at: z.number().finite().nonnegative()
})

/**
 * Destructive resets (chat database, full wipe) must not run while extension
 * pages hold IndexedDB handles: deleteDatabase blocks on open connections and
 * re-initialization then fails mid-delete. The flow is therefore: persist a
 * pending-reset flag, runtime.reload() the whole extension (closing every
 * page), and execute the reset from the fresh background worker before
 * anything else touches the database. The options page is reopened afterward
 * so the reload does not look like a crash.
 */

interface PendingReset {
  key: ResetKey
  reopenUrl?: string
  sidePanelWindowIds?: number[]
}

interface ReopenOptions {
  url: string
  sidePanelWindowIds?: number[]
}

/**
 * Which browser windows had the side panel open when the reload was
 * scheduled. chrome.runtime.getContexts is Chromium 116+; elsewhere (or on
 * failure) reopening is simply skipped.
 */
const getOpenSidePanelWindowIds = async (): Promise<number[]> => {
  try {
    const getContexts = (
      chrome.runtime as unknown as {
        getContexts?: (filter: {
          contextTypes: string[]
        }) => Promise<{ windowId?: number }[]>
      }
    ).getContexts
    if (!getContexts) return []
    const contexts = await getContexts({ contextTypes: ["SIDE_PANEL"] })
    return contexts
      .map((context) => context.windowId)
      .filter((id): id is number => typeof id === "number" && id >= 0)
  } catch {
    return []
  }
}

/**
 * Per-model preferences live in the chat database but belong to a settings
 * module: a chat-history reset carries them across, and the module's own
 * reset clears them alongside its storage keys.
 */
const MODEL_PREFERENCE_KINDS_BY_MODULE: Partial<
  Record<string, readonly ModelPreferenceKind[]>
> = {
  PROVIDER: ["config", "capabilities"],
  TOOLS: ["tools"]
}

/**
 * Drop vectors and indexing state derived from chat messages. Needed whenever
 * the chat database is replaced: message ids can be reused by the new image.
 */
export const clearChatVectorState = async (): Promise<void> => {
  const { vectorDb } = await import("@/lib/embeddings/db")
  const { applyVectorStorageChanges } =
    await import("@/lib/embeddings/vector-storage-stats")
  await vectorDb.transaction(
    "rw",
    [
      vectorDb.vectors,
      vectorDb.vectorStats,
      vectorDb.messageState,
      vectorDb.deletedSessions
    ],
    async () => {
      const chatVectors = await vectorDb.vectors
        .where("metadata.type")
        .equals("chat")
        .toArray()
      const chatIds = chatVectors
        .map((vector) => vector.id)
        .filter((id): id is number => id !== undefined)
      if (chatIds.length > 0) {
        await vectorDb.vectors.bulkDelete(chatIds)
        await applyVectorStorageChanges(
          vectorDb.vectorStats,
          chatVectors.map((before) => ({ before }))
        )
      }
      await vectorDb.messageState.clear()
      await vectorDb.deletedSessions.clear()
    }
  )
}

/**
 * Execute a reset immediately in the current context. Safe for
 * non-destructive module resets from any page; destructive keys ("all",
 * "CHAT_SESSIONS") should go through scheduleDestructiveReset() instead.
 */
export const performAppReset = async (key: ResetKey): Promise<void> => {
  const parsedKey = ResetKeySchema.safeParse(key)
  if (!parsedKey.success) throw new Error(`Invalid reset key: ${String(key)}`)
  key = parsedKey.data
  const allKeys = getAllResetKeys()

  if (key === "all" || key === "CHAT_SESSIONS") {
    await resetSQLiteDatabase(key === "CHAT_SESSIONS")
    // Destructive resets run after extension reload, with no old indexing writers.
    // Reset derived chat state too: SQLite may reuse message ids in the new image.
    if (key === "all") {
      const { vectorDb } = await import("@/lib/embeddings/db")
      const { emptyVectorStorageStats } =
        await import("@/lib/embeddings/vector-storage-stats")
      await vectorDb.transaction(
        "rw",
        [
          vectorDb.vectors,
          vectorDb.vectorStats,
          vectorDb.messageState,
          vectorDb.deletedSessions,
          vectorDb.embeddingRebuild,
          vectorDb.embeddingState
        ],
        async () => {
          await vectorDb.vectors.clear()
          await vectorDb.vectorStats.put(emptyVectorStorageStats())
          await vectorDb.embeddingRebuild.clear()
          await vectorDb.embeddingState.clear()
          await vectorDb.messageState.clear()
          await vectorDb.deletedSessions.clear()
        }
      )
      const { knowledgeDb } = await import("@/lib/knowledge/knowledge-sets")
      await knowledgeDb.transaction(
        "rw",
        [knowledgeDb.knowledgeSets, knowledgeDb.knowledgeFiles],
        async () => {
          await knowledgeDb.knowledgeSets.clear()
          await knowledgeDb.knowledgeFiles.clear()
        }
      )
    } else {
      await clearChatVectorState()
    }
  }

  if (key === "all" || key === "APP_SETTINGS") {
    const { resetVideoNotesPrompt } =
      await import("@/lib/storage/video-notes-prompt")
    await resetVideoNotesPrompt()
  }

  if (key === "all" || key === "FEEDBACK") {
    await feedbackService.clearAllFeedback()
  }

  if (key === "all") {
    await withProviderPersistenceLock(async () => {
      await resetProviderStorageUnlocked(allKeys.PROVIDER || [])
      await plasmoSyncStorage.clear()
      await plasmoDeviceStorage.clear()
    })
    if (typeof sessionStorage !== "undefined") {
      sessionStorage.clear()
    }
    await clearSettingChanges()
  } else if (key !== "CHAT_SESSIONS" && key !== "FEEDBACK") {
    const keysToRemove = allKeys[key] || []
    if (keysToRemove.length > 0) {
      if (key === "PROVIDER") {
        await withProviderPersistenceLock(() =>
          resetProviderStorageUnlocked(keysToRemove)
        )
      } else {
        await Promise.all(
          keysToRemove.map((storageKey) =>
            withStorageWriteLock(settingWriteLockName(storageKey), () =>
              removePlasmoStoredValue(storageKey)
            )
          )
        )
      }
    }
    const preferenceKinds = MODEL_PREFERENCE_KINDS_BY_MODULE[key]
    if (preferenceKinds) await clearModelPreferences(preferenceKinds)
  }
}

/**
 * Persist the reset request and restart the whole extension. The background
 * worker picks the flag up on boot via resumePendingAppLifecycle().
 */
export const scheduleDestructiveReset = async (
  key: ResetKey,
  reopenUrl?: string
): Promise<void> => {
  const pending: PendingReset = PendingResetSchema.parse({
    key,
    reopenUrl,
    sidePanelWindowIds: await getOpenSidePanelWindowIds()
  })
  await browser.storage.local.set({
    [STORAGE_KEYS.APP_LIFECYCLE.PENDING_RESET]: pending
  })
  browser.runtime.reload()
}

/**
 * Restart the whole extension and reopen the given options URL afterward.
 * Used by flows (backup import) that changed persisted state under every
 * context and need a clean restart without looking like a crash.
 */
export const scheduleReloadWithReopen = async (url: string): Promise<void> => {
  const reopen: ReopenOptions = ReopenOptionsSchema.parse({
    url,
    sidePanelWindowIds: await getOpenSidePanelWindowIds()
  })
  await browser.storage.local.set({
    [STORAGE_KEYS.APP_LIFECYCLE.REOPEN_OPTIONS]: reopen
  })
  browser.runtime.reload()
}

/**
 * Restore the chat surface after a self-reload. chrome.sidePanel.open()
 * requires a user gesture (verified empirically: it rejects from a fresh
 * worker), so the native panel is attempted first for the day Chrome relaxes
 * this, and the extension's existing popup-window chat surface is the
 * fallback. One popup at most, however many windows had panels.
 */
const reopenChatSurface = async (windowIds: number[]): Promise<void> => {
  if (windowIds.length === 0) return
  const sidePanel = (
    chrome as unknown as {
      sidePanel?: { open: (options: { windowId: number }) => Promise<void> }
    }
  ).sidePanel
  if (sidePanel) {
    try {
      await sidePanel.open({ windowId: windowIds[0] })
      return
    } catch {
      // No user gesture available from a fresh worker; fall through.
    }
  }
  try {
    await browser.windows.create({
      url: browser.runtime.getURL("sidepanel.html"),
      type: "popup",
      width: 420,
      height: 640
    })
  } catch (error) {
    logger.warn("Failed to reopen chat surface after reload", "AppReset", {
      error
    })
  }
}

const reopenOptionsPage = async (url: string | undefined): Promise<void> => {
  try {
    if (url) {
      await browser.tabs.create({ url })
      return
    }
    await browser.runtime.openOptionsPage()
  } catch (error) {
    logger.warn("Failed to reopen options page after reload", "AppReset", {
      error
    })
  }
}

/**
 * Background-boot hook: finish a scheduled destructive reset and/or reopen
 * the options page. Must run before any other startup task opens the chat
 * database, otherwise deleteDatabase blocks again.
 */
export const resumePendingAppLifecycle = async (): Promise<void> => {
  const stored = await browser.storage.local.get([
    STORAGE_KEYS.APP_LIFECYCLE.PENDING_RESET,
    STORAGE_KEYS.APP_LIFECYCLE.REOPEN_OPTIONS
  ])

  const rawPending = stored[STORAGE_KEYS.APP_LIFECYCLE.PENDING_RESET]
  const rawReopen = stored[STORAGE_KEYS.APP_LIFECYCLE.REOPEN_OPTIONS]
  const parsedPending = PendingResetSchema.safeParse(rawPending)
  const parsedReopen = ReopenOptionsSchema.safeParse(rawReopen)
  const pending = parsedPending.success ? parsedPending.data : undefined
  const reopen = parsedReopen.success ? parsedReopen.data : undefined

  // Clear flags first so a crash mid-reset cannot loop the worker.
  if (rawPending !== undefined || rawReopen !== undefined) {
    await browser.storage.local.remove([
      STORAGE_KEYS.APP_LIFECYCLE.PENDING_RESET,
      STORAGE_KEYS.APP_LIFECYCLE.REOPEN_OPTIONS
    ])
  }
  if (rawPending !== undefined && !parsedPending.success) {
    logger.warn("Discarding invalid pending reset", "AppReset")
  }
  if (rawReopen !== undefined && !parsedReopen.success) {
    logger.warn("Discarding invalid reopen request", "AppReset")
  }

  if (pending) {
    try {
      await performAppReset(pending.key)
      logger.info(
        `Completed scheduled reset: ${String(pending.key)}`,
        "AppReset"
      )
    } catch (error) {
      logger.error("Scheduled reset failed", "AppReset", { error })
      // Leave a one-shot record so the reopened options page can tell the
      // user the reset did not complete instead of silently looking done.
      try {
        await browser.storage.local.set({
          [STORAGE_KEYS.APP_LIFECYCLE.RESET_FAILURE]: {
            key: pending.key,
            error: error instanceof Error ? error.message : String(error),
            at: Date.now()
          }
        })
      } catch {
        // storage unavailable; the log line above is the only trace
      }
    }
    await reopenOptionsPage(pending.reopenUrl)
    await reopenChatSurface(pending.sidePanelWindowIds ?? [])
    return
  }

  if (reopen) {
    await reopenOptionsPage(reopen.url)
    await reopenChatSurface(reopen.sidePanelWindowIds ?? [])
  }
}

export interface ResetFailureRecord {
  key: ResetKey
  error: string
  at: number
}

/** Read and clear the one-shot record of a failed scheduled reset. */
export const readAndClearResetFailure =
  async (): Promise<ResetFailureRecord | null> => {
    const stored = await browser.storage.local.get(
      STORAGE_KEYS.APP_LIFECYCLE.RESET_FAILURE
    )
    const rawRecord = stored[STORAGE_KEYS.APP_LIFECYCLE.RESET_FAILURE]
    if (rawRecord === undefined) return null
    await browser.storage.local.remove(STORAGE_KEYS.APP_LIFECYCLE.RESET_FAILURE)
    const parsedRecord = ResetFailureRecordSchema.safeParse(rawRecord)
    if (!parsedRecord.success) {
      logger.warn("Discarding invalid reset failure record", "AppReset")
      return null
    }
    return parsedRecord.data
  }
