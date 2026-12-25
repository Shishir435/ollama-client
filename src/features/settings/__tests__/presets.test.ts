import { beforeEach, describe, expect, it, vi } from "vitest"

const store = vi.hoisted(() => new Map<string, unknown>())

vi.mock("@/lib/plasmo-global-storage", () => ({
  getPlasmoStoredValue: async (key: string) => store.get(key),
  setPlasmoStoredValue: async (key: string, value: unknown) => {
    store.set(key, value)
  }
}))

import { DEFAULT_FILE_UPLOAD_CONFIG, STORAGE_KEYS } from "@/lib/constants"
import { readSetting } from "@/lib/storage/setting-access"
import { SETTINGS } from "@/lib/storage/settings"
import { applyStorageWrites } from "../apply-settings"
import { getPresetFieldMeta } from "../preset-field-meta"
import { getPreset, SETTINGS_PRESETS } from "../presets"

const flattenKeys = (obj: object): string[] =>
  Object.values(obj).flatMap((v) =>
    typeof v === "string" ? [v] : flattenKeys(v as object)
  )
const VALID_STORAGE_KEYS = new Set(flattenKeys(STORAGE_KEYS))

describe("settings presets", () => {
  beforeEach(() => store.clear())

  it("defines the four expected presets", () => {
    expect(SETTINGS_PRESETS.map((p) => p.id)).toEqual([
      "fast",
      "balanced",
      "large-context",
      "privacy-strict"
    ])
  })

  it("every preset write targets a real storage key", () => {
    for (const preset of SETTINGS_PRESETS) {
      for (const write of preset.writes) {
        expect(
          VALID_STORAGE_KEYS.has(write.storageKey),
          `${preset.id}: ${write.storageKey}`
        ).toBe(true)
      }
    }
  })

  it("every preset has at least one write", () => {
    for (const preset of SETTINGS_PRESETS) {
      expect(preset.writes.length, preset.id).toBeGreaterThan(0)
    }
  })

  it("balanced is sourced from section defaults (has field writes)", () => {
    const balanced = getPreset("balanced")
    expect(balanced?.writes.some((w) => w.field)).toBe(true)
  })

  it("privacy-strict turns page access off, and page-only answers with it", () => {
    const writes = getPreset("privacy-strict")?.writes ?? []
    expect(
      writes.find((w) => w.storageKey === STORAGE_KEYS.BROWSER.TABS_ACCESS)
        ?.value
    ).toBe(false)
    expect(
      writes.find((w) => w.storageKey === STORAGE_KEYS.CHAT.GROUNDED_ONLY_MODE)
        ?.value
    ).toBe(false)
  })

  it("privacy-strict turns off the switches that embedding reads", async () => {
    await applyStorageWrites(getPreset("privacy-strict")?.writes ?? [])

    expect(await readSetting(SETTINGS.MEMORY_ENABLED)).toBe(false)
    expect(await readSetting(SETTINGS.FILE_UPLOAD_CONFIG)).toEqual({
      ...DEFAULT_FILE_UPLOAD_CONFIG,
      autoEmbedFiles: false
    })
  })

  it("previews every privacy-strict write in words, not by its storage key", () => {
    for (const write of getPreset("privacy-strict")?.writes ?? []) {
      const { labelKey, descriptionKey } = getPresetFieldMeta(write)
      expect(
        labelKey ?? descriptionKey,
        `${write.storageKey}.${write.field ?? ""}`
      ).toBeDefined()
    }
  })

  it("getPreset returns undefined for unknown id", () => {
    expect(getPreset("nope")).toBeUndefined()
  })
})
