import { beforeEach, describe, expect, it, vi } from "vitest"

/**
 * Uses Plasmo's real Storage over an in-memory chrome.storage.sync, so the
 * save → reload round trip runs through the same serialisation as the
 * extension instead of a mock that returns whatever the test wants.
 */
const area: Record<string, unknown> = {}
globalThis.chrome = {
  runtime: { id: "test" },
  storage: {
    sync: {
      get: (keys: string | string[] | null, cb?: (r: object) => void) => {
        const result: Record<string, unknown> = {}
        for (const key of keys === null ? Object.keys(area) : [keys].flat())
          if (key in area) result[key] = area[key]
        cb?.(result)
        return Promise.resolve(result)
      },
      set: (items: Record<string, unknown>, cb?: () => void) => {
        Object.assign(area, items)
        cb?.()
        return Promise.resolve()
      },
      remove: (key: string, cb?: () => void) => {
        delete area[key]
        cb?.()
        return Promise.resolve()
      }
    },
    onChanged: { addListener: () => {} }
  }
} as unknown as typeof chrome
/** The shared setup aliases `browser` to its mock, and Plasmo prefers it. */
;(globalThis as { browser?: unknown }).browser = globalThis.chrome

vi.mock("@/lib/plasmo-global-storage", async () => {
  const { Storage } = await import("@plasmohq/storage")
  return { plasmoSyncStorage: new Storage({ area: "sync" }) }
})

const loadStore = async () => {
  vi.resetModules()
  const { useThemeStore } = await import("../theme")
  await useThemeStore.persist.rehydrate()
  return useThemeStore
}

describe("theme preference", () => {
  beforeEach(() => {
    for (const key of Object.keys(area)) delete area[key]
  })

  it("survives a reload", async () => {
    const first = await loadStore()
    first.getState().setTheme("dark")
    await vi.waitFor(() => expect(Object.keys(area)).toHaveLength(1))

    const reloaded = await loadStore()
    expect(reloaded.getState().theme).toBe("dark")
  })

  it("starts at system when nothing is stored", async () => {
    const store = await loadStore()
    expect(store.getState().theme).toBe("system")
  })
})
