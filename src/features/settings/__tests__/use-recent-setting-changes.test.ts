import { act, renderHook, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { DEFAULT_GROUNDED_ONLY_MODE, STORAGE_KEYS } from "@/lib/constants"
import {
  getPlasmoStoredValue,
  setPlasmoStoredValue
} from "@/lib/plasmo-global-storage"
import {
  clearSettingChanges,
  recordSettingChanges
} from "@/lib/settings-history/settings-history"
import {
  formatChangedAgo,
  useRecentSettingChanges
} from "../use-recent-setting-changes"

const KEY = STORAGE_KEYS.CHAT.GROUNDED_ONLY_MODE

describe("useRecentSettingChanges", () => {
  beforeEach(async () => {
    await clearSettingChanges()
    vi.mocked(setPlasmoStoredValue).mockClear()
  })

  it("lists only the latest change to each labelled setting", async () => {
    await recordSettingChanges([
      { at: 1, storageKey: KEY, from: false, to: true },
      { at: 2, storageKey: "not-a-setting", to: 1 },
      { at: 3, storageKey: KEY, from: true, to: false }
    ])
    const { result } = renderHook(() => useRecentSettingChanges())
    await waitFor(() => expect(result.current.recent).toHaveLength(1))
    expect(result.current.recent[0]?.change).toMatchObject({ at: 3, to: false })
    expect(result.current.recent[0]?.setting.entry.id).toBe(
      "grounded-only-mode"
    )
  })

  it("puts the earlier value back, and refuses once the setting moved on", async () => {
    await recordSettingChanges([
      { at: 1, storageKey: KEY, to: !DEFAULT_GROUNDED_ONLY_MODE }
    ])
    const { result } = renderHook(() => useRecentSettingChanges())
    await waitFor(() => expect(result.current.recent).toHaveLength(1))
    const item = result.current.recent[0]
    if (!item) throw new Error("no change")

    vi.mocked(getPlasmoStoredValue).mockResolvedValueOnce(
      !DEFAULT_GROUNDED_ONLY_MODE
    )
    await act(async () => expect(await result.current.undo(item)).toBe(true))
    expect(setPlasmoStoredValue).toHaveBeenCalledWith(
      KEY,
      DEFAULT_GROUNDED_ONLY_MODE
    )

    vi.mocked(setPlasmoStoredValue).mockClear()
    vi.mocked(getPlasmoStoredValue).mockResolvedValueOnce(
      DEFAULT_GROUNDED_ONLY_MODE
    )
    await act(async () => expect(await result.current.undo(item)).toBe(false))
    expect(setPlasmoStoredValue).not.toHaveBeenCalled()
  })

  it("says how long ago in the user's language", () => {
    const now = Date.UTC(2026, 11, 4, 12)
    expect(formatChangedAgo(now - 86_400_000, "en", now)).toBe("yesterday")
    expect(formatChangedAgo(now - 3 * 60_000, "en", now)).toBe("3 minutes ago")
  })
})
