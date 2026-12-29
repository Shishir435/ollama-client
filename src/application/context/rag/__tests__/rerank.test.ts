import { beforeEach, describe, expect, it, vi } from "vitest"
import type { EnhancedSearchResult } from "../rag-pipeline"
import { rerank } from "../rerank"

const { rank } = vi.hoisted(() => ({ rank: vi.fn() }))
vi.mock("@/lib/embeddings/native/client", () => ({
  rankWithBundledModel: rank
}))
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn() } }))

const found = (count: number, text = "Passage"): EnhancedSearchResult[] =>
  Array.from({ length: count }, (_, index) => ({
    document: {
      content: `${text} ${index}`,
      embedding: [],
      metadata: { source: "a", title: "a", type: "file", timestamp: 1 }
    },
    score: 1 - index / 100,
    relevance: 0.5
  }))
const order = (results: EnhancedSearchResult[]) =>
  results.map(({ document }) => Number(document.content.split(" ").at(-1)))

beforeEach(() => {
  rank.mockReset()
})

describe("rerank", () => {
  it("puts the passage the model prefers first and keeps every other one", async () => {
    rank.mockImplementation(async (_query, passages: string[]) =>
      passages.map((_, index) => (index < 6 ? -99 : -index))
    )
    const results = await rerank("Who won?", found(30), 5)
    expect(order(results)[0]).toBe(6)
    expect([...order(results)].sort((a, b) => a - b)).toEqual(order(found(30)))
    /** The model reads the best 20; the rest stay behind them, in order. */
    expect(rank.mock.calls[0][1]).toHaveLength(20)
    expect(order(results).slice(20)).toEqual(order(found(30)).slice(20))
    expect(results[0]).toMatchObject({ score: 1, relevance: 0.5 })
    const scores = results.map(({ score }) => score)
    expect(scores).toEqual([...scores].sort((a, b) => b - a))
  })

  it("uses the scores that were ready when time ran out", async () => {
    rank.mockResolvedValue([-3, 4])
    const results = await rerank("Who won?", found(8), 5)
    expect(order(results)).toEqual([1, 0, 2, 3, 4, 5, 6, 7])
  })

  it.each([
    ["everything found is sent anyway", "Who won?", found(5)],
    ["the question is in another script", "कौन जीता?", found(8)],
    ["the question is in Hinglish", "match kisne jeeta?", found(8)],
    ["the passages are in another script", "Who won?", found(8, "मैच किसने जीता")]
  ])("leaves the order alone when %s", async (_name, query, results) => {
    expect(await rerank(query, results, 5)).toBe(results)
    expect(rank).not.toHaveBeenCalled()
  })

  it.each([
    ["fails", () => Promise.reject(new Error("no memory"))],
    ["is too slow for even one passage", () => Promise.resolve([])]
  ])("keeps the search order when the model %s", async (_name, reply) => {
    rank.mockImplementation(reply)
    const results = found(8)
    expect(await rerank("Who won?", results, 5)).toBe(results)
  })

  it("stops with the turn instead of carrying on unranked", async () => {
    const controller = new AbortController()
    rank.mockImplementation(async () => {
      controller.abort()
      throw new Error("Cancelled")
    })
    await expect(
      rerank("Who won?", found(8), 5, controller.signal)
    ).rejects.toMatchObject({ name: "AbortError" })
  })
})
