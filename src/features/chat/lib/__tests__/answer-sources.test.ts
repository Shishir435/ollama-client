import { describe, expect, it } from "vitest"
import type { ChatMessage, RagSource } from "@/types"
import { answerSources, sourceMark, sourceName } from "../answer-sources"

type Metrics = NonNullable<ChatMessage["metrics"]>

const passage = (
  citationId: number,
  fileId: string,
  more: Partial<RagSource> = {}
): RagSource => ({
  id: `${fileId}-${citationId}`,
  fileId,
  type: "file",
  title: `${fileId}.pdf`,
  content: `text ${citationId}`,
  score: 0.8,
  citationId,
  ...more
})
const search = (...sources: object[]) =>
  [
    { toolId: "web_search", category: "web", sources }
  ] as unknown as NonNullable<Metrics["toolRuns"]>
const outline = ({ sources }: ReturnType<typeof answerSources>) =>
  sources.map(({ title, cited, passages }) => [title, cited, passages.length])

describe("answerSources", () => {
  it("lists a file once and puts sources in the order the answer names them", () => {
    const metrics = {
      ragSources: [
        passage(1, "a"),
        passage(2, "b"),
        passage(3, "a"),
        passage(4, "c")
      ]
    }
    const found = answerSources(metrics, "First [doc-2][doc-1], then [doc-3].")
    expect(outline(found)).toEqual([
      ["b.pdf", true, 1],
      ["a.pdf", true, 2],
      ["c.pdf", undefined, 1]
    ])
    expect(found.sources[1].passages.map(({ cited }) => cited)).toEqual([
      true,
      true
    ])
  })

  it.each([
    ["a list", "Both [doc-1, doc-2]", [true, true]],
    ["the older form with a page", "See [doc:1 p:2]", [true, undefined]],
    ["code", "Run `[doc-1]`\n```\n[doc-2]\n```", [undefined, undefined]],
    ["a citation that was made up", "Look [doc-9]", [undefined, undefined]]
  ])("reads %s", (_name, answer, cited) => {
    const metrics = { ragSources: [passage(1, "a"), passage(2, "b")] }
    expect(
      answerSources(metrics, answer).sources.map((source) => source.cited)
    ).toEqual(cited)
  })

  it("shows the full passage instead of its short copy", () => {
    const content = "long ".repeat(100)
    const found = answerSources(
      {
        ragSources: [passage(1, "a", { content })],
        usedContextChunks: [
          {
            id: "a-1",
            citationId: 1,
            title: "a.pdf",
            excerpt: content.slice(0, 220),
            score: 0.8
          },
          {
            id: "tab-fallback",
            title: "Selected tab context",
            titleKey: "chat.sources.tab_context",
            excerpt: "page",
            score: 0.5,
            source: "tab"
          }
        ]
      },
      ""
    )
    expect(outline(found)).toEqual([
      ["a.pdf", undefined, 1],
      ["Selected tab context", undefined, 1]
    ])
    expect(found.sources[0].passages[0].content).toBe(content)
    expect(found.sources[1]).toMatchObject({
      kind: "tab",
      titleKey: "chat.sources.tab_context"
    })
  })

  it("keeps only cited passages in full when passages are turned off", () => {
    const metrics = {
      ragSources: [passage(1, "a"), passage(2, "b")],
      usedContextChunks: [1, 2].map((citationId) => ({
        id: citationId,
        citationId,
        title: citationId === 1 ? "a.pdf" : "b.pdf",
        excerpt: "short",
        score: 0.8
      }))
    }
    const { sources } = answerSources(metrics, "[doc-2]", false)
    expect(sources.map(({ passages }) => passages[0].content)).toEqual([
      "text 2",
      "short"
    ])
    /** Rating needs the passages that are turned off. */
    expect(sources[0].passages[0].chunkId).toBeUndefined()
  })

  it("rates only text that came from the index", () => {
    const { sources } = answerSources(
      {
        ragSources: [
          passage(1, "a"),
          passage(2, "b", { id: "b" }),
          passage(3, "7", { type: "webpage" })
        ]
      },
      ""
    )
    expect(sources.map(({ passages }) => passages[0].chunkId)).toEqual([
      "a-1",
      undefined,
      undefined
    ])
  })

  it("gathers remembered messages, old records included", () => {
    const { sources } = answerSources(
      {
        ragSources: [
          {
            id: 1,
            type: "chat",
            role: "user",
            title: "x",
            content: "q",
            score: 1
          },
          { id: 2, title: "Assistant response", content: "a", score: 1 }
        ]
      },
      ""
    )
    expect(sources).toHaveLength(1)
    expect(sources[0]).toMatchObject({
      kind: "memory",
      titleKey: "chat.sources.memory",
      passages: [{ role: "user" }, { role: "assistant" }]
    })
  })

  it("keeps a file named like a built-in under its own name", () => {
    const { sources } = answerSources(
      { ragSources: [passage(1, "a", { title: "constructor" })] },
      "[doc-1]"
    )
    expect(sources).toMatchObject([{ kind: "file", title: "constructor" }])
    expect(sources[0].passages[0].role).toBeUndefined()
  })

  it("marks web pages cited by their links and sets aside unused results", () => {
    const url = "https://en.wikipedia.org/wiki/Heron_(bird)"
    const found = answerSources(
      {
        toolRuns: search(
          { title: "Longer", url: `${url}/nests`, excerpt: "n", used: true },
          { title: "Heron", url, excerpt: "h", used: true },
          { title: "Heron", url: `${url}#nest`, excerpt: "more", used: true },
          { title: "Left out", url: "https://left.test", used: false },
          { title: "Heron again", url, used: false }
        )
      },
      `They nest in trees ([wiki](${url})).`
    )
    expect(outline(found)).toEqual([
      ["Heron", true, 2],
      ["Longer", undefined, 1]
    ])
    expect(found.unused.map(({ title }) => title)).toEqual(["Left out"])
  })

  it("counts the provider's own citations as cited, once each", () => {
    const found = answerSources(
      {
        toolRuns: search({
          title: "News",
          url: "https://news.test",
          used: true
        }),
        webCitations: [
          { url: "https://node.test/en", title: "Node" },
          { url: "https://news.test/", title: "Same page" },
          { url: "https://untitled.test/page" }
        ]
      },
      ""
    )
    expect(outline(found)).toEqual([
      ["News", true, 0],
      ["Node", true, 0],
      ["https://untitled.test/page", true, 0]
    ])
  })
})

describe("sourceName", () => {
  it.each([
    ["https://en.wikipedia.org/wiki", "Wikipedia"],
    ["https://www.bbc.co.uk/news", "BBC"],
    ["http://localhost:3000", "Localhost"],
    [undefined, "report.pdf"]
  ])("calls %s %s", (url, name) => {
    expect(sourceName("report.pdf", url)).toBe(name)
  })
})

describe("sourceMark", () => {
  it.each([
    ["https://en.wikipedia.org/wiki", "W"],
    ["https://www.bbc.co.uk/news", "B"],
    ["https://x.com/a", "X"],
    ["http://192.168.1.4:3000", "1"],
    [undefined, "É"]
  ])("reads %s as %s", (url, letter) => {
    expect(sourceMark({ title: "« école »", url }).letter).toBe(letter)
  })

  it("gives a site one colour on all its hosts", () => {
    const hue = (url: string) => sourceMark({ title: "", url }).hue
    expect(hue("https://en.wikipedia.org/a")).toBe(
      hue("https://de.wikipedia.org/b")
    )
  })
})
