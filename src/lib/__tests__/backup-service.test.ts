import { importInto } from "dexie-export-import"
import JSZip from "jszip"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { browser } from "@/lib/browser-api"
import { clearChatVectorState } from "../app-reset"
import { backupService } from "../backup-service"
import { STORAGE_KEYS } from "../constants/keys"
import { knowledgeDb } from "../knowledge/knowledge-sets"
import { resetVectorFormatMigration } from "../migration/vector-format-migration"
import {
  plasmoDeviceStorage,
  plasmoSyncStorage
} from "../plasmo-global-storage"
import { ProviderStorageKey } from "../providers/types"
import {
  exportPersistedDatabaseBytes,
  flushSave,
  importDatabaseBytes
} from "../sqlite/db"
import { withModelPreferenceImportLock } from "../storage/model-preference-import-lock"
import {
  readVideoNotesOverride,
  resetVideoNotesPrompt,
  saveVideoNotesPrompt
} from "../storage/video-notes-prompt"

vi.mock("jszip", () => {
  const MockZip = vi.fn().mockImplementation(
    class {
      file = vi.fn()
      generateAsync = vi.fn().mockResolvedValue(new Blob(["test-zip"]))
    } as any
  )
  ;(MockZip as any).loadAsync = vi.fn()
  return { default: MockZip }
})

vi.mock("dexie-export-import", () => ({
  exportDB: vi.fn().mockResolvedValue(new Blob(["test-dexie"])),
  importInto: vi.fn().mockResolvedValue(undefined),
  peakImportFile: vi.fn().mockResolvedValue({
    formatName: "dexie",
    formatVersion: 1,
    data: {
      databaseName: "VectorDatabase",
      databaseVersion: 2,
      tables: []
    }
  })
}))

vi.mock("../sqlite/db", () => ({
  exportDatabaseBytes: vi.fn().mockResolvedValue(new Uint8Array([1, 2, 3])),
  exportPersistedDatabaseBytes: vi
    .fn()
    .mockResolvedValue(new Uint8Array([1, 2, 3])),
  flushSave: vi.fn().mockResolvedValue(undefined),
  importDatabaseBytes: vi.fn().mockResolvedValue(undefined)
}))

vi.mock("../migration/vector-format-migration", () => ({
  resetVectorFormatMigration: vi.fn().mockResolvedValue(undefined)
}))

vi.mock("../storage/video-notes-prompt", () => ({
  readVideoNotesOverride: vi.fn().mockResolvedValue(null),
  resetVideoNotesPrompt: vi.fn().mockResolvedValue(undefined),
  saveVideoNotesPrompt: vi.fn().mockResolvedValue(undefined),
  VIDEO_NOTES_PROMPT_MAX: 20_000
}))

vi.mock("../app-reset", () => ({
  clearChatVectorState: vi.fn().mockResolvedValue(undefined)
}))

vi.mock("../embeddings/db", () => ({
  vectorDb: {
    delete: vi.fn().mockResolvedValue(undefined),
    open: vi.fn().mockResolvedValue(undefined)
  }
}))

vi.mock("../knowledge/knowledge-sets", () => ({
  KnowledgeSetRecordSchema: {
    safeParse: vi.fn((value: unknown) => ({
      success:
        typeof value === "object" &&
        value !== null &&
        "name" in value &&
        "createdAt" in value &&
        "updatedAt" in value
    }))
  },
  KnowledgeFileRecordSchema: {
    safeParse: vi.fn((value: unknown) => ({
      success:
        typeof value === "object" &&
        value !== null &&
        "knowledgeSetId" in value &&
        "fileName" in value
    }))
  },
  knowledgeDb: {
    delete: vi.fn().mockResolvedValue(undefined),
    open: vi.fn().mockResolvedValue(undefined)
  },
  listKnowledgeSets: vi.fn()
}))

const dexieBackupBlob = (databaseName: string, tableNames: string[]) =>
  new Blob([
    JSON.stringify({
      formatName: "dexie",
      formatVersion: 1,
      data: {
        databaseName,
        databaseVersion: 1,
        tables: tableNames.map((name) => ({ name, schema: "id", rowCount: 0 })),
        data: tableNames.map((tableName) => ({
          tableName,
          inbound: true,
          rows: []
        }))
      }
    })
  ])

describe("backupService", () => {
  const mockManifest = {
    version: 1,
    appVersion: "1.0.0",
    timestamp: new Date().toISOString()
  }

  beforeEach(() => {
    vi.clearAllMocks()

    // Mock chrome storage returns
    ;(chrome.storage.sync.get as any).mockResolvedValue({})
    ;(chrome.storage.local.get as any).mockResolvedValue({})

    // Mock chrome.runtime.getManifest
    global.chrome.runtime.getManifest = vi
      .fn()
      .mockReturnValue({ version: "1.0.0" })
    global.chrome.runtime.sendMessage = vi.fn().mockResolvedValue({
      success: true
    })
  })

  describe("exportAll", () => {
    it("should export all components into a zip with correct manifest", async () => {
      const result = await backupService.exportAll()

      expect(result.blob).toBeInstanceOf(Blob)
      const zipInstance = vi.mocked(JSZip).mock.instances[0]
      const fileMock = zipInstance.file as any

      // Check manifest content
      const manifestCall = fileMock.mock.calls.find(
        (c: any) => c[0] === "manifest.json"
      )
      expect(manifestCall).toBeDefined()
      const manifest = JSON.parse(manifestCall[1])
      expect(manifest.version).toBe(2)
      expect(manifest.appVersion).toBe("1.0.0")
      expect(manifest.timestamp).toBeDefined()
      expect(manifest.credentialsIncluded).toBe(false)

      const calledFiles = fileMock.mock.calls.map((c: any) => c[0])
      expect(calledFiles).toContain("manifest.json")
      expect(calledFiles).toContain("sync-storage.json")
      expect(calledFiles).toContain("local-storage.json")
      expect(calledFiles).toContain("database.sqlite")
      expect(calledFiles).toContain("vector-db.json")
      expect(calledFiles).toContain("knowledge-db.json")
    })

    it("exports only portable settings and strips nested credentials", async () => {
      ;(chrome.storage.sync.get as any).mockResolvedValue({
        [STORAGE_KEYS.THEME.PREFERENCE]: "dark",
        [ProviderStorageKey.CONFIG]: [
          {
            id: "remote",
            name: "Remote",
            type: "openai",
            enabled: true,
            baseUrl: "https://user:password@example.com/v1",
            apiKey: "sync-secret",
            customHeaders: { Authorization: "Bearer nested-secret" },
            metadata: { accessToken: "nested-token", label: "safe" }
          }
        ],
        unknownInternalMarker: true
      })
      ;(chrome.storage.local.get as any).mockResolvedValue({
        [STORAGE_KEYS.PROVIDER.SECRETS]: { remote: "local-secret" },
        [STORAGE_KEYS.PROVIDER.PERSISTENCE_JOURNAL]: { secret: "journal" },
        [STORAGE_KEYS.WEB_SEARCH.CONFIG]: { apiKey: "search-secret" }
      })

      await backupService.exportAll()

      const zipInstance = vi.mocked(JSZip).mock.instances[0]
      const fileMock = zipInstance.file as any
      const syncCall = fileMock.mock.calls.find(
        (call: any) => call[0] === "sync-storage.json"
      )
      const localCall = fileMock.mock.calls.find(
        (call: any) => call[0] === "local-storage.json"
      )
      const syncData = JSON.parse(syncCall[1])
      const localData = JSON.parse(localCall[1])

      expect(syncData[STORAGE_KEYS.THEME.PREFERENCE]).toBe("dark")
      expect(syncData[ProviderStorageKey.CONFIG]).toEqual([
        {
          id: "remote",
          name: "Remote",
          type: "openai",
          enabled: true,
          baseUrl: "https://example.com/v1",
          metadata: { label: "safe" }
        }
      ])
      expect(syncData).not.toHaveProperty("unknownInternalMarker")
      expect(localData).toEqual({})
      expect(JSON.stringify({ syncData, localData })).not.toContain("secret")
    })

    it("exports the local override in place of a stale synced provider list and strips secrets", async () => {
      const key = ProviderStorageKey.CONFIG
      vi.mocked(browser.storage.sync.get).mockResolvedValue({
        [key]: JSON.stringify([{ id: "stale" }])
      })
      vi.mocked(browser.storage.local.get).mockResolvedValue({
        [STORAGE_KEYS.PORTABLE_OVERFLOW[key]]: JSON.stringify([
          { id: "current", apiKey: "hidden" }
        ])
      })
      await backupService.exportAll()
      const files = (vi.mocked(JSZip).mock.instances[0].file as any).mock.calls
      const section = (name: string) =>
        JSON.parse(files.find(([path]: string[]) => path === name)[1])
      expect(section("sync-storage.json")).not.toHaveProperty(key)
      expect(section("local-storage.json")).toEqual({
        [key]: JSON.stringify([{ id: "current" }])
      })
    })

    it("decodes plasmo-encoded values so nested secrets are stripped", async () => {
      // @plasmohq/storage persists values as JSON strings; raw
      // chrome.storage reads therefore return encoded strings, and
      // sanitization must not pass secrets through inside them.
      ;(chrome.storage.sync.get as any).mockResolvedValue({
        [ProviderStorageKey.CONFIG]: JSON.stringify([
          {
            id: "remote",
            name: "Remote",
            type: "openai",
            enabled: true,
            baseUrl: "https://example.com/v1",
            apiKey: "encoded-secret"
          }
        ]),
        [STORAGE_KEYS.THEME.PREFERENCE]: JSON.stringify("dark")
      })

      await backupService.exportAll()

      const zipInstance = vi.mocked(JSZip).mock.instances[0]
      const syncCall = (zipInstance.file as any).mock.calls.find(
        (call: any) => call[0] === "sync-storage.json"
      )
      const syncData = JSON.parse(syncCall[1])

      const providerValue = syncData[ProviderStorageKey.CONFIG]
      expect(typeof providerValue).toBe("string")
      expect(providerValue).not.toContain("encoded-secret")
      expect(JSON.parse(providerValue)).toEqual([
        {
          id: "remote",
          name: "Remote",
          type: "openai",
          enabled: true,
          baseUrl: "https://example.com/v1"
        }
      ])
      // Plain scalar values keep their encoded form byte-for-byte.
      expect(syncData[STORAGE_KEYS.THEME.PREFERENCE]).toBe(
        JSON.stringify("dark")
      )
    })

    it("should flush live SQLite contexts before reading persisted bytes", async () => {
      await backupService.exportAll()

      expect(flushSave).toHaveBeenCalledBefore(
        vi.mocked(exportPersistedDatabaseBytes)
      )
      expect(chrome.runtime.sendMessage).toHaveBeenCalledWith({
        type: "app-flush-sqlite"
      })
      expect(exportPersistedDatabaseBytes).toHaveBeenCalled()
    })

    it("reports the missing database and keeps a usable partial archive", async () => {
      const { exportDB } = await import("dexie-export-import")
      vi.mocked(exportDB).mockRejectedValueOnce(new Error("Dexie error"))

      const result = await backupService.exportAll()
      expect(result.blob).toBeInstanceOf(Blob)
      expect(result.missing).toEqual(["vectorDb"])
    })

    it("should export even when no other SQLite context responds", async () => {
      vi.mocked(chrome.runtime.sendMessage).mockRejectedValueOnce(
        new Error("No receiver")
      )

      const result = await backupService.exportAll()

      expect(result.blob).toBeInstanceOf(Blob)
      expect(exportPersistedDatabaseBytes).toHaveBeenCalled()
    })
  })

  describe("video notes prompt", () => {
    const restore = (prompt: string) => {
      vi.mocked(JSZip.loadAsync).mockResolvedValue({
        file: vi.fn((name: string) => {
          const text =
            name === "manifest.json"
              ? JSON.stringify(mockManifest)
              : name === "local-storage.json"
                ? JSON.stringify({ [STORAGE_KEYS.LANGUAGE]: "fr" })
                : name === "video-notes-prompt.json"
                  ? prompt
                  : undefined
          return text === undefined
            ? null
            : { async: vi.fn().mockResolvedValue(text) }
        })
      } as any)
      return backupService.importAll(new File([], "test.zip"))
    }

    it("exports the saved override, or null for the default", async () => {
      vi.mocked(readVideoNotesOverride).mockResolvedValueOnce("Three bullets")
      await backupService.exportAll()
      const files = (vi.mocked(JSZip).mock.instances[0].file as any).mock.calls
      const saved = files.find((c: any) => c[0] === "video-notes-prompt.json")
      expect(JSON.parse(saved[1])).toEqual({ summary: "Three bullets" })
    })

    it("restores, resets or rejects the prompt with the device settings", async () => {
      await restore(JSON.stringify({ summary: "Three bullets" }))
      expect(saveVideoNotesPrompt).toHaveBeenCalledWith("Three bullets")
      await restore(JSON.stringify({ summary: null }))
      expect(resetVideoNotesPrompt).toHaveBeenCalledOnce()
      const result = await restore(JSON.stringify({ summary: 42 }))
      expect(result.localStorage.ok).toBe(false)
      expect(saveVideoNotesPrompt).toHaveBeenCalledOnce()
    })
  })

  describe("importAll", () => {
    it("verifies archive integrity before modifying any store", async () => {
      vi.mocked(JSZip.loadAsync).mockRejectedValueOnce(
        new Error("CRC32 mismatch")
      )
      const file = new File([], "damaged.zip")
      await expect(backupService.importAll(file)).rejects.toThrow()
      expect(JSZip.loadAsync).toHaveBeenCalledWith(file, { checkCRC32: true })
      expect(importDatabaseBytes).not.toHaveBeenCalled()
      expect(importInto).not.toHaveBeenCalled()
      expect(chrome.storage.sync.set).not.toHaveBeenCalled()
    })

    it.each([null, "{invalid"])(
      "does not replace preferences with half a current backup (%s)",
      async (local) => {
        const sections: Record<string, string | null> = {
          "manifest.json": JSON.stringify({ ...mockManifest, version: 2 }),
          "sync-storage.json": "{}",
          "local-storage.json": local
        }
        vi.mocked(JSZip.loadAsync).mockResolvedValue({
          file: (name: string) =>
            sections[name] ? { async: async () => sections[name] } : null
        } as any)
        const result = await backupService.importAll(
          new File([], "partial.zip")
        )
        expect(result.syncStorage).toEqual({
          ok: false,
          errorKey: "settings.migration.import_result.status.aborted"
        })
        expect(result.localStorage.ok).toBe(false)
        expect(chrome.storage.sync.set).not.toHaveBeenCalled()
        expect(chrome.storage.sync.remove).not.toHaveBeenCalled()
      }
    )

    const zipWith = (files: Record<string, string>) =>
      vi.mocked(JSZip.loadAsync).mockResolvedValue({
        file: (name: string) =>
          name in files ? { async: async () => files[name] } : null
      } as any)

    it("validates settings before replacing the chat database", async () => {
      zipWith({
        "manifest.json": JSON.stringify({ ...mockManifest, version: 2 }),
        "sync-storage.json": JSON.stringify({
          [STORAGE_KEYS.KNOWLEDGE.RETRIEVAL_TOP_K]: JSON.stringify(-1)
        }),
        "local-storage.json": "{}",
        "database.sqlite": "bytes",
        "video-notes-prompt.json": JSON.stringify({ summary: "x" })
      })
      const result = await backupService.importAll(new File([], "bad.zip"))
      expect(result.syncStorage.ok).toBe(false)
      expect(result.database).toEqual({
        ok: false,
        errorKey: "settings.migration.import_result.status.aborted"
      })
      expect(importDatabaseBytes).not.toHaveBeenCalled()
      expect(saveVideoNotesPrompt).not.toHaveBeenCalled()
      expect(importInto).not.toHaveBeenCalled()
    })

    it("aborts before the chat database when the video prompt is invalid", async () => {
      zipWith({
        "manifest.json": JSON.stringify({ ...mockManifest, version: 2 }),
        "sync-storage.json": "{}",
        "local-storage.json": "{}",
        "database.sqlite": "bytes",
        "video-notes-prompt.json": JSON.stringify({ summary: 42 })
      })
      const result = await backupService.importAll(new File([], "bad.zip"))
      expect(result.localStorage.ok).toBe(false)
      expect(importDatabaseBytes).not.toHaveBeenCalled()
      expect(chrome.storage.sync.set).not.toHaveBeenCalled()
    })

    it("skips the video prompt when the settings write fails", async () => {
      vi.spyOn(
        await import("../storage/backup-import-transaction"),
        "importPortableStorageTransaction"
      ).mockRejectedValueOnce(new Error("quota"))
      zipWith({
        "manifest.json": JSON.stringify({ ...mockManifest, version: 2 }),
        "sync-storage.json": "{}",
        "local-storage.json": "{}",
        "database.sqlite": "bytes",
        "video-notes-prompt.json": JSON.stringify({ summary: "x" })
      })
      const result = await backupService.importAll(new File([], "w.zip"))
      expect(result.syncStorage.error).toBe("quota")
      expect(saveVideoNotesPrompt).not.toHaveBeenCalled()
    })

    it("clears chat vectors when the chat database came back without a vector file", async () => {
      zipWith({
        "manifest.json": JSON.stringify(mockManifest),
        "database.sqlite": "bytes"
      })
      const result = await backupService.importAll(new File([], "old.zip"))
      expect(result.database.ok).toBe(true)
      expect(clearChatVectorState).toHaveBeenCalledOnce()
      expect(result.dexie.vectorDb.skipped).toBe(true)
    })

    it("leaves vectors alone when the chat database was not restored", async () => {
      zipWith({ "manifest.json": JSON.stringify(mockManifest) })
      const result = await backupService.importAll(new File([], "old.zip"))
      expect(clearChatVectorState).not.toHaveBeenCalled()
      expect(result.localStorage.skipped).toBe(true)
      expect(result.syncStorage.skipped).toBe(true)
    })

    it("should fail if manifest is missing", async () => {
      vi.mocked(JSZip.loadAsync).mockResolvedValue({
        file: vi.fn().mockReturnValue(null)
      } as any)

      await expect(
        backupService.importAll(new File([], "test.zip"))
      ).rejects.toThrow("Missing manifest.json in backup file")
    })

    it("should fail if manifest version is unsupported", async () => {
      vi.mocked(JSZip.loadAsync).mockResolvedValue({
        file: vi.fn().mockImplementation((name) => {
          if (name === "manifest.json") {
            return {
              async: vi
                .fn()
                .mockResolvedValue(
                  JSON.stringify({ version: 99, appVersion: "1.0.0" })
                )
            }
          }
          return null
        })
      } as any)

      await expect(
        backupService.importAll(new File([], "test.zip"))
      ).rejects.toThrow("Unsupported backup version: 99")
    })

    it("names a pre-0.6.5 backup instead of reporting a missing file", async () => {
      // Those backups carry chats as `chat-db.json`, a Dexie export. Nothing
      // reads that format any more, and "Missing database.sqlite" reads as a
      // corrupt archive rather than as an old one.
      const zipInstance = {
        file: vi.fn().mockImplementation((name) => {
          if (name === "manifest.json")
            return {
              async: vi.fn().mockResolvedValue(JSON.stringify(mockManifest))
            }
          if (name === "chat-db.json")
            return { async: vi.fn().mockResolvedValue(new Blob()) }
          return null
        })
      }
      vi.mocked(JSZip.loadAsync).mockResolvedValue(zipInstance as any)

      const result = await backupService.importAll(new File([], "old.zip"))

      expect(result.database.ok).toBe(false)
      expect(result.database.errorKey).toBe(
        "settings.migration.import_result.legacy_chat_backup"
      )
      expect(result.database.error).toBeUndefined()
    })

    it("still reports a missing database file when there is no legacy chat export", async () => {
      const zipInstance = {
        file: vi.fn().mockImplementation((name) =>
          name === "manifest.json"
            ? {
                async: vi.fn().mockResolvedValue(JSON.stringify(mockManifest))
              }
            : null
        )
      }
      vi.mocked(JSZip.loadAsync).mockResolvedValue(zipInstance as any)

      const result = await backupService.importAll(new File([], "empty.zip"))

      expect(result.database.errorKey).toBe(
        "settings.migration.import_result.missing_database"
      )
      expect(result.database.error).toBeUndefined()
    })

    it("should import all components successfully", async () => {
      const mockFile = (content: string) => ({
        async: vi.fn().mockResolvedValue(content)
      })

      const zipInstance = {
        file: vi.fn().mockImplementation((name) => {
          if (name === "manifest.json")
            return mockFile(JSON.stringify(mockManifest))
          if (name === "sync-storage.json")
            return mockFile(
              JSON.stringify({ [STORAGE_KEYS.THEME.PREFERENCE]: "dark" })
            )
          if (name === "local-storage.json")
            return mockFile(JSON.stringify({ [STORAGE_KEYS.LANGUAGE]: "fr" }))
          if (name === "database.sqlite")
            return { async: vi.fn().mockResolvedValue(new Uint8Array([1])) }
          if (name === "vector-db.json")
            return {
              async: vi
                .fn()
                .mockResolvedValue(
                  dexieBackupBlob("VectorDatabase", ["vectors"])
                )
            }
          if (name === "knowledge-db.json")
            return {
              async: vi
                .fn()
                .mockResolvedValue(
                  dexieBackupBlob("KnowledgeDatabase", [
                    "knowledgeSets",
                    "knowledgeFiles"
                  ])
                )
            }
          return null
        })
      }
      vi.mocked(JSZip.loadAsync).mockResolvedValue(zipInstance as any)

      let settingsPublished = false
      let pendingRead = Promise.resolve()
      const observed: boolean[] = []
      vi.mocked(importDatabaseBytes).mockImplementationOnce(async () => {
        pendingRead = withModelPreferenceImportLock(async () => {
          observed.push(settingsPublished)
        })
        await Promise.resolve()
      })
      vi.mocked(chrome.storage.sync.set).mockImplementationOnce(async () => {
        await Promise.resolve()
        settingsPublished = true
      })
      const result = await backupService.importAll(new File([], "test.zip"))
      await pendingRead
      expect(observed).toEqual([true])

      expect(result.syncStorage.ok).toBe(true)
      expect(result.localStorage.ok).toBe(true)
      expect(result.database.ok).toBe(true)
      expect(result.dexie.vectorDb.ok).toBe(true)
      expect(result.dexie.knowledgeDb.ok).toBe(true)

      expect(chrome.storage.sync.set).toHaveBeenCalledWith({
        [STORAGE_KEYS.THEME.PREFERENCE]: "dark",
        [STORAGE_KEYS.LANGUAGE]: "fr"
      })
      expect(chrome.storage.sync.clear).not.toHaveBeenCalled()
      expect(chrome.storage.local.clear).not.toHaveBeenCalled()
      expect(importDatabaseBytes).toHaveBeenCalled()
      expect(
        vi.mocked(importDatabaseBytes).mock.invocationCallOrder[0]
      ).toBeLessThan(
        vi.mocked(chrome.storage.sync.set).mock.invocationCallOrder[0]
      )
      expect(importInto).toHaveBeenCalledTimes(2)
      // Restored vectors may be in the earlier shape, so the rewrite's
      // completion flag must not survive the restore.
      expect(resetVectorFormatMigration).toHaveBeenCalledTimes(1)
    })

    it("gives sync storage precedence over conflicting legacy local values", async () => {
      const mockFile = (content: string) => ({
        async: vi.fn().mockResolvedValue(content)
      })
      vi.mocked(JSZip.loadAsync).mockResolvedValue({
        file: vi.fn().mockImplementation((name) => {
          if (name === "manifest.json")
            return mockFile(JSON.stringify(mockManifest))
          if (name === "sync-storage.json")
            return mockFile(
              JSON.stringify({ [STORAGE_KEYS.THEME.PREFERENCE]: "dark" })
            )
          if (name === "local-storage.json")
            return mockFile(
              JSON.stringify({
                [STORAGE_KEYS.THEME.PREFERENCE]: "light",
                [STORAGE_KEYS.LANGUAGE]: "de"
              })
            )
          return null
        })
      } as any)

      const result = await backupService.importAll(
        new File([], "conflicting-legacy.zip")
      )

      expect(result.syncStorage.ok).toBe(true)
      expect(result.localStorage.ok).toBe(true)
      expect(chrome.storage.sync.set).toHaveBeenCalledWith({
        [STORAGE_KEYS.THEME.PREFERENCE]: "dark",
        [STORAGE_KEYS.LANGUAGE]: "de"
      })
      expect(
        JSON.stringify(vi.mocked(chrome.storage.sync.set).mock.calls)
      ).not.toContain('"light"')
    })

    it("filters secrets and internal markers from legacy backups", async () => {
      const mockFile = (content: string) => ({
        async: vi.fn().mockResolvedValue(content)
      })
      const zipInstance = {
        file: vi.fn().mockImplementation((name) => {
          if (name === "manifest.json")
            return mockFile(JSON.stringify(mockManifest))
          if (name === "sync-storage.json")
            return mockFile(
              JSON.stringify({
                [STORAGE_KEYS.THEME.PREFERENCE]: "dark",
                [STORAGE_KEYS.PROVIDER.SECRETS]: { remote: "secret" },
                [STORAGE_KEYS.PROVIDER.PERSISTENCE_JOURNAL]: {
                  secret: "journal"
                },
                staleInternalMarker: true
              })
            )
          if (name === "local-storage.json")
            return mockFile(
              JSON.stringify({
                [STORAGE_KEYS.LANGUAGE]: "de",
                [STORAGE_KEYS.WEB_SEARCH.CONFIG]: {
                  apiKey: "search-secret"
                }
              })
            )
          return null
        })
      }
      vi.mocked(JSZip.loadAsync).mockResolvedValue(zipInstance as any)

      const result = await backupService.importAll(new File([], "legacy.zip"))

      expect(result.syncStorage.ok).toBe(true)
      expect(result.localStorage.ok).toBe(true)
      expect(result.skippedStorageKeys).toEqual(
        expect.arrayContaining([
          STORAGE_KEYS.PROVIDER.SECRETS,
          STORAGE_KEYS.PROVIDER.PERSISTENCE_JOURNAL,
          STORAGE_KEYS.WEB_SEARCH.CONFIG,
          "staleInternalMarker"
        ])
      )
      expect(chrome.storage.sync.set).toHaveBeenCalledWith({
        [STORAGE_KEYS.THEME.PREFERENCE]: "dark",
        [STORAGE_KEYS.LANGUAGE]: "de"
      })
      expect(
        JSON.stringify(vi.mocked(chrome.storage.sync.set).mock.calls)
      ).not.toContain("search-secret")
      expect(chrome.storage.local.set).not.toHaveBeenCalledWith(
        expect.objectContaining({
          [STORAGE_KEYS.PROVIDER.SECRETS]: expect.anything()
        })
      )
    })

    it("imports legacy provider config without restoring its API keys", async () => {
      const legacyProvider = {
        id: "custom:openai:legacy",
        name: "Legacy remote",
        type: "openai",
        enabled: true,
        baseUrl: "https://example.com/v1",
        apiKey: "legacy-plaintext-key"
      }
      const mockFile = (content: string) => ({
        async: vi.fn().mockResolvedValue(content)
      })
      vi.mocked(JSZip.loadAsync).mockResolvedValue({
        file: vi.fn().mockImplementation((name) => {
          if (name === "manifest.json")
            return mockFile(JSON.stringify(mockManifest))
          if (name === "sync-storage.json")
            return mockFile(
              JSON.stringify({
                [ProviderStorageKey.CONFIG]: [legacyProvider]
              })
            )
          if (name === "local-storage.json") return mockFile("{}")
          return null
        })
      } as any)

      const result = await backupService.importAll(
        new File([], "legacy-provider.zip")
      )

      expect(result.syncStorage.ok).toBe(true)
      expect(plasmoDeviceStorage.set).toHaveBeenCalledWith(
        STORAGE_KEYS.PROVIDER.SECRETS,
        {}
      )
      expect(plasmoSyncStorage.set).toHaveBeenCalledWith(
        ProviderStorageKey.CONFIG,
        [
          {
            id: legacyProvider.id,
            name: legacyProvider.name,
            type: legacyProvider.type,
            enabled: true,
            baseUrl: legacyProvider.baseUrl
          }
        ]
      )
      expect(
        JSON.stringify(vi.mocked(plasmoSyncStorage.set).mock.calls)
      ).not.toContain("legacy-plaintext-key")
    })

    it("imports provider config stored in plasmo-encoded string form", async () => {
      // Real v2 backups export raw chrome.storage values, where
      // @plasmohq/storage keeps provider configs as a JSON string. Import
      // must accept that form — this is the exact shape user backups have.
      const provider = {
        id: "custom:openai:remote",
        name: "Remote",
        type: "openai",
        enabled: true,
        baseUrl: "https://example.com/v1"
      }
      const mockFile = (content: string) => ({
        async: vi.fn().mockResolvedValue(content)
      })
      vi.mocked(JSZip.loadAsync).mockResolvedValue({
        file: vi.fn().mockImplementation((name) => {
          if (name === "manifest.json")
            return mockFile(JSON.stringify({ ...mockManifest, version: 2 }))
          if (name === "sync-storage.json")
            return mockFile(
              JSON.stringify({
                [ProviderStorageKey.CONFIG]: JSON.stringify([provider])
              })
            )
          if (name === "local-storage.json") return mockFile("{}")
          return null
        })
      } as any)

      const result = await backupService.importAll(
        new File([], "encoded-provider.zip")
      )

      expect(result.syncStorage.ok).toBe(true)
      expect(result.localStorage.ok).toBe(true)
      expect(plasmoSyncStorage.set).toHaveBeenCalledWith(
        ProviderStorageKey.CONFIG,
        [provider]
      )
    })

    it("rejects provider config strings that are not valid JSON", async () => {
      const mockFile = (content: string) => ({
        async: vi.fn().mockResolvedValue(content)
      })
      vi.mocked(JSZip.loadAsync).mockResolvedValue({
        file: vi.fn().mockImplementation((name) => {
          if (name === "manifest.json")
            return mockFile(JSON.stringify({ ...mockManifest, version: 2 }))
          if (name === "sync-storage.json")
            return mockFile(
              JSON.stringify({
                [ProviderStorageKey.CONFIG]: "not-json{"
              })
            )
          if (name === "local-storage.json") return mockFile("{}")
          return null
        })
      } as any)

      const result = await backupService.importAll(
        new File([], "corrupt-provider.zip")
      )

      expect(result.syncStorage.ok).toBe(false)
      expect(result.syncStorage.error).toContain(
        "Invalid provider configuration"
      )
    })

    it("rejects malformed knowledge settings before mutating sync storage", async () => {
      const mockFile = (content: string) => ({
        async: vi.fn().mockResolvedValue(content)
      })
      vi.mocked(JSZip.loadAsync).mockResolvedValue({
        file: vi.fn().mockImplementation((name) => {
          if (name === "manifest.json")
            return mockFile(JSON.stringify({ ...mockManifest, version: 2 }))
          if (name === "sync-storage.json")
            return mockFile(
              JSON.stringify({
                [STORAGE_KEYS.KNOWLEDGE.RETRIEVAL_TOP_K]: JSON.stringify(-1)
              })
            )
          if (name === "local-storage.json") return mockFile("{}")
          return null
        })
      } as any)

      const result = await backupService.importAll(
        new File([], "invalid-knowledge.zip")
      )

      expect(result.syncStorage.ok).toBe(false)
      expect(result.syncStorage.error).toContain(
        STORAGE_KEYS.KNOWLEDGE.RETRIEVAL_TOP_K
      )
      expect(chrome.storage.sync.set).not.toHaveBeenCalled()
    })

    it("keeps the knowledge database when a declared table is incomplete", async () => {
      const blob = dexieBackupBlob("KnowledgeDatabase", [
        "knowledgeSets",
        "knowledgeFiles"
      ])
      const value = JSON.parse(await blob.text())
      value.data.tables[1].rowCount = 1
      const incomplete = new Blob([JSON.stringify(value)])
      vi.mocked(JSZip.loadAsync).mockResolvedValue({
        file: (name: string) => {
          if (name === "manifest.json")
            return { async: async () => JSON.stringify(mockManifest) }
          if (name === "knowledge-db.json")
            return { async: async () => incomplete }
          return null
        }
      } as any)
      const result = await backupService.importAll(new File([], "invalid.zip"))
      expect(result.dexie.knowledgeDb.ok).toBe(false)
      expect(importInto).not.toHaveBeenCalled()
    })

    it("rejects malformed knowledge rows before touching the current database", async () => {
      const malformedKnowledge = new Blob([
        JSON.stringify({
          formatName: "dexie",
          formatVersion: 1,
          data: {
            databaseName: "KnowledgeDatabase",
            databaseVersion: 1,
            tables: [{ name: "knowledgeSets", schema: "id", rowCount: 1 }],
            data: [
              {
                tableName: "knowledgeSets",
                inbound: true,
                rows: [{ id: "missing-required-fields" }]
              }
            ]
          }
        })
      ])
      vi.mocked(JSZip.loadAsync).mockResolvedValue({
        file: vi.fn().mockImplementation((name) => {
          if (name === "manifest.json")
            return {
              async: vi.fn().mockResolvedValue(JSON.stringify(mockManifest))
            }
          if (name === "knowledge-db.json")
            return { async: vi.fn().mockResolvedValue(malformedKnowledge) }
          return null
        })
      } as any)

      const result = await backupService.importAll(
        new File([], "invalid-knowledge-db.zip")
      )

      expect(result.dexie.knowledgeDb.ok).toBe(false)
      expect(knowledgeDb.delete).not.toHaveBeenCalled()
      expect(importInto).not.toHaveBeenCalled()
    })

    it("should report failures for individual components", async () => {
      vi.mocked(importDatabaseBytes).mockRejectedValueOnce(
        new Error("SQL Error")
      )

      const zipInstance = {
        file: vi.fn().mockImplementation((name) => {
          if (name === "manifest.json")
            return {
              async: vi.fn().mockResolvedValue(JSON.stringify(mockManifest))
            }
          if (name === "database.sqlite")
            return { async: vi.fn().mockResolvedValue(new Uint8Array([1])) }
          return null
        })
      }
      vi.mocked(JSZip.loadAsync).mockResolvedValue(zipInstance as any)

      const result = await backupService.importAll(new File([], "test.zip"))
      expect(result.database.ok).toBe(false)
      expect(result.database.error).toBe("SQL Error")
      /** Search data of chats that did not come back must not replace what is there. */
      expect(result.dexie.vectorDb.ok).toBe(false)
      expect(result.dexie.knowledgeDb.ok).toBe(false)
    })
  })
})
