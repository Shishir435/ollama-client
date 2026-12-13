import { describe, expect, it } from "vitest"
import { isVideoPage } from "@/contents/page-platforms"
import {
  answerParts,
  exportNotes,
  finishNote,
  parseTime,
  parseTranscript,
  selectRange,
  videoPrompt
} from "../video-transcript"

describe("video transcript", () => {
  const cues = parseTranscript("0:00 First\n0:12 Second\n1:02:31 Last\nUntimed")
  it("only offers supported players on matching domains", () => {
    for (const url of [
      "https://youtube.com/watch?v=test",
      "https://m.youtube.com/shorts/test",
      "https://school.udemy.com/course/test/learn/lecture/id",
      "https://coursera.org/learn/course/lecture/id"
    ])
      expect(isVideoPage(url)).toBe(true)
    for (const url of [
      "https://notcoursera.org/learn/course/lecture/id",
      "https://example.com/udemy.com/course/test/learn/lecture/id",
      "https://youtube.com/feed",
      "file://youtube.com/watch?v=secret"
    ])
      expect(isVideoPage(url)).toBe(false)
  })
  it("uses half-open ranges and keeps untimed text only for the whole video", () => {
    expect(selectRange(cues, "0:12", "1:02:31")).toEqual([
      { lineNumber: 1, seconds: 12, text: "Second" }
    ])
    expect(selectRange(cues, "1:02:31", "")).toEqual([
      { lineNumber: 2, seconds: 3751, text: "Last" }
    ])
    expect(selectRange(cues, "", "")).toHaveLength(4)
    expect(selectRange(cues, "0:02", "0:01")).toBeNull()
    expect(selectRange(cues, "bad", "")).toBeNull()
    expect(parseTime("1:60:23")).toBeNull()
    expect(parseTime("9:60")).toBeNull()
    expect(
      videoPrompt(parseTranscript("Hello"), "", "de")[0].content
    ).toContain("Omit times")
  })
  it("links only supplied timestamps and drops private page parameters on export", () => {
    const note = {
      id: "test",
      title: "Notes",
      times: new Set([12, 3751]),
      answer: "[0:12] Intro, 1:02:31 close. Guessed 5:00."
    }
    expect(
      answerParts(note).flatMap((p) => (p.seconds === null ? [] : [p.seconds]))
    ).toEqual([12, 3751])
    expect(
      finishNote({ ...note, times: new Set([0, 12, 24, 3751]) }).times
    ).toEqual(new Set([0, 12, 3751]))
    const md = exportNotes(
      "<Title>",
      "https://www.youtube.com/watch?v=abc&token=secret",
      [note]
    )
    expect(md).toContain("[0:12](https://www.youtube.com/watch?v=abc&t=12s)")
    expect(md).not.toMatch(/secret|t=300s|<Title>/)
  })
})
