import { beforeEach, describe, expect, it, vi } from "vitest"
import { browser } from "@/lib/browser-api"
import { STORAGE_KEYS } from "@/lib/constants"
import {
  importPortableStorageTransaction,
  recoverBackupImport
} from "@/lib/storage/backup-import-transaction"
import { overflowKey } from "@/lib/storage/portable-overflow"

const storageState = vi.hoisted(() => ({
  local: new Map<string, unknown>(),
  providerSync: new Map<string, unknown>()
}))

vi.mock("@/lib/plasmo-global-storage", () => ({
  plasmoDeviceStorage: {
    get: vi.fn(async (key: string) => storageState.local.get(key)),
    set: vi.fn(async (key: string, value: unknown) => {
      storageState.local.set(key, structuredClone(value))
    }),
    remove: vi.fn(async (key: string) => {
      storageState.local.delete(key)
    })
  },
  plasmoSyncStorage: {
    get: vi.fn(async (key: string) => storageState.providerSync.get(key)),
    set: vi.fn(async (key: string, value: unknown) => {
      storageState.providerSync.set(key, structuredClone(value))
    }),
    remove: vi.fn(async (key: string) => {
      storageState.providerSync.delete(key)
    })
  }
}))

describe("portable storage import transaction", () => {
  const syncState = new Map<string, unknown>()

  const installWorkingSyncStorage = () => {
    ;(chrome.storage.sync.get as any).mockImplementation(
      async (keys: string[]) =>
        Object.fromEntries(
          keys
            .filter((key) => syncState.has(key))
            .map((key) => [key, structuredClone(syncState.get(key))])
        )
    )
    ;(chrome.storage.sync.set as any).mockImplementation(
      async (values: Record<string, unknown>) => {
        for (const [key, value] of Object.entries(values)) {
          syncState.set(key, structuredClone(value))
        }
      }
    )
    ;(chrome.storage.sync.remove as any).mockImplementation(
      async (keys: string[]) => {
        for (const key of keys) syncState.delete(key)
      }
    )
  }

  beforeEach(() => {
    vi.clearAllMocks()
    syncState.clear()
    storageState.local.clear()
    storageState.providerSync.clear()
    installWorkingSyncStorage()
  })

  it("keeps existing settings when replacement values exceed quota", async () => {
    syncState.set(STORAGE_KEYS.THEME.PREFERENCE, "light")
    vi.mocked(chrome.storage.sync.set).mockRejectedValueOnce(
      new Error("QUOTA_BYTES_PER_ITEM quota exceeded")
    )

    await expect(
      importPortableStorageTransaction({
        [STORAGE_KEYS.THEME.PREFERENCE]: "dark"
      })
    ).rejects.toThrow("QUOTA_BYTES_PER_ITEM quota exceeded")

    expect(Object.fromEntries(syncState)).toEqual({
      [STORAGE_KEYS.THEME.PREFERENCE]: "light"
    })
    expect(storageState.local.has(STORAGE_KEYS.BACKUP.IMPORT_JOURNAL)).toBe(
      false
    )
  })

  it("restores a large portable value locally and drops the local copy on a small restore", async () => {
    const key = STORAGE_KEYS.BROWSER.EXCLUDE_URL_PATTERNS
    const localKey = overflowKey(key)
    const oversized = JSON.stringify(["x".repeat(9_000)])
    syncState.set(key, JSON.stringify(["previous"]))
    await importPortableStorageTransaction({ [key]: oversized })
    expect(chrome.storage.local.set).toHaveBeenCalledWith({
      [localKey]: oversized
    })
    expect(syncState.get(key)).toBe(JSON.stringify(["previous"]))
    await importPortableStorageTransaction({ [key]: JSON.stringify(["small"]) })
    expect(syncState.get(key)).toBe(JSON.stringify(["small"]))
    expect(chrome.storage.local.remove).toHaveBeenCalledWith(
      expect.arrayContaining([localKey])
    )
  })

  it("restores the previous oversized local settings if a replacement fails midway", async () => {
    const key = STORAGE_KEYS.BROWSER.PER_SITE_PROFILES
    const localKey = overflowKey(key)
    const previous = JSON.stringify({ profiles: ["old".repeat(3000)] })
    const next = JSON.stringify({ profiles: ["new".repeat(3000)] })
    vi.mocked(browser.storage.local.get).mockResolvedValueOnce({
      [localKey]: previous
    })
    vi.mocked(browser.storage.local.remove).mockRejectedValueOnce(
      new Error("cleanup interrupted")
    )
    await expect(
      importPortableStorageTransaction({ [key]: next })
    ).rejects.toThrow("cleanup interrupted")
    expect(browser.storage.local.set).toHaveBeenNthCalledWith(1, {
      [localKey]: next
    })
    expect(browser.storage.local.set).toHaveBeenLastCalledWith({
      [localKey]: previous
    })
    expect(storageState.local.has(STORAGE_KEYS.BACKUP.IMPORT_JOURNAL)).toBe(
      false
    )
  })

  it("accepts a native value exactly at the byte limit without encoding it again", async () => {
    const key = STORAGE_KEYS.BROWSER.EXCLUDE_URL_PATTERNS
    const value = JSON.stringify(["x".repeat(8_192 - key.length - 8)])

    await expect(
      importPortableStorageTransaction({ [key]: value })
    ).resolves.toBeUndefined()

    expect(chrome.storage.sync.set).toHaveBeenCalledExactlyOnceWith({
      [key]: value
    })
  })

  it("credits omitted settings before applying a replacement near the total limit", async () => {
    const dropped = STORAGE_KEYS.THEME.PREFERENCE
    const added = STORAGE_KEYS.LANGUAGE
    syncState.set(dropped, "light")
    const sync = chrome.storage.sync
    const getBytesInUse = vi.fn(async (keys: string | string[] | null) =>
      keys === null
        ? 102_390
        : Array.isArray(keys) && keys.includes(dropped)
          ? 50
          : 0
    )
    Object.assign(sync, { getBytesInUse })

    try {
      await importPortableStorageTransaction({ [added]: "en" })

      expect(syncState.has(dropped)).toBe(false)
      expect(syncState.get(added)).toBe("en")
      expect(chrome.storage.sync.remove).toHaveBeenCalledBefore(
        vi.mocked(chrome.storage.sync.set)
      )
    } finally {
      delete (sync as { getBytesInUse?: unknown }).getBytesInUse
    }
  })

  it("restores removed settings when writing the replacement fails", async () => {
    syncState.set(STORAGE_KEYS.THEME.PREFERENCE, "light")
    syncState.set(STORAGE_KEYS.LANGUAGE, "en")
    vi.mocked(chrome.storage.sync.set).mockImplementationOnce(async () => {
      expect(syncState.has(STORAGE_KEYS.LANGUAGE)).toBe(false)
      throw new Error("sync write failed")
    })

    await expect(
      importPortableStorageTransaction({
        [STORAGE_KEYS.THEME.PREFERENCE]: "dark"
      })
    ).rejects.toThrow("sync write failed")

    expect(Object.fromEntries(syncState)).toEqual({
      [STORAGE_KEYS.THEME.PREFERENCE]: "light",
      [STORAGE_KEYS.LANGUAGE]: "en"
    })
    expect(storageState.local.has(STORAGE_KEYS.BACKUP.IMPORT_JOURNAL)).toBe(
      false
    )
  })

  it("keeps a durable journal when rollback fails and recovers on startup", async () => {
    syncState.set(STORAGE_KEYS.THEME.PREFERENCE, "light")
    syncState.set(STORAGE_KEYS.LANGUAGE, "en")
    let setCalls = 0
    vi.mocked(chrome.storage.sync.set).mockImplementation(async (values) => {
      setCalls += 1
      if (setCalls === 1) throw new Error("import set failed")
      if (setCalls === 2) throw new Error("rollback set failed")
      for (const [key, value] of Object.entries(values)) {
        syncState.set(key, structuredClone(value))
      }
    })

    await expect(
      importPortableStorageTransaction({
        [STORAGE_KEYS.THEME.PREFERENCE]: "dark"
      })
    ).rejects.toThrow("Portable settings import and rollback both failed")
    expect(storageState.local.has(STORAGE_KEYS.BACKUP.IMPORT_JOURNAL)).toBe(
      true
    )

    await recoverBackupImport()

    expect(Object.fromEntries(syncState)).toEqual({
      [STORAGE_KEYS.THEME.PREFERENCE]: "light",
      [STORAGE_KEYS.LANGUAGE]: "en"
    })
    expect(storageState.local.has(STORAGE_KEYS.BACKUP.IMPORT_JOURNAL)).toBe(
      false
    )
  })

  it("acknowledges cancellation after an in-flight restore write and stops mutating", async () => {
    let releaseRemove: () => void = () => undefined
    const removeGate = new Promise<void>((resolve) => {
      releaseRemove = resolve
    })
    let markRemoveStarted: () => void = () => undefined
    const removeStarted = new Promise<void>((resolve) => {
      markRemoveStarted = resolve
    })
    storageState.local.set(STORAGE_KEYS.BACKUP.IMPORT_JOURNAL, {
      version: 1,
      phase: "prepared",
      previousSync: {
        [STORAGE_KEYS.THEME.PREFERENCE]: "light"
      }
    })
    vi.mocked(chrome.storage.sync.remove).mockImplementationOnce(async () => {
      markRemoveStarted()
      await removeGate
    })
    const controller = new AbortController()

    const recovery = recoverBackupImport(controller.signal)
    await removeStarted
    expect(chrome.storage.sync.remove).toHaveBeenCalledOnce()

    controller.abort()
    await Promise.resolve()
    expect(chrome.storage.sync.set).not.toHaveBeenCalled()

    releaseRemove()
    await expect(recovery).rejects.toMatchObject({ name: "AbortError" })
    expect(chrome.storage.sync.set).not.toHaveBeenCalled()
    expect(storageState.local.has(STORAGE_KEYS.BACKUP.IMPORT_JOURNAL)).toBe(
      true
    )
  })

  it("keeps an invalid rollback journal without removing the current settings", async () => {
    const key = STORAGE_KEYS.BROWSER.EXCLUDE_URL_PATTERNS
    syncState.set(STORAGE_KEYS.THEME.PREFERENCE, "dark")
    storageState.local.set(STORAGE_KEYS.BACKUP.IMPORT_JOURNAL, {
      version: 1,
      phase: "prepared",
      previousSync: { [key]: JSON.stringify(["x".repeat(9_000)]) }
    })

    await expect(recoverBackupImport()).rejects.toMatchObject({
      key,
      kind: "item"
    })

    expect(chrome.storage.sync.remove).not.toHaveBeenCalled()
    expect(chrome.storage.sync.set).not.toHaveBeenCalled()
    expect(storageState.local.has(STORAGE_KEYS.BACKUP.IMPORT_JOURNAL)).toBe(
      true
    )
  })

  it("discards a malformed journal without applying its rollback payload", async () => {
    storageState.local.set(STORAGE_KEYS.BACKUP.IMPORT_JOURNAL, {
      version: 1,
      phase: "prepared",
      previousSync: "not-an-object"
    })

    await recoverBackupImport()

    expect(chrome.storage.sync.set).not.toHaveBeenCalled()
    expect(chrome.storage.sync.remove).not.toHaveBeenCalled()
    expect(storageState.local.has(STORAGE_KEYS.BACKUP.IMPORT_JOURNAL)).toBe(
      false
    )
  })
})
