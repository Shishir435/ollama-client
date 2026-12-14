import { beforeEach, describe, expect, it, vi } from "vitest"
import { browser } from "@/lib/browser-api"
import { DEFAULT_EMBEDDING_CONFIG, STORAGE_KEYS } from "@/lib/constants"
import { writePortableValue } from "@/lib/storage/portable-overflow"
import {
  clearSettingChanges,
  diffStorageChange,
  initializePortableSettingsHistory,
  listSettingChanges,
  recordSettingChanges,
  SETTINGS_HISTORY_LIMIT
} from "../settings-history"

const json = (value: unknown) => JSON.stringify(value)

describe("settings history", () => {
  beforeEach(async () => {
    initializePortableSettingsHistory()
    await clearSettingChanges()
  })

  it("records a switch and the tracked fields of a config object", () => {
    expect(
      diffStorageChange(
        STORAGE_KEYS.CHAT.GROUNDED_ONLY_MODE,
        { newValue: json(true) },
        1
      )
    ).toEqual([
      { at: 1, storageKey: STORAGE_KEYS.CHAT.GROUNDED_ONLY_MODE, to: true }
    ])

    const before = { ...DEFAULT_EMBEDDING_CONFIG }
    const after = {
      ...DEFAULT_EMBEDDING_CONFIG,
      chunkSize: before.chunkSize + 100
    }
    expect(
      diffStorageChange(
        STORAGE_KEYS.EMBEDDINGS.CONFIG,
        { oldValue: json(before), newValue: json(after) },
        2
      )
    ).toEqual([
      {
        at: 2,
        storageKey: STORAGE_KEYS.EMBEDDINGS.CONFIG,
        field: "chunkSize",
        from: before.chunkSize,
        to: after.chunkSize
      }
    ])
  })

  it.each([
    ["a removed key, which a reset or an erase made", { oldValue: json(true) }],
    ["an unchanged value", { oldValue: json(true), newValue: json(true) }]
  ])("records nothing for %s", (_, change) => {
    expect(
      diffStorageChange(STORAGE_KEYS.CHAT.GROUNDED_ONLY_MODE, change, 1)
    ).toEqual([])
  })

  it("only records actual chat size changes when appearance is first saved", () => {
    const key = STORAGE_KEYS.THEME.APPEARANCE
    expect(
      diffStorageChange(
        key,
        { newValue: json({ palette: "ocean", fontSize: 15 }) },
        1
      )
    ).toEqual([])
    expect(
      diffStorageChange(
        key,
        { newValue: json({ palette: "ocean", fontSize: 18 }) },
        1
      )
    ).toEqual([{ at: 1, storageKey: key, field: "fontSize", from: 15, to: 18 }])
  })

  it("records web search being turned on, never its address or key", () => {
    expect(
      diffStorageChange(
        STORAGE_KEYS.WEB_SEARCH.CONFIG,
        {
          oldValue: json({
            endpoint: "http://a",
            apiKey: "secret",
            enabled: false
          }),
          newValue: json({
            endpoint: "http://b",
            apiKey: "other",
            enabled: true
          })
        },
        1
      )
    ).toEqual([
      {
        at: 1,
        storageKey: STORAGE_KEYS.WEB_SEARCH.CONFIG,
        field: "enabled",
        from: false,
        to: true
      }
    ])
  })

  it.each([
    [250, []],
    [300, [{ field: "scrollDelay", from: 250, to: 300 }]]
  ])(
    "uses the effective overflow value when moving back to sync (%s)",
    async (scrollDelay, changes) => {
      const key = STORAGE_KEYS.BROWSER.CONTENT_EXTRACTION_CONFIG
      const localKey = STORAGE_KEYS.PORTABLE_OVERFLOW[key]
      vi.mocked(browser.storage.local.get).mockResolvedValueOnce({
        [localKey]: json({
          scrollDelay: 250,
          siteOverrides: { ["x".repeat(9000)]: { enabled: false } }
        })
      })
      const writeSync = vi.fn().mockResolvedValue(undefined)
      await writePortableValue(key, { scrollDelay }, writeSync)

      expect(writeSync).toHaveBeenCalledOnce()
      expect(browser.storage.local.remove).toHaveBeenCalledWith(localKey)
      expect(browser.storage.sync.get).not.toHaveBeenCalled()
      expect(await listSettingChanges()).toMatchObject(changes)
    }
  )

  it("records the first overflow write against the previous synced value", async () => {
    const key = STORAGE_KEYS.BROWSER.CONTENT_EXTRACTION_CONFIG
    vi.mocked(browser.storage.local.get).mockResolvedValueOnce({})
    vi.mocked(browser.storage.sync.get).mockResolvedValueOnce({
      [key]: json({ scrollDelay: 100 })
    })

    await writePortableValue(
      key,
      {
        scrollDelay: 250,
        siteOverrides: { ["x".repeat(9000)]: { enabled: false } }
      },
      vi.fn()
    )

    expect(await listSettingChanges()).toMatchObject([
      { storageKey: key, field: "scrollDelay", from: 100, to: 250 }
    ])
  })

  it("does not expose older portable entries with an unverified baseline", async () => {
    await recordSettingChanges([
      {
        at: 1,
        storageKey: STORAGE_KEYS.BROWSER.CONTENT_EXTRACTION_CONFIG,
        field: "scrollDelay",
        from: 100,
        to: 250
      }
    ])
    expect(await listSettingChanges()).toEqual([])
  })

  it("keeps the newest changes up to its limit", async () => {
    const changes = Array.from(
      { length: SETTINGS_HISTORY_LIMIT + 5 },
      (_, index) => ({ at: index, storageKey: "k", to: index })
    )
    await recordSettingChanges(changes)
    const listed = await listSettingChanges()
    expect(listed).toHaveLength(SETTINGS_HISTORY_LIMIT)
    expect(listed[0]?.to).toBe(SETTINGS_HISTORY_LIMIT + 4)
    expect(listed.at(-1)?.to).toBe(5)
  })
})
