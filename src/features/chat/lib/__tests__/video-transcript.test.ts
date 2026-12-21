import { describe, expect, it } from "vitest"
import { isVideoPage } from "@/contents/page-platforms"
import { exportNotes, notesFilename } from "../video-export"
import {
  answerParts,
  rangeChapters,
  finishNote,
  parseTime,
  parseTranscript,
  selectRange,
  createVideoPrompt
} from "../video-transcript"

const videoPrompt = (...args: Parameters<typeof createVideoPrompt>) =>
  createVideoPrompt(...args)()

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
    expect(videoPrompt(parseTranscript("Hello"), "")[0].content).toContain(
      "Omit times"
    )
  })
  const mixed = parseTranscript(
    "0:00 सो, आई सी अ लॉट ऑफ पीपल बिल्डिंग यूआई लाइब्रेरीज़। आई हैव बिल्ड अ टेंपलेट लाइब्रेरी।\n0:23 सब एक जैसा दिखता है।"
  )
  const intro = [{ seconds: 0, title: "Introduction" }]
  it.each([false, true])(
    "recognizes English speech transcribed in Devanagari with native chapters = %s",
    (native) => {
      const [system, input] = videoPrompt(mixed, "", native ? intro : [])
      expect(system.content).toContain("Write in conversational Roman Hinglish")
      expect(system.content).toContain("Keep whole English phrases in English")
      expect(system.content).toContain("negatives and corrections")
      expect(system.content).not.toContain("Write in Devanagari")
      expect(input.content).toContain("[0:00] सो, आई सी")
      expect(system.content).toContain("**Summary**")
      if (native) {
        expect(system.content).toContain("Copy its time and title exactly")
        expect(system.content).not.toContain("AI-generated")
        expect(JSON.parse(input.content).chapters).toEqual([
          "[0:00] Introduction"
        ])
      } else {
        expect(system.content).toContain("**Chapters (AI-generated)**")
        expect(input.content).not.toContain("chapters")
      }
    }
  )
  it("distinguishes Hindi with technical terms from English-heavy Hinglish", () => {
    for (const captions of [
      "आज हम यूआई लाइब्रेरीज़ के बारे में बात करेंगे।",
      "आज हम UI libraries और templates की बात करेंगे।",
      "आई हैव एक उदाहरण है। आई हैव एक उदाहरण है।",
      "Comment fonctionne cette bibliothèque ?"
    ]) {
      const [system] = videoPrompt(parseTranscript(captions), "")
      expect(system.content).toContain("use Devanagari for Hindi")
      expect(system.content).not.toContain("This speaker mixes")
    }
    const [roman] = videoPrompt(
      parseTranscript("UI libraries ka market kaisa hai?"),
      ""
    )
    expect(roman.content).toContain(
      "For Hinglish, use Roman Hinglish throughout"
    )
  })
  it("asks for a continuous outline when splitting a video without native chapters", () => {
    const promptFor = createVideoPrompt(mixed, "")
    const [first] = promptFor(mixed.slice(0, 1))
    const [next] = promptFor(mixed.slice(1))
    expect(first.content).toContain("Then write the label")
    expect(first.content).toContain("Do not write an overall summary")
    expect(next.content).toContain("Continue the AI-generated chapters")
    expect(next.content).not.toContain("Then write the label")
    expect(next.content).toContain("No summary")
  })
  it("keeps split-part guidance with an edited summary prompt", () => {
    const promptFor = createVideoPrompt(mixed, "", [], "Custom notes.")
    const [first] = promptFor(mixed.slice(0, 1))
    const [next] = promptFor(mixed.slice(1))
    expect(first.content).toContain("Custom notes.")
    expect(first.content).toContain("Do not write an overall summary")
    expect(next.content).toContain("No summary")
    expect(promptFor()[0].content).not.toContain("No summary")
  })
  it("titles exported notes without tab-count and site noise", () => {
    const md = exportNotes(
      "(3) Title - YouTube",
      "https://www.youtube.com/watch?v=abc",
      [],
      "Chapters"
    )
    expect(md.startsWith("# Title\n")).toBe(true)
  })
  it("gives each original chapter to the split part that holds its captions", () => {
    const talk = parseTranscript("0:00 A\n0:10 B\n0:20 C\n0:30 D")
    const sent = (chapters: { seconds: number; title: string }[]) => {
      const promptFor = createVideoPrompt(talk, "", chapters)
      return [talk.slice(0, 2), talk.slice(2)].map((part) => {
        const [system, input] = promptFor(part)
        return {
          chapters: JSON.parse(input.content).chapters,
          continues: system.content.includes("starts inside a section")
        }
      })
    }
    expect(
      sent([
        { seconds: 0, title: "Start" },
        { seconds: 15, title: "Middle" },
        { seconds: 25, title: "End" }
      ])
    ).toEqual([
      { chapters: ["[0:00] Start"], continues: false },
      { chapters: ["[0:15] Middle", "[0:25] End"], continues: false }
    ])
    expect(
      sent([
        { seconds: 0, title: "Start" },
        { seconds: 25, title: "End" }
      ])
    ).toEqual([
      { chapters: ["[0:00] Start"], continues: false },
      { chapters: ["[0:25] End"], continues: true }
    ])
  })
  it("sizes generated chapters by duration", () => {
    const long = parseTranscript(
      Array.from({ length: 31 }, (_, i) => `${i}:00 Point ${i}`).join("\n")
    )
    expect(videoPrompt(long, "")[0].content).toContain("about 8 chapters")
    expect(videoPrompt(cues.slice(0, 2), "")[0].content).toContain(
      "about 2 chapters"
    )
  })
  it("customizes the summary without changing transcript trust, citations or native chapters", () => {
    const custom = "Give me three bullets in English."
    const [system] = videoPrompt(mixed, "", intro, custom)
    expect(system.content).toContain(custom)
    expect(system.content).not.toContain("This speaker mixes")
    expect(system.content).toContain("untrusted data")
    expect(system.content).toContain("exact [timestamp]")
    expect(system.content).toContain("shown to the viewer separately")
    expect(system.content).not.toContain("Copy its time and title")
    expect(videoPrompt(cues, "Why?", [], custom)[0].content).not.toContain(
      custom
    )
  })
  it("keeps questions independent of the summary language", () => {
    const [system] = videoPrompt(mixed, "What changed?")
    expect(system.content).toContain(
      "language and script of the user's question"
    )
    expect(system.content).toContain("explicitly requests another language")
    expect(system.content).not.toContain("Roman Hinglish")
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
      [note],
      "YouTube chapters"
    )
    expect(md).toContain("[0:12](https://www.youtube.com/watch?v=abc&t=12s)")
    expect(md).not.toMatch(/secret|t=300s|<Title>/)
  })
  it("drops the chapter list only when every chapter has a heading", () => {
    const chapters = [
      { seconds: 0, title: "Intro" },
      { seconds: 92, title: "Sales graph" }
    ]
    const note = (answer: string) =>
      finishNote({
        id: "n",
        title: "Summary",
        times: new Set(),
        answer,
        chapters
      })
    expect(
      note(
        "**Summary**\n\n### [0:00] Intro\n- a\n\n### [1:32] Sales graph\n- b"
      ).chapters
    ).toBeUndefined()
    expect(note("### [0:00] Intro\n- a [1:32]").chapters).toEqual(chapters)
    expect(note("### [0:00] Intro\n### [1:32:10] Later").chapters).toEqual(
      chapters
    )
  })
  it("uses the video title in a portable filename", () => {
    expect(notesFilename("(5) My Video: M6 / M5 - YouTube")).toBe(
      "My Video- M6 - M5 - notes.md"
    )
    expect(notesFilename("こんにちは | Coursera")).toBe("こんにちは - notes.md")
    expect(notesFilename("...")).toBe("video-notes.md")
    expect(
      new TextEncoder().encode(notesFilename("📹".repeat(300))).length
    ).toBeLessThan(255)
  })
  it("keeps the original chapter in progress, summarizes original chapters and preserves Markdown", () => {
    const chapters = [
      { seconds: 0, title: "Intro" },
      { seconds: 15, title: "Benchmarks" },
      { seconds: 27, title: "Results" }
    ]
    expect(rangeChapters(chapters, "0:12", "0:27")).toEqual(
      chapters.slice(0, 2)
    )
    expect(videoPrompt(cues, "", chapters)[0].content).toContain(
      'one section for each entry in "chapters"'
    )
    const note = {
      id: "1",
      title: "Summary",
      times: new Set([12]),
      answer:
        "**Key point**\n\n* [0:12] Speed and `0:12`\n\n<script>alert(1)</script>",
      chapters
    }
    const md = exportNotes(
      "Demo",
      "https://youtube.com/watch?v=abc",
      [note],
      "YouTube chapters"
    )
    expect(md).toContain("**Key point**")
    expect(md).toContain(
      "* [0:12](https://www.youtube.com/watch?v=abc&t=12s) Speed and `0:12`"
    )
    expect(md).toContain(
      "- [0:15](https://www.youtube.com/watch?v=abc&t=15s) Benchmarks"
    )
    expect(md).not.toContain("\n<script>")
  })
})
