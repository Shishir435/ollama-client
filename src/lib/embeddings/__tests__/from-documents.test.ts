import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { EmbeddingService } from "@/application/embeddings/embedding-service"
import { getPlasmoStoredValue } from "@/lib/plasmo-global-storage"
import { BUNDLED_MODEL } from "../native/constants"
import { initialNativeIndexState } from "../native/state"
import { VectorStorageFullError } from "../vector-storage-full"
import { emptyVectorStorageStats } from "../vector-storage-stats"
import { fromDocuments, vectorDb } from "../vector-store"

vi.mock("@/lib/embeddings/vector-storage-full-notice", () => ({
  noteVectorStorageFull: vi.fn().mockResolvedValue(undefined),
  noteVectorStorageHasRoom: vi.fn().mockResolvedValue(undefined)
}))
vi.mock("@/lib/plasmo-global-storage", () => ({
  getPlasmoStoredValue: vi.fn()
}))

interface Request {
  text: string
  signal?: AbortSignal
  finish: () => void
  fail: (error: string) => void
}
let requests: Request[] = []
const generate = vi.spyOn(EmbeddingService, "generate")

const useModel = (mode: "bundled" | "external") =>
  vectorDb.embeddingState.put({ ...initialNativeIndexState, mode })
const docs = (count: number, name = "Doc") =>
  Array.from({ length: count }, (_, i) => ({
    pageContent: `${name} ${i}`,
    metadata: { source: "" }
  }))
const stored = async () =>
  (await vectorDb.vectors.orderBy("id").toArray()).map((row) => row.content)
const sent = (count: number) =>
  vi.waitFor(() => expect(requests).toHaveLength(count))
const settle = () => new Promise((resolve) => setTimeout(resolve, 30))

beforeEach(async () => {
  requests = []
  await vectorDb.vectors.clear()
  await vectorDb.vectorStats.put(emptyVectorStorageStats())
  vi.mocked(getPlasmoStoredValue).mockResolvedValue({})
  /** Two workers, so four passages at a time. */
  vi.stubGlobal("navigator", { hardwareConcurrency: 4 })
  generate.mockReset()
  generate.mockImplementation(
    (text, model, _config, options) =>
      new Promise((resolve, reject) => {
        options?.signal?.addEventListener("abort", () =>
          reject(options.signal?.reason)
        )
        requests.push({
          text,
          signal: options?.signal,
          finish: () =>
            resolve({
              embedding: [1, 0],
              model: model ?? "server-model",
              providerId: "test"
            }),
          fail: (error) => resolve({ error })
        })
      })
  )
})
afterEach(async () => {
  for (const request of requests) request.finish()
  await vectorDb.embeddingState.clear()
  vi.unstubAllGlobals()
})

describe("fromDocuments with the bundled model", () => {
  beforeEach(() => useModel("bundled"))

  it("embeds a few at once and stores them in document order", async () => {
    const progress: number[] = []
    const result = fromDocuments(docs(6), "file", {
      strict: true,
      onStored: (done) => progress.push(done)
    })
    await sent(4)
    for (const index of [3, 2, 1]) requests[index].finish()
    await settle()
    expect(await stored()).toEqual([])
    requests[0].finish()
    await sent(6)
    requests[5].finish()
    requests[4].finish()
    const ids = await result
    expect(await stored()).toEqual(docs(6).map((doc) => doc.pageContent))
    expect(ids).toEqual([...ids].sort((a, b) => a - b))
    expect(progress).toEqual([1, 2, 3, 4, 5, 6])
    expect(generate).toHaveBeenCalledWith("Doc 0", BUNDLED_MODEL, undefined, {
      signal: expect.any(AbortSignal),
      background: true
    })
  })

  it("shares its limit between files indexed together", async () => {
    const files = ["A", "B", "C"].map((name) => fromDocuments(docs(4, name)))
    await sent(4)
    await settle()
    expect(requests).toHaveLength(4)
    for (let i = 0; i < 12; i++) {
      await sent(Math.min(12, i + 4))
      requests[i].finish()
    }
    await Promise.all(files)
    expect(await stored()).toHaveLength(12)
  })

  it("cancels the rest and stores nothing more once strict work fails", async () => {
    const result = fromDocuments(docs(8), "file", { strict: true })
    const rejected = expect(result).rejects.toThrow("model failed")
    await sent(4)
    requests[2].finish()
    requests[1].fail("model failed")
    requests[0].finish()
    await rejected
    expect(requests[3].signal?.aborted).toBe(true)
    for (const request of requests) request.finish()
    await settle()
    expect(await stored()).toEqual(["Doc 0"])
  })

  it("skips a failed passage when not strict", async () => {
    const result = fromDocuments(docs(3))
    await sent(3)
    requests[1].fail("model failed")
    requests[0].finish()
    requests[2].finish()
    expect(await result).toHaveLength(2)
    expect(await stored()).toEqual(["Doc 0", "Doc 2"])
  })

  it("stops everything in flight on abort", async () => {
    const controller = new AbortController()
    const result = fromDocuments(docs(8), "file", { signal: controller.signal })
    const rejected = expect(result).rejects.toMatchObject({
      name: "AbortError"
    })
    await sent(4)
    controller.abort()
    await rejected
    await settle()
    expect(requests).toHaveLength(4)
    expect(requests.every((request) => request.signal?.aborted)).toBe(true)
    expect(await stored()).toEqual([])
  })

  it("stops the rest when the store is full", async () => {
    vi.mocked(getPlasmoStoredValue).mockResolvedValue({ maxStorageSize: 0.001 })
    const result = fromDocuments(docs(40))
    const rejected = expect(result).rejects.toBeInstanceOf(
      VectorStorageFullError
    )
    for (let i = 0; i < 40; i++) {
      await settle()
      if (!requests[i] || requests[i].signal?.aborted) break
      requests[i].finish()
    }
    await rejected
    const kept = await stored()
    expect(kept.length).toBeGreaterThan(0)
    expect(kept).toEqual(docs(kept.length).map((doc) => doc.pageContent))
    expect(requests.length).toBeLessThanOrEqual(kept.length + 4)
    expect(requests.at(-1)?.signal?.aborted).toBe(true)
  })
})

describe("fromDocuments with the user's own server", () => {
  it("sends one request at a time, each after the last was stored", async () => {
    await useModel("external")
    const result = fromDocuments(docs(3), "file", { strict: true })
    for (let i = 0; i < 3; i++) {
      await sent(i + 1)
      await settle()
      expect(requests).toHaveLength(i + 1)
      expect(await stored()).toHaveLength(i)
      requests[i].finish()
    }
    expect(await result).toHaveLength(3)
    expect(generate).toHaveBeenLastCalledWith("Doc 2", undefined, undefined, {})
  })
})
