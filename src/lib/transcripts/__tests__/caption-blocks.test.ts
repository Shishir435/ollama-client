import { describe, expect, it } from "vitest"
import {
  parseCaptionLine,
  splitCaptions,
  withJoinedCaptions
} from "../caption-blocks"

const captions = (count: number, step = 5) =>
  Array.from({ length: count }, (_, i) => {
    const seconds = i * step
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")} word${i}`
  }).join("\n")

describe("caption blocks", () => {
  it("joins captions into half-minute lines and keeps every word", () => {
    const joined = withJoinedCaptions(captions(24))
    expect(joined.split("\n").map((line) => line.split(" ")[0])).toEqual([
      "0:00",
      "0:30",
      "1:00",
      "1:30"
    ])
    for (let i = 0; i < 24; i++) expect(joined).toContain(`word${i}`)
  })

  it("gives the same text when it is joined twice", () => {
    const once = withJoinedCaptions(captions(200))
    expect(withJoinedCaptions(once)).toBe(once)
  })

  it("leaves a page alone when its times are not captions", () => {
    const schedule = "10:00 Doors\n09:00 Breakfast\n12:00 Lunch\nThen we talk."
    expect(withJoinedCaptions(schedule)).toBe(schedule)
    const backwards = Array.from(
      { length: 12 },
      (_, i) => `${12 - i}:00 item`
    ).join("\n")
    expect(withJoinedCaptions(backwards)).toBe(backwards)
  })

  it("keeps the text around a transcript, in order", () => {
    const runs = splitCaptions(`Title: Talk\n${captions(10)}\nAn article.`)
    expect(runs.map((run) => run.text ?? run.captions?.length)).toEqual([
      "Title: Talk",
      10,
      "An article."
    ])
  })

  it("reads past an hour, brackets and refuses impossible times", () => {
    expect(parseCaptionLine("1:02:03 hi")?.seconds).toBe(3723)
    expect(parseCaptionLine("[12:30] hi")).toEqual({ seconds: 750, text: "hi" })
    expect(parseCaptionLine("12:75 hi")).toBeUndefined()
    expect(parseCaptionLine("12:30")).toBeUndefined()
  })
})
