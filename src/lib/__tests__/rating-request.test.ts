import { beforeEach, describe, expect, it, vi } from "vitest"
import { createTemporaryChatId } from "@/lib/temporary-chat"
import {
  ANSWERS_BEFORE_RATING_REQUEST,
  countAnswerForRating,
  reviewUrl
} from "../rating-request"

const env = vi.hoisted(() => ({
  request: { answers: 0, closed: false },
  write: vi.fn(),
  firefox: false,
  edge: false,
  runtime: { id: "bfaoaaogfcgomkjfbmfepbiijmciinjl" }
}))
vi.mock("@/lib/storage/setting-access", () => ({
  readSetting: async () => env.request,
  settingWriteLockName: (key: string) => key,
  writeSettingHoldingLock: async (
    _setting: unknown,
    value: typeof env.request
  ) => {
    env.write(value)
    env.request = value
  }
}))
vi.mock("@/lib/storage/storage-write-lock", async (importOriginal) => {
  let last: Promise<unknown> = Promise.resolve()
  return {
    ...(await importOriginal<
      typeof import("@/lib/storage/storage-write-lock")
    >()),
    withStorageWriteLock: (_name: string, work: () => Promise<unknown>) => {
      last = last.then(work)
      return last
    }
  }
})
vi.mock("@/lib/browser-api", () => ({
  browser: {},
  isFirefox: () => env.firefox,
  isEdge: () => env.edge,
  runtime: env.runtime
}))

describe("rating request", () => {
  beforeEach(() => {
    env.write.mockClear()
    env.request = { answers: 0, closed: false }
    env.firefox = false
    env.edge = false
  })

  it("counts answers up to the request and then stops writing", async () => {
    for (let i = 0; i < ANSWERS_BEFORE_RATING_REQUEST + 5; i++)
      await countAnswerForRating("chat")
    expect(env.request.answers).toBe(ANSWERS_BEFORE_RATING_REQUEST)
    expect(env.write).toHaveBeenCalledTimes(ANSWERS_BEFORE_RATING_REQUEST)
  })

  it("counts both answers when two pages finish at once", async () => {
    await Promise.all([
      countAnswerForRating("panel"),
      countAnswerForRating("tab")
    ])
    expect(env.request.answers).toBe(2)
  })

  it("does not count a temporary chat, or after the request was closed", async () => {
    await countAnswerForRating(null)
    await countAnswerForRating(createTemporaryChatId())
    env.request = { answers: 2, closed: true }
    await countAnswerForRating("chat")
    expect(env.write).not.toHaveBeenCalled()
  })

  it("opens the store this copy came from", () => {
    expect(reviewUrl()).toContain("chromewebstore.google.com")
    env.edge = true
    expect(reviewUrl()).toContain("chromewebstore.google.com")
    env.runtime.id = "edge-store-id"
    expect(reviewUrl()).toBe(
      "https://microsoftedge.microsoft.com/addons/detail/edge-store-id"
    )
    env.firefox = true
    expect(reviewUrl()).toContain("addons.mozilla.org")
  })
})
