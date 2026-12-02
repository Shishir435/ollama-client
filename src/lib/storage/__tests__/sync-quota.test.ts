import { describe, expect, it, vi } from "vitest"
import browser from "@/lib/browser-api"
import {
  assertSyncStorageQuota,
  type SyncStorageQuotaError
} from "@/lib/storage/sync-quota"

describe("sync storage quota guard", () => {
  it("rejects values above the 8 KiB per-item limit before write", async () => {
    await expect(
      assertSyncStorageQuota({ "large-setting": "x".repeat(9_000) })
    ).rejects.toMatchObject({
      name: "SyncStorageQuotaError",
      key: "large-setting",
      kind: "item",
      limitBytes: 8_192
    } satisfies Partial<SyncStorageQuotaError>)
  })

  it("charges UTF-8 bytes of the key without JSON syntax", async () => {
    const key = 'é"'
    const fittingValue = "x".repeat(8_187)

    await expect(
      assertSyncStorageQuota({ [key]: fittingValue })
    ).resolves.toBeUndefined()
    await expect(
      assertSyncStorageQuota({ [key]: `${fittingValue}x` })
    ).rejects.toMatchObject({ key, predictedBytes: 8_193 })
  })

  it("charges Chromium's additional JSON escapes", async () => {
    await expect(
      assertSyncStorageQuota({ h: "<".repeat(1_364) + "\u2028\u2029" })
    ).rejects.toMatchObject({ kind: "item", predictedBytes: 8_199 })
  })

  it("rejects writes that would exceed total sync quota", async () => {
    const sync = browser.storage.sync as typeof browser.storage.sync & {
      getBytesInUse: (keys: string | string[] | null) => Promise<number>
    }
    const getBytesInUse = vi.fn(async (keys: string | string[] | null) =>
      keys === null ? 102_390 : 5
    )
    sync.getBytesInUse = getBytesInUse

    await expect(
      assertSyncStorageQuota({ "new-setting": "value" })
    ).rejects.toMatchObject({ kind: "total", limitBytes: 102_400 })
    delete (sync as { getBytesInUse?: unknown }).getBytesInUse
  })

  it("checks the whole batch and credits each replaced or removed key once", async () => {
    const sync = browser.storage.sync
    const getBytesInUse = vi.fn(async (keys: string | string[] | null) =>
      keys === null ? 102_390 : 10
    )
    sync.getBytesInUse = getBytesInUse

    try {
      await expect(
        assertSyncStorageQuota({ a: "x".repeat(8), b: "x".repeat(8) })
      ).rejects.toMatchObject({ kind: "total", predictedBytes: 102_402 })
      expect(getBytesInUse.mock.calls).toEqual([[null], [["a", "b"]]])
      getBytesInUse.mockClear()

      await expect(
        assertSyncStorageQuota(
          { a: "hello", b: "hello" },
          { removing: ["a", "c"] }
        )
      ).resolves.toBeUndefined()
      expect(getBytesInUse.mock.calls).toEqual([[null], [["a", "b", "c"]]])
    } finally {
      delete (sync as { getBytesInUse?: unknown }).getBytesInUse
    }
  })

  it("counts the serialized map overhead in Firefox", async () => {
    const userAgent = vi
      .spyOn(navigator, "userAgent", "get")
      .mockReturnValue("Firefox/153.0")
    const stored = Object.fromEntries(
      Array.from({ length: 12 }, (_, i) => [
        `k${String(i).padStart(2, "0")}`,
        "x".repeat(8_187)
      ])
    )
    vi.mocked(browser.storage.sync.get).mockResolvedValueOnce(stored)
    try {
      await expect(
        assertSyncStorageQuota({ k12: "x".repeat(4_091) })
      ).rejects.toMatchObject({ kind: "total", predictedBytes: 102_453 })
    } finally {
      userAgent.mockRestore()
    }
  })

  it("allows the write when the browser cannot report usage", async () => {
    // The guard sits on every sync write, so a browser without a working
    // getBytesInUse must not turn each settings change into a failure. The
    // browser's own quota rejection stays the backstop.
    const sync = browser.storage.sync as unknown as {
      getBytesInUse?: (keys: string | string[] | null) => Promise<number>
    }
    sync.getBytesInUse = vi.fn(async () => {
      throw new Error("not implemented")
    })

    await expect(
      assertSyncStorageQuota({ "new-setting": "value" })
    ).resolves.toBeUndefined()
    delete sync.getBytesInUse
  })

  it("still enforces the per-item limit without usage reporting", async () => {
    // The item check is pure arithmetic; losing the total check must not lose
    // the one that needs no browser support.
    const sync = browser.storage.sync as unknown as {
      getBytesInUse?: (keys: string | string[] | null) => Promise<number>
    }
    delete sync.getBytesInUse

    await expect(
      assertSyncStorageQuota({ "large-setting": "x".repeat(9_000) })
    ).rejects.toMatchObject({ kind: "item" })
  })
})
