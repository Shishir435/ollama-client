import { describe, expect, it } from "vitest"
import { matchStrength } from "../match-strength"

describe("matchStrength", () => {
  it.each([
    [0.7, "source", "strong"],
    [0.69, "source", "good"],
    [0.5, "source", "good"],
    [0.49, "source", "weak"],
    [0.75, "similarity", "strong"],
    [0.7, "similarity", "good"],
    [0.54, "similarity", "weak"]
  ] as const)("buckets %s as %s -> %s", (score, kind, expected) => {
    expect(matchStrength(score, kind)).toBe(expected)
  })
})
