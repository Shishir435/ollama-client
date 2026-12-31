import { describe, expect, it } from "vitest"
import { looksUnrelated } from "../relevance"

const results = (...titles: string[]) =>
  titles.map((title) => ({ title, url: "https://example.com/", snippet: "" }))

describe("looksUnrelated", () => {
  it("sees results that answer one word of the question", () => {
    expect(
      looksUnrelated(
        "who won the 2026 FIFA World Cup",
        results(
          "South Korean won - Wikipedia",
          "Won meaning, updated in 2026",
          "WON Definition & Meaning"
        )
      )
    ).toBe(true)
  })

  it("accepts the lot when one result is about the question", () => {
    expect(
      looksUnrelated(
        "who won the 2026 FIFA World Cup",
        results("South Korean won", "WON Definition", "FIFA World Cup final")
      )
    ).toBe(false)
  })

  it("takes other forms of a word as the same word", () => {
    expect(
      looksUnrelated(
        "installing python package manager",
        results("Install packages", "a", "b")
      )
    ).toBe(false)
  })

  it.each([
    ["a short question", "node lts", results("a", "b", "c")],
    ["few results", "stable node release schedule", results("a", "b")],
    ["another script", "भारत की राजधानी क्या है", results("a", "b", "c")]
  ])("does not judge %s", (_, query, found) => {
    expect(looksUnrelated(query, found)).toBe(false)
  })
})
