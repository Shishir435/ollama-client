import { beforeEach, describe, expect, it, vi } from "vitest"
import {
  performAppReset,
  readAndClearResetFailure,
  resumePendingAppLifecycle,
  scheduleDestructiveReset
} from "@/lib/app-reset"
import { browser } from "@/lib/browser-api"
import { STORAGE_KEYS } from "@/lib/constants"
import { vectorDb } from "@/lib/embeddings/db"
import { feedbackService } from "@/lib/embeddings/feedback-service"
import { knowledgeDb } from "@/lib/knowledge/knowledge-sets"
import {
  plasmoDeviceStorage,
  plasmoSyncStorage
} from "@/lib/plasmo-global-storage"
import {
  resetProviderStorageUnlocked,
  withProviderPersistenceLock
} from "@/lib/providers/provider-secret-store"
import { clearModelPreferences } from "@/lib/repositories/model-preferences"
import { resetSQLiteDatabase } from "@/lib/sqlite/db"
import { settingWriteLockName } from "@/lib/storage/setting-access"
import {
  DEFAULT_VIDEO_NOTES_PROMPT,
  readVideoNotesPrompt,
  saveVideoNotesPrompt
} from "@/lib/storage/video-notes-prompt"

vi.mock("@/lib/browser-api", () => ({
  browser: {
    runtime: {
      reload: vi.fn(),
      openOptionsPage: vi.fn().mockResolvedValue(undefined),
      getURL: vi.fn((path: string) => `chrome-extension://x/${path}`)
    },
    /*
     * app-reset now reaches storage through `browser`, not the `chrome` alias
     * (see src/lib/__tests__/browser-api-contract.test.ts). Point the mock at
     * the same global object the assertions below configure, so one mock still
     * describes one API.
     */
    storage: globalThis.chrome.storage,
    tabs: { create: vi.fn().mockResolvedValue(undefined) },
    windows: { create: vi.fn().mockResolvedValue(undefined) }
  },
  isChromiumBased: () => true
}))

vi.mock("@/lib/embeddings/feedback-service", () => ({
  feedbackService: {
    clearAllFeedback: vi.fn().mockResolvedValue(undefined)
  }
}))

vi.mock("@/lib/sqlite/db", () => ({
  resetSQLiteDatabase: vi.fn().mockResolvedValue(undefined)
}))

vi.mock("@/lib/repositories/model-preferences", () => ({
  clearModelPreferences: vi.fn().mockResolvedValue(undefined)
}))

vi.mock("@/lib/providers/provider-secret-store", () => ({
  resetProviderStorageUnlocked: vi.fn().mockResolvedValue(undefined),
  withProviderPersistenceLock: vi.fn(
    async (operation: () => Promise<unknown>) => operation()
  )
}))

vi.mock("@/lib/plasmo-global-storage", () => ({
  plasmoDeviceStorage: {
    clear: vi.fn().mockResolvedValue(undefined)
  },
  plasmoSyncStorage: {
    clear: vi.fn().mockResolvedValue(undefined),
    remove: vi.fn().mockResolvedValue(undefined)
  },
  removePlasmoStoredValue: vi.fn().mockResolvedValue(undefined)
}))

describe("app-reset", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    ;(chrome.storage.local.get as any).mockResolvedValue({})
  })

  it("performAppReset('all') wipes database, feedback, and storages", async () => {
    await performAppReset("all")

    expect(resetSQLiteDatabase).toHaveBeenCalled()
    expect(feedbackService.clearAllFeedback).toHaveBeenCalled()
    expect(plasmoSyncStorage.clear).toHaveBeenCalled()
    expect(plasmoDeviceStorage.clear).toHaveBeenCalled()
    expect(withProviderPersistenceLock).toHaveBeenCalledOnce()
    expect(resetProviderStorageUnlocked).toHaveBeenCalled()
  })

  it("erases knowledge set and file records on a full reset only", async () => {
    await knowledgeDb.knowledgeSets.put({
      id: "s1",
      name: "Set",
      createdAt: 1,
      updatedAt: 1
    })
    await knowledgeDb.knowledgeFiles.put({
      id: "f1",
      knowledgeSetId: "s1",
      fileName: "secret.pdf",
      fileType: "application/pdf",
      fileSize: 1,
      createdAt: 1
    })
    await performAppReset("CHAT_SESSIONS")
    expect(await knowledgeDb.knowledgeFiles.count()).toBe(1)
    await performAppReset("all")
    expect(await knowledgeDb.knowledgeSets.count()).toBe(0)
    expect(await knowledgeDb.knowledgeFiles.count()).toBe(0)
  })

  it("clears derived chat memory and fences when chat ids reset, retaining file vectors", async () => {
    await vectorDb.vectors.clear()
    await vectorDb.vectors.bulkAdd([
      {
        content: "DELETED-CHAT",
        embedding: [1],
        metadata: { type: "chat", source: "chat", timestamp: 1 }
      },
      {
        content: "FILE",
        embedding: [1],
        metadata: { type: "file", source: "file", timestamp: 1 }
      }
    ])
    await vectorDb.messageState.put({
      messageId: 1,
      revision: "old",
      deleted: true,
      token: "old"
    })
    await performAppReset("CHAT_SESSIONS")
    expect(
      (await vectorDb.vectors.toArray()).map((doc) => doc.content)
    ).toEqual(["FILE"])
    expect(await vectorDb.messageState.count()).toBe(0)

    expect(resetSQLiteDatabase).toHaveBeenCalled()
    expect(feedbackService.clearAllFeedback).not.toHaveBeenCalled()
    expect(plasmoSyncStorage.clear).not.toHaveBeenCalled()
  })

  it("preserves settings inside the owner's chat-history reset", async () => {
    await performAppReset("CHAT_SESSIONS")
    expect(resetSQLiteDatabase).toHaveBeenCalledWith(true)
    expect(clearModelPreferences).not.toHaveBeenCalled()
  })

  it("does not keep settings through a full reset", async () => {
    await performAppReset("all")
    expect(resetSQLiteDatabase).toHaveBeenCalledWith(false)
  })

  it.each(["APP_SETTINGS", "all"])(
    "clears the video prompt on %s but preserves it when erasing chats",
    async (key) => {
      await saveVideoNotesPrompt("Use three bullets.")
      await performAppReset("CHAT_SESSIONS")
      expect(await readVideoNotesPrompt()).toBe("Use three bullets.")
      await performAppReset(key)
      expect(await readVideoNotesPrompt()).toBe(DEFAULT_VIDEO_NOTES_PROMPT)
    }
  )

  it("clears per-model presets and overrides with the provider module", async () => {
    await performAppReset("PROVIDER")

    expect(clearModelPreferences).toHaveBeenCalledWith([
      "config",
      "capabilities"
    ])
    expect(
      vi.mocked(resetProviderStorageUnlocked).mock.invocationCallOrder[0]
    ).toBeLessThan(vi.mocked(clearModelPreferences).mock.invocationCallOrder[0])
  })

  it("clears per-model tool overrides with the tools module", async () => {
    await performAppReset("TOOLS")

    expect(clearModelPreferences).toHaveBeenCalledWith(["tools"])
  })

  it("locks the web search config during a module reset", async () => {
    await performAppReset("WEB_SEARCH")
    expect(navigator.locks.request).toHaveBeenCalledWith(
      settingWriteLockName(STORAGE_KEYS.WEB_SEARCH.CONFIG),
      expect.any(Function)
    )
  })

  it("leaves per-model preferences alone for unrelated modules", async () => {
    await performAppReset("FEEDBACK")
    await performAppReset("WEB_SEARCH")

    expect(clearModelPreferences).not.toHaveBeenCalled()
  })

  it("scheduleDestructiveReset persists the flag then reloads", async () => {
    await scheduleDestructiveReset("all", "chrome-extension://x/options.html")

    expect(chrome.storage.local.set).toHaveBeenCalledWith({
      [STORAGE_KEYS.APP_LIFECYCLE.PENDING_RESET]: {
        key: "all",
        reopenUrl: "chrome-extension://x/options.html",
        sidePanelWindowIds: []
      }
    })
    expect(browser.runtime.reload).toHaveBeenCalled()
    expect(resetSQLiteDatabase).not.toHaveBeenCalled()
  })

  it("resumePendingAppLifecycle executes a pending reset and reopens options", async () => {
    ;(chrome.storage.local.get as any).mockResolvedValue({
      [STORAGE_KEYS.APP_LIFECYCLE.PENDING_RESET]: {
        key: "CHAT_SESSIONS",
        reopenUrl: "chrome-extension://x/options.html?tab=privacy"
      }
    })

    await resumePendingAppLifecycle()

    // Flag cleared before executing so a crash cannot loop the worker.
    expect(chrome.storage.local.remove).toHaveBeenCalledWith([
      STORAGE_KEYS.APP_LIFECYCLE.PENDING_RESET,
      STORAGE_KEYS.APP_LIFECYCLE.REOPEN_OPTIONS
    ])
    expect(resetSQLiteDatabase).toHaveBeenCalled()
    expect(browser.tabs.create).toHaveBeenCalledWith({
      url: "chrome-extension://x/options.html?tab=privacy"
    })
  })

  it("resumePendingAppLifecycle handles a reopen-only flag", async () => {
    ;(chrome.storage.local.get as any).mockResolvedValue({
      [STORAGE_KEYS.APP_LIFECYCLE.REOPEN_OPTIONS]: {
        url: "chrome-extension://x/options.html"
      }
    })

    await resumePendingAppLifecycle()

    expect(resetSQLiteDatabase).not.toHaveBeenCalled()
    expect(browser.tabs.create).toHaveBeenCalledWith({
      url: "chrome-extension://x/options.html"
    })
    // No side panel was recorded, so no chat surface is reopened.
    expect(browser.windows.create).not.toHaveBeenCalled()
  })

  it("reopens the chat surface when a side panel was open before reload", async () => {
    ;(chrome.storage.local.get as any).mockResolvedValue({
      [STORAGE_KEYS.APP_LIFECYCLE.REOPEN_OPTIONS]: {
        url: "chrome-extension://x/options.html",
        sidePanelWindowIds: [7]
      }
    })

    await resumePendingAppLifecycle()

    // chrome.sidePanel.open needs a user gesture the fresh worker does not
    // have, so the popup chat surface is the expected fallback.
    expect(browser.windows.create).toHaveBeenCalledWith({
      url: "chrome-extension://x/sidepanel.html",
      type: "popup",
      width: 420,
      height: 640
    })
  })

  it("resumePendingAppLifecycle is a no-op without flags", async () => {
    await resumePendingAppLifecycle()

    expect(chrome.storage.local.remove).not.toHaveBeenCalled()
    expect(resetSQLiteDatabase).not.toHaveBeenCalled()
    expect(browser.tabs.create).not.toHaveBeenCalled()
  })

  it("clears an invalid pending reset without executing it", async () => {
    ;(chrome.storage.local.get as any).mockResolvedValue({
      [STORAGE_KEYS.APP_LIFECYCLE.PENDING_RESET]: {
        key: "NOT_A_REAL_RESET",
        reopenUrl: "https://attacker.invalid"
      }
    })

    await resumePendingAppLifecycle()

    expect(chrome.storage.local.remove).toHaveBeenCalled()
    expect(resetSQLiteDatabase).not.toHaveBeenCalled()
    expect(browser.tabs.create).not.toHaveBeenCalled()
  })

  it("rejects an unknown reset key at the immediate boundary", async () => {
    await expect(performAppReset("UNKNOWN" as never)).rejects.toThrow(
      "Invalid reset key"
    )
  })

  it("clears and ignores an invalid reset failure record", async () => {
    ;(chrome.storage.local.get as any).mockResolvedValue({
      [STORAGE_KEYS.APP_LIFECYCLE.RESET_FAILURE]: {
        key: "UNKNOWN",
        error: 42,
        at: "yesterday"
      }
    })

    await expect(readAndClearResetFailure()).resolves.toBeNull()
    expect(chrome.storage.local.remove).toHaveBeenCalledWith(
      STORAGE_KEYS.APP_LIFECYCLE.RESET_FAILURE
    )
  })

  it("resumePendingAppLifecycle still reopens options when the reset fails", async () => {
    ;(chrome.storage.local.get as any).mockResolvedValue({
      [STORAGE_KEYS.APP_LIFECYCLE.PENDING_RESET]: {
        key: "all",
        reopenUrl: "chrome-extension://x/options.html"
      }
    })
    vi.mocked(resetSQLiteDatabase).mockRejectedValueOnce(
      new Error("delete blocked")
    )

    await resumePendingAppLifecycle()

    expect(browser.tabs.create).toHaveBeenCalledWith({
      url: "chrome-extension://x/options.html"
    })
  })
})
