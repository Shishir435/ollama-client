import { describe, expect, it } from "vitest"
import { BUNDLED_MODEL } from "../native/constants"
import {
  fuseRankings,
  fusionWeights,
  isMultilingualModel,
  understandsQuery
} from "../rank-fusion"

describe("fuseRankings", () => {
  it("prefers an entry both lists agree on and scores the best one 1", () => {
    const fused = fuseRankings([
      { ranked: ["a", "both"], weight: 0.5 },
      { ranked: ["b", "both"], weight: 0.5 }
    ])
    expect([...fused.keys()][0]).toBe("both")
    expect(fused.get("both")).toBe(1)
  })

  it("lets the heavier list win where they disagree", () => {
    const fused = fuseRankings([
      { ranked: ["word"], weight: 0.6 },
      { ranked: ["meaning"], weight: 0.4 }
    ])
    expect([...fused.keys()]).toEqual(["word", "meaning"])
  })

  it("handles empty lists", () => {
    expect(fuseRankings([{ ranked: [], weight: 1 }]).size).toBe(0)
  })
})

describe("fusionWeights", () => {
  it.each(["पैंथर्स ने कितने अंक दिए?", "黑豹队丢了多少分？", "Сколько очков?"])(
    "relies on wording when the English-only model reads %s",
    (query) => {
      expect(fusionWeights(query, BUNDLED_MODEL).keywordWeight).toBe(0.95)
      expect(fusionWeights(query, "bge-m3").keywordWeight).toBe(0.6)
    }
  )

  it("leans on wording for other Latin-script languages", () => {
    const query = "Wie viele Punkte gab die Verteidigung ab?"
    expect(fusionWeights(query, BUNDLED_MODEL).keywordWeight).toBe(0.8)
    expect(fusionWeights(query, "some-model").keywordWeight).toBe(0.6)
  })

  it("leans on meaning there with a model that reads many languages", () => {
    const query = "Wie viele Punkte gab die Verteidigung ab?"
    expect(fusionWeights(query, "bge-m3").keywordWeight).toBe(0.2)
    expect(
      fusionWeights("How many points did it give up?", "bge-m3").keywordWeight
    ).toBe(0.6)
  })

  it("keeps the usual balance for an English question naming a foreign word", () => {
    expect(
      fusionWeights("What does 東京 mean?", BUNDLED_MODEL).keywordWeight
    ).toBe(0.6)
  })
})

describe("which models read many languages", () => {
  it.each([
    "all-minilm:latest",
    "mxbai-embed-large:latest",
    "nomic-embed-text:latest",
    "text-embedding-nomic-embed-text-v1.5",
    "snowflake-arctic-embed:latest",
    "bge-large:latest",
    "text-embedding-e5-base-v2",
    "granite-embedding:30m"
  ])("does not trust %s with Hindi", (model) => {
    expect(understandsQuery("Сколько очков?", model)).toBe(false)
    expect(isMultilingualModel(model)).toBe(false)
  })

  it.each([
    "embeddinggemma:300m",
    "text-embedding-embeddinggemma-300m-qat",
    "qwen3-embedding:0.6b",
    "bge-m3:latest",
    "nomic-embed-text-v2-moe:latest",
    "snowflake-arctic-embed2:latest",
    "text-embedding-snowflake-arctic-embed-l-v2.0",
    "text-embedding-multilingual-e5-base",
    "paraphrase-multilingual:latest",
    "granite-embedding:278m"
  ])("trusts %s with it", (model) => {
    expect(understandsQuery("Сколько очков?", model)).toBe(true)
    expect(isMultilingualModel(model)).toBe(true)
  })

  it("gives a model it does not know the benefit of the doubt", () => {
    expect(understandsQuery("Сколько очков?", "my-embedder")).toBe(true)
    expect(isMultilingualModel("my-embedder")).toBe(false)
  })
})

describe("understandsQuery", () => {
  it.each([
    ["How many points did the defense give up?", true],
    ["Wie viele Punkte gab die Verteidigung ab?", false],
    ["Сколько очков?", false]
  ])("knows whether the English-only model reads %s", (query, expected) => {
    expect(understandsQuery(query, BUNDLED_MODEL)).toBe(expected)
    expect(understandsQuery(query, "bge-m3")).toBe(true)
  })
})
