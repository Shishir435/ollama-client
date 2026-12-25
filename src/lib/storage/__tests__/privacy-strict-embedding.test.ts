import { beforeEach, describe, expect, it, vi } from "vitest"

const store = vi.hoisted(() => new Map<string, unknown>())

vi.mock("@/lib/plasmo-global-storage", () => ({
  getPlasmoStoredValue: async (key: string) => store.get(key),
  setPlasmoStoredValue: async (key: string, value: unknown) => {
    store.set(key, value)
  },
  removePlasmoStoredValue: async (key: string) => {
    store.delete(key)
  },
  plasmoDeviceStorage: { get: async (key: string) => store.get(key) }
}))

import { STORAGE_KEYS } from "@/lib/constants"
import { settlePrivacyStrictEmbedding } from "../privacy-strict-embedding"

const { AUTO_EMBED_CHAT, GLOBAL_AUTO_EMBED } = STORAGE_KEYS.EMBEDDINGS
const MEMORY = STORAGE_KEYS.MEMORY.ENABLED
const FILES = STORAGE_KEYS.FILE_UPLOAD.CONFIG
const PAGE_ONLY = STORAGE_KEYS.CHAT.GROUNDED_ONLY_MODE
const PAGE_ACCESS = STORAGE_KEYS.BROWSER.TABS_ACCESS

describe("profiles that applied Privacy strict before it worked", () => {
  beforeEach(() => {
    store.clear()
    store.set(AUTO_EMBED_CHAT, false)
    store.set(GLOBAL_AUTO_EMBED, false)
  })

  it("turns memory and file embedding off, and keeps other file settings", async () => {
    store.set(FILES, { maxFileSize: 5, autoEmbedFiles: true })

    expect(await settlePrivacyStrictEmbedding()).toBe(true)

    expect(store.get(MEMORY)).toBe(false)
    expect(store.get(FILES)).toMatchObject({
      maxFileSize: 5,
      autoEmbedFiles: false
    })
  })

  it("leaves memory on when the user switched it on", async () => {
    store.set(MEMORY, true)
    await settlePrivacyStrictEmbedding()
    expect(store.get(MEMORY)).toBe(true)
    expect(store.get(FILES)).toMatchObject({ autoEmbedFiles: false })
  })

  it.each([
    [false, false],
    [true, true]
  ])(
    "with page access %s, page-only answers end up %s",
    async (access, pageOnly) => {
      store.set(PAGE_ACCESS, access)
      store.set(PAGE_ONLY, true)
      await settlePrivacyStrictEmbedding()
      expect(store.get(PAGE_ONLY)).toBe(pageOnly)
    }
  )

  it("waits for an interrupted import, which would restore the old values", async () => {
    const journal = STORAGE_KEYS.BACKUP.IMPORT_JOURNAL
    store.set(journal, { version: 1 })
    expect(await settlePrivacyStrictEmbedding()).toBe(false)
    expect(store.has(MEMORY)).toBe(false)

    store.delete(journal)
    expect(await settlePrivacyStrictEmbedding()).toBe(true)
    expect(store.get(MEMORY)).toBe(false)
  })

  it("is repeated when it was cut short", async () => {
    const signal = AbortSignal.abort()
    await expect(settlePrivacyStrictEmbedding(signal)).rejects.toThrow()
    expect(await settlePrivacyStrictEmbedding()).toBe(true)
    expect(store.get(MEMORY)).toBe(false)
  })

  it("runs once, so a later choice is kept", async () => {
    await settlePrivacyStrictEmbedding()
    store.set(MEMORY, true)
    store.set(FILES, { autoEmbedFiles: true })

    expect(await settlePrivacyStrictEmbedding()).toBe(false)
    expect(store.get(MEMORY)).toBe(true)
    expect(store.get(FILES)).toEqual({ autoEmbedFiles: true })
  })

  it.each([
    ["neither switch is stored", []],
    ["only one is off", [[AUTO_EMBED_CHAT, false]]]
  ] as [string, [string, unknown][]][])(
    "changes nothing when %s",
    async (_name, stored) => {
      store.clear()
      for (const [key, value] of stored) store.set(key, value)
      expect(await settlePrivacyStrictEmbedding()).toBe(false)
      expect([...store]).toEqual(stored)
    }
  )
})
