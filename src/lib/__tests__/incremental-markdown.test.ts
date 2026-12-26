// @vitest-environment jsdom

import { act, renderHook } from "@testing-library/react"
import MarkdownIt from "markdown-it"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { useMarkdownParser } from "@/hooks/use-markdown-parser"
import { createIncrementalMarkdown } from "../incremental-markdown"

const ANSWERS: Record<string, string> = {
  prose:
    'First "quoted" paragraph -- with a dash.\n\nSecond one,\nover two lines. See https://example.com/a.\n\n\n\nThird, H~2~O and x^2^ :smile: ==marked==.\n',
  headings:
    "# One\n\ntext\n\nTitle\n===\n\nmore\n---\nlast\n\n***\n\n## Two ##\nend",
  lists:
    "- a\n- b\n\n  still b\n\n  - nested\n- c\n\n1. one\n\n1. two\n\n       code in two\n\n* other\n\ntext\n\n- [ ] todo\n- [x] done\n\n+ x\n\n-\n\nend",
  code: "Run:\n\n```ts\nconst a = 1\n\n\nconst b = `x`\n```\n\nthen\n\n    indented\n\n    still\n\ntext\n\n~~~\nopen ``` fence\n\n# not a heading",
  tables:
    "| a | b |\n|---|:-:|\n| 1<br>2 | `x|y` |\n| 3 | 4 |\n\ntext\n\n| c |\n| - |\n\n> quote\n> - list\nlazy\n\n> another\n\nend",
  definitions:
    "Intro\n\nMore\n\nTerm\n: one\n\nTerm two\n\n: first\n\n: second\n\nTerm three\n\n: third\n\nafter\n\nlast",
  containers:
    "a\n\n::: info\ninside\n\n- list\n:::\n\nb\n\n::: warning\nopen\n\nstill open",
  references:
    "See [the guide][g] first.\n\nTwo\n\nThree\n\nFour\n\n[g]: https://example.com/guide\n\nAgain [g].",
  footnotes:
    "A claim[^1] and one inline^[like this].\n\nTwo\n\nThree\n\nFour\n\n[^1]: The note.\n\nEnd[^1].",
  "raw html":
    "One\n\nTwo\n\nThree\n\nFour <b>bold\n\nstill bold</b>\n\n<details>\n<summary>S</summary>\n\nhidden **text**\n\n</details>\n\nend",
  "windows line ends": "a\r\n\r\nb\r\n\r\nc\r\n\r\nd\r\n\r\n- e\r\n- f\r\n"
}

describe("a streamed answer", () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it.each(Object.entries(ANSWERS))(
    "draws %s as a whole parse would, at every length",
    (_name, answer) => {
      const { result, rerender } = renderHook(
        ({ markdown }) => useMarkdownParser(markdown, true),
        { initialProps: { markdown: "" } }
      )
      for (let length = 1; length <= answer.length; length += 1) {
        const markdown = answer.slice(0, length)
        rerender({ markdown })
        act(() => {
          vi.advanceTimersByTime(1000)
        })
        const whole = renderHook(() => useMarkdownParser(markdown))
        expect(result.current.join(""), JSON.stringify(markdown)).toBe(
          whole.result.current.join("")
        )
        whole.unmount()
      }
    }
  )

  it("is parsed whole once it stops", () => {
    const { result, rerender } = renderHook(
      ({ streaming }) => useMarkdownParser(ANSWERS.lists, streaming),
      { initialProps: { streaming: true } }
    )
    expect(result.current.length).toBeGreaterThan(1)

    rerender({ streaming: false })
    act(() => {
      vi.advanceTimersByTime(1000)
    })

    expect(result.current).toHaveLength(1)
  })
})

describe("createIncrementalMarkdown", () => {
  const paragraphs = (count: number) =>
    Array.from({ length: count }, (_, index) => `Paragraph ${index}.`).join(
      "\n\n"
    )

  it("parses only what is still open", () => {
    const parser = new MarkdownIt()
    const parse = vi.spyOn(parser, "parse")
    const markdown = createIncrementalMarkdown(parser, (html) => html)

    for (let count = 1; count <= 50; count += 1)
      markdown.render(paragraphs(count))

    const longest = Math.max(...parse.mock.calls.map(([text]) => text.length))
    expect(longest).toBeLessThan(80)
    expect(markdown.openLength()).toBeLessThan(80)
  })

  it("keeps finished pieces as they were", () => {
    const markdown = createIncrementalMarkdown(new MarkdownIt(), (html) => html)
    const before = markdown.render(paragraphs(10))
    const after = markdown.render(paragraphs(11))

    expect(after.slice(0, before.length - 1)).toEqual(before.slice(0, -1))
  })

  it("starts over when the text is not a continuation", () => {
    const markdown = createIncrementalMarkdown(new MarkdownIt(), (html) => html)
    markdown.render(paragraphs(10))

    expect(markdown.render("Another answer.").join("")).toBe(
      "<p>Another answer.</p>\n"
    )
  })
})
