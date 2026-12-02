import { beforeEach, describe, expect, it, vi } from "vitest"

const store = vi.hoisted(() => new Map<string, unknown>())

vi.mock("@/lib/plasmo-global-storage", () => ({
  getPlasmoStoredValue: async (key: string) => store.get(key),
  setPlasmoStoredValue: async (key: string, value: unknown) => {
    store.set(key, value)
  }
}))

import {
  DEFAULT_CONTENT_EXTRACTION_CONFIG,
  STORAGE_KEYS
} from "@/lib/constants"
import { settleLegacySelectionActionsDefault } from "../selection-actions-default"

const CONFIG = STORAGE_KEYS.BROWSER.CONTENT_EXTRACTION_CONFIG
const HANDLED = STORAGE_KEYS.APP_LIFECYCLE.SELECTION_ACTIONS_DEFAULT_HANDLED

describe("selection toolbar default", () => {
  beforeEach(() => store.clear())

  it("is off for a fresh install", async () => {
    expect(DEFAULT_CONTENT_EXTRACTION_CONFIG.selectionActionsEnabled).toBe(
      false
    )
    expect(await settleLegacySelectionActionsDefault("install")).toBe(false)
    expect(store.has(CONFIG)).toBe(false)
    expect(store.get(HANDLED)).toBe(true)
  })

  it("keeps the toolbar on for a profile that never stored the switch", async () => {
    store.set(CONFIG, { selectionActionsMinChars: 5 })
    expect(await settleLegacySelectionActionsDefault("update")).toBe(true)
    expect(store.get(CONFIG)).toMatchObject({
      selectionActionsEnabled: true,
      showSelectionButton: true,
      selectionActionsMinChars: 5
    })
  })

  it("keeps it on for a profile with no stored config at all", async () => {
    await settleLegacySelectionActionsDefault("update")
    expect(store.get(CONFIG)).toMatchObject({ selectionActionsEnabled: true })
  })

  it("never rewrites a switch the config already names", async () => {
    const stored = { selectionActionsEnabled: false, showSelectionButton: true }
    store.set(CONFIG, stored)
    expect(await settleLegacySelectionActionsDefault("update")).toBe(false)
    expect(store.get(CONFIG)).toBe(stored)
  })

  it("settles each switch on its own when the config names only one", async () => {
    store.set(CONFIG, { selectionActionsEnabled: false })
    expect(await settleLegacySelectionActionsDefault("update")).toBe(true)
    expect(store.get(CONFIG)).toMatchObject({
      selectionActionsEnabled: false,
      showSelectionButton: true
    })
  })

  it("settles once: a later update does not read a new install as old", async () => {
    await settleLegacySelectionActionsDefault("install")
    expect(await settleLegacySelectionActionsDefault("update")).toBe(false)
    expect(store.has(CONFIG)).toBe(false)
  })
})
