import { describe, expect, it, vi } from "vitest"
import browser from "@/lib/browser-api"
import { STORAGE_KEYS } from "@/lib/constants"
import {
  portableOverflowKeys,
  overflowKey
} from "@/lib/storage/portable-overflow"

vi.unmock("@/lib/plasmo-global-storage")

describe("plasmoSyncStorage", () => {
  it("exposes the legacy sync storage handle", async () => {
    const { plasmoSyncStorage } = await import("../plasmo-global-storage")

    expect(plasmoSyncStorage).toBeDefined()
    expect(typeof plasmoSyncStorage.get).toBe("function")
    expect(typeof plasmoSyncStorage.set).toBe("function")
  })

  it("routes device-local keys to local storage", async () => {
    const {
      getPlasmoStorageForKey,
      isDeviceLocalStorageKey,
      plasmoDeviceStorage
    } = await import("../plasmo-global-storage")

    expect(
      isDeviceLocalStorageKey(STORAGE_KEYS.BROWSER.PENDING_SELECTION_TEXT)
    ).toBe(true)
    expect(
      getPlasmoStorageForKey(STORAGE_KEYS.BROWSER.PENDING_SELECTION_TEXT)
    ).toBe(plasmoDeviceStorage)
  })

  it("preserves a web search config saved while its legacy sync copy was being read", async () => {
    const { getPlasmoStoredValue, plasmoDeviceStorage, plasmoSyncStorage } =
      await import("../plasmo-global-storage")
    const { setWebSearchConfig, DEFAULT_WEB_SEARCH_CONFIG } =
      await import("../tools/web-search/config")
    const key = STORAGE_KEYS.WEB_SEARCH.CONFIG
    const edited = { ...DEFAULT_WEB_SEARCH_CONFIG, apiKey: "new-key" }
    const legacy = { provider: "searxng", enabled: true }
    let finishRead!: (value: typeof legacy) => void
    const oldRead = new Promise<typeof legacy>((resolve) => {
      finishRead = resolve
    })
    const readSync = vi
      .spyOn(plasmoSyncStorage, "get")
      .mockReturnValueOnce(oldRead)
    let saved: unknown
    const readLocal = vi
      .spyOn(plasmoDeviceStorage, "get")
      .mockImplementation(async () => saved as never)
    const writeLocal = vi
      .spyOn(plasmoDeviceStorage, "set")
      .mockImplementation(async (_key, value) => {
        saved = value
        return null
      })
    try {
      const reading = getPlasmoStoredValue(key)
      await vi.waitFor(() => expect(readSync).toHaveBeenCalledWith(key))
      await setWebSearchConfig(edited)
      finishRead(legacy)
      expect(await reading).toEqual(edited)
      expect(saved).toEqual(edited)
    } finally {
      finishRead(legacy)
      readSync.mockRestore()
      readLocal.mockRestore()
      writeLocal.mockRestore()
    }
  })

  it.each([...portableOverflowKeys])(
    "keeps large %s edits on this device and resumes sync when they shrink",
    async (key) => {
      const { getPlasmoStoredValue, setPlasmoStoredValue } =
        await import("../plasmo-global-storage")
      const localKey = overflowKey(key)
      const large = "日".repeat(3_000)
      await setPlasmoStoredValue(key, large)
      expect(browser.storage.sync.set).not.toHaveBeenCalled()
      expect(browser.storage.local.set).toHaveBeenCalledWith({
        [localKey]: JSON.stringify(large)
      })
      vi.mocked(browser.storage.local.get).mockResolvedValueOnce({
        [localKey]: JSON.stringify(large)
      })
      expect(await getPlasmoStoredValue(key)).toBe(large)
      vi.mocked(browser.storage.local.get).mockResolvedValueOnce({
        [localKey]: JSON.stringify(large)
      })
      await setPlasmoStoredValue(key, "small")
      expect(browser.storage.sync.set).toHaveBeenCalledWith({
        [key]: JSON.stringify("small")
      })
      expect(browser.storage.local.remove).toHaveBeenCalledWith(localKey)
    }
  )

  it("checks for a local override before committing a smaller sync value", async () => {
    const { setPlasmoStoredValue } = await import("../plasmo-global-storage")
    vi.mocked(browser.storage.local.get).mockRejectedValueOnce(
      new Error("Local storage unavailable")
    )
    await expect(
      setPlasmoStoredValue(STORAGE_KEYS.BROWSER.PER_SITE_PROFILES, [])
    ).rejects.toThrow("Local storage unavailable")
    expect(browser.storage.sync.set).not.toHaveBeenCalled()
  })

  it("routes sync-safe keys to sync storage", async () => {
    const {
      getPlasmoStorageForKey,
      isDeviceLocalStorageKey,
      plasmoSyncStorage
    } = await import("../plasmo-global-storage")

    expect(isDeviceLocalStorageKey(STORAGE_KEYS.LANGUAGE)).toBe(false)
    expect(getPlasmoStorageForKey(STORAGE_KEYS.LANGUAGE)).toBe(
      plasmoSyncStorage
    )
  })

  describe("sync quota enforcement", () => {
    const oversized = "x".repeat(9_000)

    it("rejects an over-quota write made through set", async () => {
      const { plasmoSyncStorage } = await import("../plasmo-global-storage")

      await expect(
        plasmoSyncStorage.set(STORAGE_KEYS.LANGUAGE, oversized)
      ).rejects.toMatchObject({
        name: "SyncStorageQuotaError",
        kind: "item"
      })
    })

    it("rejects an over-quota write made through setMany", async () => {
      const { plasmoSyncStorage } = await import("../plasmo-global-storage")

      await expect(
        plasmoSyncStorage.setMany({ [STORAGE_KEYS.LANGUAGE]: oversized })
      ).rejects.toMatchObject({ key: STORAGE_KEYS.LANGUAGE, kind: "item" })
    })

    it("rejects a batch whose items fit separately but exceed total quota together", async () => {
      const { plasmoSyncStorage } = await import("../plasmo-global-storage")
      const sync = browser.storage.sync
      const getBytesInUse = vi.fn(async (keys: string | string[] | null) =>
        keys === null ? 102_385 : 0
      )
      sync.getBytesInUse = getBytesInUse

      try {
        await expect(
          plasmoSyncStorage.setMany({ a: "x", b: "x" })
        ).rejects.toMatchObject({ kind: "total", predictedBytes: 102_401 })
        expect(getBytesInUse.mock.calls).toEqual([[null], [["a", "b"]]])
        expect(sync.set).not.toHaveBeenCalled()
      } finally {
        delete (sync as { getBytesInUse?: unknown }).getBytesInUse
      }
    })

    it("measures the actual namespaced key and once-serialized Plasmo value", async () => {
      const { plasmoSyncStorage } = await import("../plasmo-global-storage")
      const key = "a"
      const nativeKey = "é:a"
      const content = "x".repeat(8_192 - 4 - 6)
      const toJSON = vi.fn(() => content)
      plasmoSyncStorage.setNamespace("é:")

      try {
        await expect(plasmoSyncStorage.set(key, { toJSON })).resolves.toBeNull()
        expect(toJSON).toHaveBeenCalledOnce()
        expect(browser.storage.sync.set).toHaveBeenCalledExactlyOnceWith({
          [nativeKey]: JSON.stringify(content)
        })
        await expect(
          plasmoSyncStorage.set(key, `${content}x`)
        ).rejects.toMatchObject({
          key: nativeKey,
          predictedBytes: 8_193
        })
      } finally {
        plasmoSyncStorage.setNamespace("")
      }
    })

    it("leaves local storage unguarded — it has no per-item ceiling", async () => {
      const { plasmoDeviceStorage } = await import("../plasmo-global-storage")
      const set = vi
        .spyOn(plasmoDeviceStorage, "set")
        .mockResolvedValueOnce(null)

      await expect(
        plasmoDeviceStorage.set(STORAGE_KEYS.PROVIDER.SECRETS, oversized)
      ).resolves.not.toThrow()
      expect(set).toHaveBeenCalled()
    })

    it("checks a sync write once, not once per wrapper layer", async () => {
      // setPlasmoStoredValue used to assert the quota itself and then call an
      // instance that now asserts it again — two getBytesInUse round trips per
      // write, on the hot path for every settings change.
      const sync = browser.storage.sync as unknown as {
        getBytesInUse?: (keys: string | string[] | null) => Promise<number>
      }
      const getBytesInUse = vi.fn(async () => 1)
      sync.getBytesInUse = getBytesInUse

      const { setPlasmoStoredValue } = await import("../plasmo-global-storage")
      await setPlasmoStoredValue(STORAGE_KEYS.LANGUAGE, "en")

      // One assertion => two reads (total + this key).
      expect(getBytesInUse).toHaveBeenCalledTimes(2)
      delete sync.getBytesInUse
    })
  })

  describe("device-local scope enforcement", () => {
    it("refuses a device-local key written through the sync handle", async () => {
      const { plasmoSyncStorage } = await import("../plasmo-global-storage")

      await expect(
        plasmoSyncStorage.set(STORAGE_KEYS.PROVIDER.SECRETS, {
          openai: "sk-secret"
        })
      ).rejects.toMatchObject({
        name: "DeviceLocalKeyInSyncError",
        key: STORAGE_KEYS.PROVIDER.SECRETS
      })
    })

    it("refuses one inside a setMany batch rather than writing the rest", async () => {
      const { plasmoSyncStorage } = await import("../plasmo-global-storage")

      await expect(
        plasmoSyncStorage.setMany({
          [STORAGE_KEYS.LANGUAGE]: "en",
          [STORAGE_KEYS.PROVIDER.SECRETS]: { openai: "sk-secret" }
        })
      ).rejects.toMatchObject({ name: "DeviceLocalKeyInSyncError" })
    })

    it("still allows removing a device-local key from sync", async () => {
      // getPlasmoStoredValue reads a legacy sync value and deletes it as part
      // of moving the key to local; blocking that would strand the copy it is
      // trying to clean up.
      const { plasmoSyncStorage } = await import("../plasmo-global-storage")
      const remove = vi
        .spyOn(plasmoSyncStorage, "remove")
        .mockResolvedValueOnce(undefined)

      await expect(
        plasmoSyncStorage.remove(STORAGE_KEYS.PROVIDER.SECRETS)
      ).resolves.toBeUndefined()
      expect(remove).toHaveBeenCalled()
    })

    it("leaves sync-safe keys alone", async () => {
      const { plasmoSyncStorage } = await import("../plasmo-global-storage")
      vi.spyOn(plasmoSyncStorage, "set").mockResolvedValueOnce(null)

      await expect(
        plasmoSyncStorage.set(STORAGE_KEYS.LANGUAGE, "en")
      ).resolves.not.toThrow()
    })
  })

  it("moves legacy sync values into local storage on first device-local read", async () => {
    const { getPlasmoStoredValue, plasmoDeviceStorage, plasmoSyncStorage } =
      await import("../plasmo-global-storage")
    const key = STORAGE_KEYS.WEB_SEARCH.CONFIG
    const config = { backend: "searxng", baseUrl: "http://localhost:8080" }

    vi.spyOn(plasmoDeviceStorage, "get").mockResolvedValue(undefined)
    vi.spyOn(plasmoDeviceStorage, "set").mockResolvedValueOnce(null)
    vi.spyOn(plasmoSyncStorage, "get").mockResolvedValue(config)
    vi.spyOn(plasmoSyncStorage, "remove").mockResolvedValueOnce(undefined)

    await expect(getPlasmoStoredValue(key)).resolves.toEqual(config)
    expect(plasmoDeviceStorage.set).toHaveBeenCalledWith(key, config)
    expect(plasmoSyncStorage.remove).toHaveBeenCalledWith(key)
  })

  it("holds text on its way to a chat in memory, not on disk", async () => {
    vi.resetModules()
    Object.assign(chrome.storage, { session: { get: vi.fn(), set: vi.fn() } })
    try {
      const { getPlasmoStorageForKey, plasmoDeviceStorage } =
        await import("../plasmo-global-storage")
      for (const key of [
        STORAGE_KEYS.BROWSER.PENDING_SELECTION_TEXT,
        STORAGE_KEYS.BROWSER.PENDING_OMNIBOX_QUERY,
        STORAGE_KEYS.BROWSER.PENDING_FIND_PAGE
      ]) {
        const storage = getPlasmoStorageForKey(key)
        expect(storage).not.toBe(plasmoDeviceStorage)
        expect((storage as unknown as { area: string }).area).toBe("session")
      }
    } finally {
      delete (chrome.storage as { session?: unknown }).session
      vi.resetModules()
    }
  })
})
