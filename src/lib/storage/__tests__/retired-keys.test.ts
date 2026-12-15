import { beforeEach, describe, expect, it, vi } from "vitest"

const area = vi.hoisted(() => ({
  sync: { remove: vi.fn().mockResolvedValue(undefined) },
  local: { remove: vi.fn().mockResolvedValue(undefined) }
}))

vi.mock("@/lib/browser-api", () => ({ browser: { storage: area } }))

import { removeRetiredStorageKeys } from "../retired-keys"
import { RETIRED_STORAGE_KEYS } from "../storage-key-registry"

describe("removeRetiredStorageKeys", () => {
  beforeEach(() => vi.clearAllMocks())

  it("removes only the explicit retired agent keys from sync and local", async () => {
    await removeRetiredStorageKeys()
    for (const storage of [area.sync, area.local]) {
      expect(storage.remove).toHaveBeenCalledOnce()
      expect(storage.remove).toHaveBeenCalledWith([...RETIRED_STORAGE_KEYS])
    }
    expect(RETIRED_STORAGE_KEYS).toContain("agent-enabled-v1")
    expect(RETIRED_STORAGE_KEYS).toHaveLength(10)
  })
})
