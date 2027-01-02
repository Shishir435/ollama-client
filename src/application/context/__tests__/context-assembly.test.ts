import { ChatMessageMetricsSchema } from "@ollama-client/contracts/chat"
import { describe, expect, it, vi } from "vitest"
import { ACTIVITY_LABELS } from "@/application/context/activity-labels"
import { textTokens } from "@/lib/prompt-budget"
import { ContextAssembly } from "../context-assembly"
import { createContextPlan } from "../context-plan"

const plan = (maxRagContextChars = 100) =>
  createContextPlan({
    rawInput: "Question",
    maxRagContextChars,
    groundedOnlyMode: false
  })

describe("ContextAssembly", () => {
  it("puts sources before the question, so a reworded one keeps their bytes", () => {
    const promptFor = (rawInput: string) => {
      const assembly = new ContextAssembly(
        createContextPlan({
          rawInput,
          maxRagContextChars: 1000,
          groundedOnlyMode: false
        }),
        false,
        undefined,
        "Use the page."
      )
      assembly.appendPageContext(
        [{ id: "p", title: "Page", content: "Page text", score: 1 }],
        rawInput,
        1000
      )
      return assembly.finish().contentWithRAG
    }
    const first = promptFor("What is this?")
    const block = first.slice(0, -"What is this?".length)
    expect(block).toMatch(/^Use the page\.[\s\S]*Page text[\s\S]*---\n\n$/)
    expect(promptFor("Who wrote it?")).toBe(`${block}Who wrote it?`)
    expect(promptFor("")).toBe(block.replace(/\n\n---\n\n$/, ""))
  })

  it("shares one budget across stored context sources", () => {
    const assembly = new ContextAssembly(plan(145), false)
    assembly.appendStoredContext(
      [{ id: "f", title: "File", content: "123456", score: 0.9 }],
      "query",
      () => "file"
    )
    assembly.appendStoredContext(
      [
        {
          id: "m",
          title: "Memory",
          content: "abcdef".repeat(20),
          score: 0.8,
          type: "memory"
        }
      ],
      "query",
      () => "memory"
    )

    const result = assembly.finish()
    expect(result.promptContextStats.ragContextLength).toBeLessThanOrEqual(145)
    expect(assembly.remainingRagBudget).toBe(0)
    expect(result.promptContextStats.usedContextChunks).toEqual([
      expect.objectContaining({ id: "f", source: "file" }),
      expect.objectContaining({ id: "m", source: "memory" })
    ])
    expect(result.ragSources?.sources[1].partial).toBe(true)
    expect(result.contentWithRAG).toContain(
      result.ragSources!.sources[1].content
    )
  })

  it("counts everything around the text when asked if sources fit", () => {
    const sources = ["first", "last"].map((content, id) => ({
      id,
      title: "Page",
      content,
      score: 0
    }))
    const assemble = (max = 1000) =>
      new ContextAssembly(plan(max), false, undefined, "Use this.")
    const sent = assemble()
    sent.appendPageContext(sources, "query", 1000)
    const size = 1000 - sent.remainingRagBudget

    expect(assemble().fits(sources, size)).toBe(true)
    expect(assemble().fits(sources, size - 1)).toBe(false)
    expect(assemble(size).fits(sources)).toBe(true)
    expect(assemble(size - 1).fits(sources)).toBe(false)
  })

  it("lists no source once the remaining budget is zero", () => {
    const assembly = new ContextAssembly(plan(90), false)
    assembly.appendStoredContext(
      [{ id: 1, title: "One", content: "x".repeat(200), score: 1 }],
      "query",
      () => "file"
    )
    assembly.appendStoredContext(
      [{ id: 2, title: "Unsent", content: "UNSENT-CANARY", score: 1 }],
      "query",
      () => "file"
    )
    const result = assembly.finish()
    expect(result.ragSources?.sources.map((source) => source.id)).toEqual([1])
    expect(
      result.promptContextStats.usedContextChunks.map((source) => source.id)
    ).toEqual([1])
    expect(result.contentWithRAG).not.toContain("UNSENT-CANARY")
    expect(result.promptContextStats.ragContextLength).toBeLessThanOrEqual(90)
  })

  it("uses leftover budget for an attachment whose long title exceeded its initial share", () => {
    const assembly = new ContextAssembly(plan(300), false)
    assembly.appendFileContext([
      { text: "A", metadata: { fileName: "a".repeat(96) + ".txt" } },
      { text: "B", metadata: { fileName: "b.txt" } }
    ])
    const result = assembly.finish()
    expect(
      result.ragSources?.sources.map((source) => source.content).sort()
    ).toEqual(["A", "B"])
    expect(result.promptContextStats.ragContextLength).toBeLessThanOrEqual(300)
  })

  it("keeps a long attached-file fallback within a tiny shared budget", () => {
    const assembly = new ContextAssembly(plan(20), false)
    assembly.appendFileContext([
      {
        text: "file ".repeat(1000),
        metadata: { fileId: "file", fileName: "long.txt" }
      }
    ])
    const result = assembly.finish()
    expect(
      result.contentWithRAG.length - "Question".length
    ).toBeLessThanOrEqual(20)
    expect(result.promptContextStats.ragContextLength).toBeLessThanOrEqual(20)
    expect(result.ragSources?.sources.length ?? 0).toBe(0)
  })

  it("labels the exact accepted PDF passages even when their vector ids are equal", () => {
    const assembly = new ContextAssembly(plan(215), false)
    const first = {
      id: 0,
      type: "file",
      fileId: "first",
      title: "Report.pdf",
      page: 3,
      content: "First PDF evidence.",
      score: 1
    }
    const second = {
      ...first,
      fileId: "second",
      title: "Report (1).pdf",
      page: 7,
      content: "Second PDF evidence. " + "repeated text ".repeat(100)
    }
    const omitted = { ...second, page: 8, content: "OMITTED-PAGE" }

    assembly.appendStoredContext(
      [first, second, omitted],
      "query",
      () => "file"
    )
    const result = assembly.finish()

    expect(result.contentWithRAG).toContain(
      'id="doc-1" source="Report.pdf" page="3"'
    )
    expect(result.contentWithRAG).toContain(
      'id="doc-2" source="Report (1).pdf" page="7"'
    )
    expect(result.contentWithRAG).not.toContain('id="doc-3"')
    expect(result.contentWithRAG).not.toContain(omitted.content)
    const sources = result.ragSources?.sources ?? []
    expect(sources).toMatchObject([
      { id: 0, citationId: 1, page: 3, content: first.content },
      { id: 0, citationId: 2, page: 7, partial: true }
    ])
    const serializedMetrics = JSON.stringify({
      ragSources: sources,
      usedContextChunks: result.promptContextStats.usedContextChunks
    })
    const restored = ChatMessageMetricsSchema.parse(
      JSON.parse(serializedMetrics)
    )
    expect(
      restored.ragSources?.map(({ citationId, page, content }) => ({
        citationId,
        page,
        content
      }))
    ).toEqual([
      { citationId: 1, page: 3, content: first.content },
      { citationId: 2, page: 7, content: sources[1].content }
    ])
    expect(second.content.startsWith(sources[1].content)).toBe(true)
    expect(result.contentWithRAG).toContain(`\n${sources[1].content}\n</doc>`)
    expect(result.promptContextStats.usedContextChunks).toMatchObject([
      { citationId: 1, page: 3 },
      { citationId: 2, page: 7, partial: true }
    ])
  })

  it("publishes immutable activity snapshots", () => {
    const onActivity = vi.fn()
    const assembly = new ContextAssembly(plan(), false, onActivity)
    const event = assembly.startActivity(
      "files",
      "searching_files",
      ACTIVITY_LABELS.searchingFiles
    )
    assembly.finishActivity(event, { resultCount: 2 })

    expect(onActivity).toHaveBeenNthCalledWith(
      1,
      expect.arrayContaining([expect.objectContaining({ status: "running" })])
    )
    expect(onActivity).toHaveBeenNthCalledWith(
      2,
      expect.arrayContaining([
        expect.objectContaining({ status: "done", resultCount: 2 })
      ])
    )
  })

  it("adds the tab fallback and emits grounded stats", () => {
    const groundedPlan = createContextPlan({
      rawInput: "Question",
      maxRagContextChars: 100,
      groundedOnlyMode: true
    })
    const assembly = new ContextAssembly(groundedPlan, true)
    assembly.appendTabFallback("Page text", 100)

    const result = assembly.finish()
    expect(result.contentWithRAG).toContain("Page text")
    expect(result.promptContextStats.insufficientContext).toBe(false)
  })

  it("names the page when the fallback text is all from one", () => {
    const assembly = new ContextAssembly(
      createContextPlan({
        rawInput: "Question",
        maxRagContextChars: 100,
        groundedOnlyMode: false
      }),
      true
    )
    assembly.appendTabFallback("0:30 spoken", 100, { id: "7", title: "Talk" })
    const [chunk] = assembly.finish().promptContextStats.usedContextChunks
    expect(chunk).toMatchObject({ fileId: "7", title: "Talk", source: "tab" })
    expect(chunk.titleKey).toBeUndefined()
  })

  describe("with a model window", () => {
    const windowed = (maxContextTokens: number) =>
      new ContextAssembly(
        createContextPlan({
          rawInput: "Question",
          maxRagContextChars: 16_000,
          maxContextTokens,
          groundedOnlyMode: false
        }),
        false
      )
    const chinese = "这是一个关于退款政策的句子。".repeat(800)

    it.each([
      [
        "a page",
        (assembly: ContextAssembly) =>
          assembly.appendTabFallback(chinese, 12_000)
      ],
      [
        "a file",
        (assembly: ContextAssembly) =>
          assembly.appendFileContext([
            { text: chinese, metadata: { fileId: "f", fileName: "a.txt" } }
          ] as Parameters<ContextAssembly["appendFileContext"]>[0])
      ]
    ])("cuts %s inside the character limit to its tokens", (_name, append) => {
      const assembly = windowed(5000)
      append(assembly)
      const { contentWithRAG } = assembly.finish()
      expect(textTokens(contentWithRAG)).toBeLessThanOrEqual(5100)
      expect(textTokens(contentWithRAG)).toBeGreaterThan(3000)
    })

    /** The start of a text says nothing about what its later characters cost. */
    const mixed = "A sentence about refunds. ".repeat(320) + chinese
    it.each([
      [
        "a page",
        (assembly: ContextAssembly) => assembly.appendTabFallback(mixed, 16_000)
      ],
      [
        "a file",
        (assembly: ContextAssembly) =>
          assembly.appendFileContext([
            { text: mixed, metadata: { fileId: "f", fileName: "退款.txt" } }
          ] as Parameters<ContextAssembly["appendFileContext"]>[0])
      ]
    ])("cuts %s that changes language part-way", (_name, append) => {
      const assembly = windowed(5000)
      append(assembly)
      const { contentWithRAG } = assembly.finish()
      expect(textTokens(contentWithRAG)).toBeLessThanOrEqual(
        5000 + textTokens("Question")
      )
      expect(textTokens(contentWithRAG)).toBeGreaterThan(4900)
      expect(contentWithRAG).toContain("退款政策")
    })

    it("leaves English inside the character limit alone", () => {
      const page = "A sentence about refunds. ".repeat(400)
      const assembly = windowed(5000)
      assembly.appendTabFallback(page, 12_000)
      expect(assembly.finish().contentWithRAG).toContain(page.trimEnd())
    })
  })
})
