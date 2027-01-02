import { describe, expect, it, vi } from "vitest"
import { DEFAULT_MODEL_CONFIG } from "@/lib/constants"
import { createAppError } from "@/lib/error-utils"
import type { PageSection } from "@/lib/page-summary/page-sections"
import { planPageSummary } from "@/lib/page-summary/summary-plan"
import type { SummaryStyle } from "@/lib/page-summary/summary-request"
import type { ChatRequest, LLMProvider } from "@/lib/providers/types"
import type { ChatStreamMessage, RagSource } from "@/types"
import { sectionWriter, streamPageSummary } from "../stream-page-summary"

const video = (from: number): PageSection => ({
  page: { id: "7", title: "Talk" },
  timed: true,
  blocks: [0, 30, 60].map((offset) => ({
    label: `${from + Math.floor(offset / 60)}:${String(offset % 60).padStart(2, "0")}`,
    text: `speech ${from} ${offset}`,
    seconds: from * 60 + offset
  }))
})
const article: PageSection = {
  page: { id: "8", title: "Article" },
  timed: false,
  blocks: [
    { label: "1", text: "First paragraph" },
    { label: "2", text: "Second paragraph" }
  ]
}

type Reply = string | Error | ChatStreamMessage
const run = async (
  sections: PageSection[],
  replies: Reply[],
  {
    style = "outline",
    request = "Summarize",
    signal = new AbortController().signal,
    window = 8192,
    systemPrompt = "Be kind."
  }: {
    style?: SummaryStyle
    request?: string
    signal?: AbortSignal
    window?: number
    systemPrompt?: string
  } = {}
) => {
  const requests: ChatRequest[] = []
  const chunks: ChatStreamMessage[] = []
  const sources: RagSource[][] = []
  let text = ""
  const provider = {
    id: "ollama",
    streamChat: vi.fn(async (sent, onChunk) => {
      requests.push(sent)
      const reply = replies[requests.length - 1] ?? ""
      if (reply instanceof Error) throw reply
      if (typeof reply !== "string") return onChunk(reply)
      for (const delta of reply.match(/[\s\S]{1,7}/g) ?? []) onChunk({ delta })
      onChunk({ done: true, metrics: { eval_count: 10 } })
    })
  } as unknown as LLMProvider
  const done = streamPageSummary({
    provider,
    request: {
      model: "m",
      messages: [],
      temperature: 0.9,
      num_ctx: window,
      tools: []
    } as ChatRequest,
    systemPrompt,
    contextWindowTokens: window,
    plan: { style, request, sections },
    onChunk: (chunk) => {
      chunks.push(chunk)
      if (chunk.prepend) text = chunk.prepend + text
      if (chunk.delta) text += chunk.delta
    },
    onSources: (list) => sources.push(list),
    signal
  })
  const error = await done.then(
    () => undefined,
    (failure: unknown) => failure
  )
  return { requests, chunks, sources, text, error }
}

describe("a page summed up part by part", () => {
  it("shows every part and puts the overview above them", async () => {
    const { text, chunks, requests } = await run(
      [video(0), video(10)],
      [
        "### Start\n- [0:30] One.\n",
        "### End\n* [10:00] Two.",
        "**Video Summary**\nIt is about both."
      ]
    )
    expect(text).toBe(
      "It is about both.\n\n### Start\n\n- [0:30] One.\n\n### End\n\n- [10:00] Two.\n\n"
    )
    expect(
      chunks.flatMap(({ summaryProgress }) => summaryProgress?.done ?? [])
    ).toEqual([0, 1, 2])
    expect(
      chunks.flatMap(({ summaryProgress }) => summaryProgress?.range ?? [])
    ).toEqual(["0:00–1:00", "10:00–11:00"])
    expect(chunks.at(-1)).toMatchObject({
      done: true,
      metrics: { eval_count: 30 }
    })
    expect(requests[0]).toMatchObject({
      think: false,
      num_ctx: 8192,
      tools: undefined
    })
    expect(requests[0].messages[0].content).toBe("Be kind.")
    expect(requests[1].messages[1].content).toContain("Start")
    expect(requests[1].messages[1].content).toContain("Write in English.")
  })

  it("cites the paragraph a point of an article comes from", async () => {
    const { text, sources } = await run(
      [article, article],
      ["### A\n- [2] Two.\n- [1] One.", "### B\n- [2] Again.\n- [9] Made up."]
    )
    expect(text).toContain("- Two. [doc-1]\n- One. [doc-2]")
    expect(text).toContain("- Again. [doc-1]\n- Made up.\n")
    expect(sources.at(-1)).toMatchObject([
      {
        citationId: 1,
        content: "Second paragraph",
        fileId: "8",
        type: "webpage"
      },
      { citationId: 2, content: "First paragraph" }
    ])
  })

  const cutOff = (delta: string): ChatStreamMessage => ({
    delta,
    done: true,
    metrics: { truncated: true }
  })

  it("does not call the answer cut off when only a part's notes were", async () => {
    const { chunks } = await run(
      [video(0), video(2)],
      ["- one [0:00]", cutOff("- two [2:00]"), "Overview."]
    )
    expect(chunks.at(-1)?.done).toBe(true)
    expect(chunks.some((chunk) => chunk.metrics?.truncated)).toBe(false)
  })

  it("says so when the text the user asked for was cut off", async () => {
    const { chunks } = await run(
      [video(0), video(2)],
      ["- one [0:00]", "- two [2:00]", cutOff("A table that")],
      { style: "directed", request: "Summarize as a table" }
    )
    expect(chunks.at(-1)?.metrics?.truncated).toBe(true)
  })

  it("answers in the form that was asked for, from notes of every part", async () => {
    const { text, requests } = await run(
      [video(0), video(10)],
      ["### A\n- [0:00] One.", "### B\n- [10:30] Two.", "One sentence."],
      { style: "directed", request: "Summarize this in one sentence" }
    )
    expect(text).toBe("One sentence.")
    const final = requests[2].messages[1].content
    expect(final).toContain("[0:00] One.")
    expect(final).toContain("[10:30] Two.")
    expect(final).toContain("Summarize this in one sentence")
    expect(requests[2].temperature).toBe(0.9)
  })

  it("asks again without a limit when a part comes back empty", async () => {
    const { text, requests } = await run(
      [video(0), video(10)],
      ["<think>so much</think>", "### A\n- [0:00] One.", "### B\n- Two."]
    )
    expect(requests[0].num_predict).toBeGreaterThan(0)
    expect(requests[1].num_predict).toBeUndefined()
    expect(text).toContain("- [0:00] One.")
    expect(text).not.toContain("so much")
  })

  it("asks again when a part comes back with only a title", async () => {
    const { text, requests, chunks } = await run(
      [video(0), video(10)],
      ["### A", "### A\n- [0:00] One.", "### B\n", "### B", "Overview."]
    )
    expect(requests).toHaveLength(5)
    expect(text).toBe("Overview.\n\n### A\n\n- [0:00] One.\n\n")
    expect(
      chunks.flatMap(({ summaryProgress }) => summaryProgress ?? []).at(-1)
    ).toEqual({ done: 2, parts: 2, missed: [2] })
  })

  it("reads every part of a long page in a small window", async () => {
    const systemPrompt = DEFAULT_MODEL_CONFIG.system
    const plan = planPageSummary({
      documents: [
        {
          id: "7",
          title: "Page",
          content: `${"内容".repeat(20)}。`.repeat(300)
        }
      ],
      request: "Summarize",
      style: "outline",
      windowTokens: 2048,
      systemPrompt,
      local: true
    })
    if (plan === "whole") throw new Error("not split")
    const { error, chunks } = await run(
      plan.sections,
      plan.sections.map(
        (_, index) => `### 第${index}部分的一个比较长的标题在这里\n- 要点。`
      ),
      { window: 2048, systemPrompt }
    )
    expect(error).toBeUndefined()
    expect(
      chunks.flatMap(({ summaryProgress }) => summaryProgress ?? []).at(-1)
    ).toEqual({ done: plan.sections.length, parts: plan.sections.length })
  })

  it("shortens the notes of every part when the window cannot hold them", async () => {
    const parts = Array.from({ length: 30 }, (_, index) => video(index * 10))
    const point = "A long point about what was said. ".repeat(6)
    const { text, error, requests } = await run(
      parts,
      [
        ...parts.map(
          (_, index) =>
            `### Topic ${index}\n- ${point}first\n- ${point}second\n- ${point}third`
        ),
        "All of it."
      ],
      { style: "directed", request: "Summarize this in one sentence" }
    )
    expect(error).toBeUndefined()
    expect(text).toBe("All of it.")
    const final = requests[parts.length].messages[1].content
    expect(final).toContain("### Topic 0\n")
    expect(final).toContain("### Topic 29\n")
    expect(final).not.toContain("third")
  })

  it("does not count a part nothing was written for as read", async () => {
    const { chunks, requests } = await run(
      [video(0), video(10)],
      ["### A\n- One.", "", "", "One sentence."],
      { style: "directed", request: "Summarize this in one sentence" }
    )
    expect(
      chunks.flatMap(({ summaryProgress }) => summaryProgress ?? []).at(-1)
    ).toEqual({ done: 2, parts: 2, missed: [2] })
    expect(requests[3].messages[1].content).not.toContain("cover all of it")
  })

  it("keeps the parts when only the overview fails", async () => {
    const { text, chunks, error } = await run(
      [video(0), video(10)],
      ["### A\n- One.", "### B\n- Two.", createAppError("no", { status: 500 })]
    )
    expect(error).toBeUndefined()
    expect(text).toContain("### B")
    expect(chunks.at(-1)?.done).toBe(true)
  })

  it("stops at a part that fails and reports it once", async () => {
    const failure = createAppError("offline", { status: 503 })
    const thrown = await run([video(0), video(10)], ["### A\n- One.", failure])
    expect(thrown.error).toBe(failure)
    expect(thrown.text).toContain("One.")
    const sent = await run(
      [video(0), video(10)],
      ["### A\n- One.", { error: { status: 500, message: "bad" } }]
    )
    expect(sent.error).toBeUndefined()
    expect(sent.chunks.filter(({ error }) => error)).toHaveLength(1)
    expect(sent.chunks.some(({ done }) => done)).toBe(false)
  })

  it("asks for nothing more once it is stopped", async () => {
    const controller = new AbortController()
    controller.abort()
    const { requests, error } = await run([video(0), video(10)], [], {
      signal: controller.signal
    })
    expect(requests).toHaveLength(0)
    expect(error).toMatchObject({ name: "AbortError" })
  })
})

describe("one part's text", () => {
  const write = (section: PageSection, lines: string[], titles?: string[]) => {
    const line = sectionWriter(
      section,
      4,
      ({ label }) => `[doc-${label}]`,
      titles
    )
    return lines.map(line).join("")
  }

  it("brings what small models write into one form", () => {
    expect(
      write(video(10), [
        "Here is the summary:",
        "**Part 2: The *middle***",
        "",
        "1. [10:45] Between two times.",
        "• **[10:00 - 11:00]**: A range.",
        "- 10:30 – No brackets.",
        "- [55:00] A time from elsewhere.",
        "- [55:00] A time from elsewhere."
      ])
    ).toBe(
      "### The *middle*\n\n- [10:30] Between two times.\n- [10:00] A range.\n- [10:30] No brackets.\n- A time from elsewhere.\n"
    )
  })

  it("ends a part that keeps going, and tells equal titles apart", () => {
    const many = Array.from({ length: 9 }, (_, i) => `- Point ${i}`)
    const out = write(article, ["### Same", ...many], ["Same"])
    expect(out.split("\n")[0]).toBe("### Same (2)")
    expect(out.match(/Point/g)).toHaveLength(4)
  })
})
