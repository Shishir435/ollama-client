import { expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  listeners: new Set<(changes: Record<string, unknown>) => void>()
}))
vi.mock("@/lib/browser-api", () => ({
  browser: {
    storage: {
      onChanged: {
        addListener: (listener: () => void) => mocks.listeners.add(listener),
        removeListener: (listener: () => void) =>
          mocks.listeners.delete(listener)
      }
    }
  },
  isFirefox: () => false
}))
vi.mock("@/contents/url-filter", () => ({
  resolveExcludedUrlPatterns: vi.fn(),
  urlMatchesAny: vi.fn()
}))
vi.mock("@/lib/per-site-profiles", () => ({ isNeverReadUrl: vi.fn() }))

import { watchTabAccess } from "@/lib/browser-tab-access"
import { STORAGE_KEYS } from "@/lib/constants"
import { overflowKey } from "@/lib/storage/portable-overflow"

it("tells of every setting that decides which pages may be read", () => {
  const { BROWSER } = STORAGE_KEYS
  const changed = vi.fn()
  const stop = watchTabAccess(changed)
  const change = (key: string) => {
    for (const listener of mocks.listeners) listener({ [key]: {} })
  }
  change("theme")
  expect(changed).not.toHaveBeenCalled()
  const keys = [
    BROWSER.TABS_ACCESS,
    BROWSER.EXCLUDE_URL_PATTERNS,
    BROWSER.CONTENT_EXTRACTION_CONFIG,
    BROWSER.PER_SITE_PROFILES,
    overflowKey(BROWSER.CONTENT_EXTRACTION_CONFIG),
    overflowKey(BROWSER.PER_SITE_PROFILES)
  ]
  for (const key of keys) {
    expect(key).toBeTruthy()
    change(key)
  }
  expect(changed).toHaveBeenCalledTimes(keys.length)
  stop()
  expect(mocks.listeners.size).toBe(0)
})
