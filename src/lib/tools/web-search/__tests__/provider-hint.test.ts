import { beforeEach, describe, expect, it, vi } from "vitest"
import { callsForAnotherProvider, webSearchHttpError } from "../failure"
import { offerAnotherProvider } from "../provider-hint"
import { listWebSearchBackends } from "../registry"
import { lacksSearchKey, readsPublicResultsPage } from "../types"

const mocks = vi.hoisted(() => ({ read: vi.fn(), write: vi.fn() }))
vi.mock("@/lib/storage/setting-access", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readSetting: mocks.read,
  writeSetting: mocks.write
}))

describe("offering another search provider", () => {
  beforeEach(() => vi.clearAllMocks())

  it.each([
    [null, 1],
    [{ provider: "sogou", answered: true }, 1],
    [{ provider: "bing", answered: false }, 0],
    [{ provider: "bing", answered: true }, 0]
  ])("with %o stored, writes %i times", async (stored, writes) => {
    mocks.read.mockResolvedValue(stored)
    await offerAnotherProvider("bing")
    expect(mocks.write).toHaveBeenCalledTimes(writes)
  })

  it("never fails the search", async () => {
    mocks.read.mockRejectedValue(new Error("storage"))
    await expect(offerAnotherProvider("bing")).resolves.toBeUndefined()
  })

  it.each([
    [402, true],
    [429, true],
    [401, false],
    [500, false]
  ])("HTTP %i calls for another provider: %s", (status, expected) => {
    expect(callsForAnotherProvider(webSearchHttpError("Ollama", status))).toBe(
      expected
    )
  })

  it("knows what each provider needs without loading it", () => {
    for (const { id: provider, access } of listWebSearchBackends()) {
      expect(lacksSearchKey({ provider })).toBe(access === "api-key")
      expect(lacksSearchKey({ provider, apiKey: "key" })).toBe(false)
      expect(readsPublicResultsPage(provider)).toBe(access === "keyless")
    }
  })
})
