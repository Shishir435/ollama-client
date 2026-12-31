import { describe, expect, it } from "vitest"
import { MergedText } from "../text-merge"

const merge = (...readings: string[][]) => {
  const merged = new MergedText()
  for (const lines of readings) merged.add(lines.join("\n"))
  return merged.toString().split("\n")
}

describe("MergedText", () => {
  it("keeps rows the page dropped, in the page's order", () => {
    expect(
      merge(
        ["Feed", "post 1", "post 2", "post 3", "Footer"],
        ["Feed", "post 3", "post 4", "post 5", "Footer"],
        ["Feed", "post 5", "post 6", "Footer"]
      )
    ).toEqual([
      "Feed",
      ...[1, 2, 3, 4, 5, 6].map((post) => `post ${post}`),
      "Footer"
    ])
  })

  it("leaves a repeated line with every row that has it", () => {
    const row = (post: number) => [`post ${post}`, "Reply", "Like"]
    expect(
      merge([...row(1), ...row(2)], [...row(2), ...row(3)], [...row(3)])
    ).toEqual([...row(1), ...row(2), ...row(3)])
  })

  it("adds rows below the old ones when nothing is shared", () => {
    expect(
      merge(["Feed", "a", "Like", "b", "Like"], ["Feed", "c", "Like"])
    ).toEqual(["Feed", "a", "Like", "b", "Like", "c", "Like"])
  })

  it("puts text that appears in the middle where it appeared", () => {
    expect(merge(["a", "c"], ["a", "b", "c"], ["a", "b", "c", "d"])).toEqual([
      "a",
      "b",
      "c",
      "d"
    ])
  })

  it("says whether a reading had anything new", () => {
    const merged = new MergedText()
    expect(merged.add("a\nb")).toBe(true)
    expect(merged.add("a\nb")).toBe(false)
    expect(merged.add("b")).toBe(false)
    expect(merged.add("b\nc")).toBe(true)
  })

  it("survives long lists that change completely at each step", () => {
    const all = Array.from({ length: 3000 }, (_, index) => `row ${index}`)
    const readings = Array.from({ length: 300 }, (_, step) => [
      "Top",
      ...all.slice(step * 10, step * 10 + 15),
      "End"
    ])
    expect(merge(...readings)).toEqual(["Top", ...all, "End"])
  })
})
