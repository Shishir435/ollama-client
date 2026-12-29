import { describe, expect, it } from "vitest"
import { textTokens } from "@/lib/prompt-budget"
import { formatTranscriptTimestamp } from "@/lib/transcripts/shared"
import { splitPages } from "../page-sections"
import { planPageSummary } from "../summary-plan"

const transcript = (minutes: number) =>
  Array.from(
    { length: minutes * 15 },
    (_, i) =>
      `${formatTranscriptTimestamp(i * 4000)} cue${i} ${"spoken words here ".repeat(3)}`
  ).join("\n")
const article = (paragraphs: number) =>
  Array.from(
    { length: paragraphs },
    (_, i) => `P${i} ${"A sentence about something. ".repeat(14)}`
  ).join("\n\n")
const page = (content: string, id = "7") => ({ id, title: "Page", content })
const plan = (content: string, more = {}) =>
  planPageSummary({
    documents: [page(content)],
    request: "Summarize",
    style: "outline",
    windowTokens: 16_384,
    systemPrompt: "",
    local: true,
    ...more
  })

describe("page sections", () => {
  it("covers an hour of video from its first caption to its last", () => {
    const sections = splitPages([
      page(`Title: Talk\nLikes: 5\nTranscript:\n${transcript(60)}`)
    ])
    expect(sections.length).toBeGreaterThan(4)
    expect(sections.length).toBeLessThan(9)
    const text = sections
      .flatMap(({ blocks }) => blocks.map((block) => block.text))
      .join(" ")
    for (let i = 0; i < 900; i++) expect(text).toContain(`cue${i} `)
    expect(text).not.toContain("Likes")
    expect(sections[0].blocks[0].label).toBe("0:00")
    expect(sections.every(({ timed }) => timed)).toBe(true)
  })

  it("numbers paragraphs through the whole page and loses none", () => {
    const sections = splitPages([page(article(80))])
    const blocks = sections.flatMap((section) => section.blocks)
    expect(blocks.map(({ label }) => Number(label))).toEqual(
      blocks.map((_, i) => i + 1)
    )
    const text = blocks.map((block) => block.text).join(" ")
    for (let i = 0; i < 80; i++) expect(text).toContain(`P${i} `)
  })

  it("starts a part at a heading that is near its edge", () => {
    const body = article(20)
    const sections = splitPages([
      page(`# One\n${body}\n\n# Two\n${body}\n\n# Three\n${body}`)
    ])
    const starts = sections.map(({ blocks }) => blocks[0].text.split("\n")[0])
    expect(starts).toEqual(expect.arrayContaining(["# One", "# Two"]))
  })

  it("grows parts instead of their number on a very long page", () => {
    expect(splitPages([page(transcript(480))]).length).toBeLessThanOrEqual(13)
  })

  it("keeps a page's text apart from the next page's", () => {
    const sections = splitPages([
      page(article(30), "1"),
      page(article(30), "2")
    ])
    expect(new Set(sections.map((section) => section.page.id))).toEqual(
      new Set(["1", "2"])
    )
  })
})

describe("the references of an article", () => {
  const texts = (content: string) =>
    splitPages([page(content)])
      .flatMap(({ blocks }) => blocks.map(({ text }) => text))
      .join("\n")
  const list = Array.from({ length: 20 }, (_, i) => `${i}. Someone, 1983.↩`)

  it("are left out at its end, in any of our languages", () => {
    for (const heading of ["References", "Примечания", "参考文献", "संदर्भ"]) {
      const text = texts(
        `${article(9)}\n\n## ${heading}\n\n### Books\n\nHodges 1983\n\n${list.join("\n")}\n\n## External links\n\nA site`
      )
      expect(text).toContain("P8")
      expect(text).not.toMatch(/Hodges|Someone|A site/)
    }
  })

  it("stay when text follows them, or when there is little else", () => {
    expect(
      texts(`${article(9)}\n\n## Notes\n\nMine\n\n## Next\n\nMore text`)
    ).toMatch(/Mine[\s\S]*More text/)
    expect(texts(`Intro\n\n## References\n\n${article(3)}`)).toContain("P2")
  })
})

describe("page summary plan", () => {
  it("sends a short page whole and a long one in parts", () => {
    expect(plan(article(10))).toBe("whole")
    expect(plan(transcript(60))).toMatchObject({ style: "outline" })
  })

  it("sends a long page whole to a hosted model with room for it", () => {
    const hosted = { local: false, windowTokens: 65_536 }
    expect(plan(transcript(60), hosted)).toBe("whole")
    expect(
      plan(transcript(60), { ...hosted, windowTokens: 8192 })
    ).toHaveProperty("sections")
  })

  it("makes parts a small window can hold", () => {
    const small = plan(transcript(60), { windowTokens: 4096 })
    const large = plan(transcript(60))
    if (small === "whole" || large === "whole") throw new Error("not split")
    expect(small.sections.length).toBeGreaterThan(large.sections.length)
  })

  it("splits a paragraph or caption a small window cannot hold", () => {
    const chinese = (count: number) =>
      Array.from({ length: count }, (_, i) => `句${i}${"内容".repeat(20)}。`)
    const captions = Array.from(
      { length: 10 },
      (_, i) =>
        `${formatTranscriptTimestamp(i * 60_000)} ${chinese(20).join("")}`
    )
    for (const content of [
      chinese(200).join(""),
      "内容".repeat(4000),
      captions.join("\n")
    ]) {
      const small = plan(content, { windowTokens: 2048 })
      if (small === "whole") throw new Error("not split")
      const blocks = small.sections.flatMap((section) => section.blocks)
      for (const section of small.sections)
        expect(
          section.blocks.reduce(
            (sum, { label, text }) => sum + textTokens(`[${label}] ${text}`),
            0
          )
        ).toBeLessThanOrEqual(600)
      const text = blocks.map((block) => block.text).join("")
      expect(text.match(/内容/g)).toHaveLength(
        content.match(/内容/g)?.length ?? 0
      )
      if (!small.sections[0].timed)
        expect(new Set(blocks.map(({ label }) => label)).size).toBe(
          blocks.length
        )
    }
  })
})
