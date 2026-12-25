import { describe, expect, it } from "vitest"
import { mergeTimings } from "../../tools/ci/lib/browser-timings.mjs"

describe("browser timings", () => {
  const previous = {
    tests: {
      "chat|slow": { medianMs: 9000, sampleCount: 4 },
      "chat|skipped": { medianMs: 5000, sampleCount: 4 },
      "tab|skipped": { medianMs: 700, sampleCount: 4 }
    }
  }

  it("keeps the timing of tests a scoped run did not cover", () => {
    const { tests } = mergeTimings(
      previous,
      new Map([
        ["chat|slow", [3000, 1000, 2000]],
        ["chat|new", [4000]]
      ])
    )
    expect(tests).toEqual({
      "chat|slow": { medianMs: 2000, sampleCount: 3 },
      "chat|new": { medianMs: 4000, sampleCount: 1 },
      "chat|skipped": { medianMs: 5000, sampleCount: 4 },
      "tab|skipped": { medianMs: 700, sampleCount: 4 }
    })
  })

  it("guesses unknown tests from every recorded one in the project", () => {
    expect(
      mergeTimings(previous, new Map([["chat|slow", [2000]]])).projectFallbackMs
    ).toEqual({ chat: 5000, tab: 700 })
  })
})
