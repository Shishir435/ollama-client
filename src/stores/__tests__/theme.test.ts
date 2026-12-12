import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { STORAGE_KEYS } from "@/lib/constants"
import { plasmoSyncStorage } from "@/lib/plasmo-global-storage"
import { parseStoredTheme } from "@/types/ui-state"

vi.mock("@/lib/plasmo-global-storage", () => ({
  plasmoSyncStorage: {
    get: vi.fn().mockResolvedValue(null),
    set: vi.fn().mockResolvedValue(undefined)
  }
}))

const addListener = vi.fn()
const key = STORAGE_KEYS.THEME.PREFERENCE

beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
  vi.stubGlobal("chrome", { storage: { onChanged: { addListener } } })
})

afterEach(() => vi.unstubAllGlobals())

it("keeps a user choice made while the saved theme was loading", async () => {
  let complete!: (value: string) => void
  vi.mocked(plasmoSyncStorage.get).mockReturnValueOnce(
    new Promise<string>((resolve) => {
      complete = resolve
    })
  )
  const { useThemeStore } = await import("../theme")
  useThemeStore.getState().setTheme("dark")
  complete("light")
  await Promise.resolve()
  expect(useThemeStore.getState().theme).toBe("dark")
})

it.each(["dark", "light", "system"] as const)(
  "reloads the saved %s preference",
  async (theme) => {
    const { useThemeStore } = await import("../theme")
    expect(useThemeStore.getState().theme).toBe("system")
    useThemeStore.getState().setTheme(theme)
    const [name, saved] = vi.mocked(plasmoSyncStorage.set).mock.calls[0]
    expect(name).toBe(key)
    vi.mocked(plasmoSyncStorage.get).mockResolvedValueOnce(saved)
    vi.resetModules()
    const reloaded = await import("../theme")
    expect(reloaded.useThemeStore.getState().theme).toBe(theme)
    expect(plasmoSyncStorage.set).toHaveBeenCalledTimes(1)
  }
)

it("applies changes and resets from other windows without writing back", async () => {
  const { useThemeStore } = await import("../theme")
  const notify = addListener.mock.calls[0][0]
  for (const theme of ["dark", "dark", "light"]) {
    notify(
      { [key]: { newValue: JSON.stringify({ state: { theme }, version: 0 }) } },
      "sync"
    )
    expect(useThemeStore.getState().theme).toBe(theme)
  }
  notify({ [key]: {} }, "sync")
  expect(useThemeStore.getState().theme).toBe("system")
  expect(plasmoSyncStorage.set).not.toHaveBeenCalled()
})

it("accepts legacy preferences and ignores malformed ones", () => {
  expect(parseStoredTheme("dark")).toBe("dark")
  expect(
    parseStoredTheme(
      JSON.stringify(JSON.stringify({ state: { theme: "light" } }))
    )
  ).toBe("light")
  expect(parseStoredTheme("{")).toBe("system")
  expect(parseStoredTheme({ state: { theme: "unknown" } })).toBe("system")
})
