import { beforeEach, describe, expect, it, vi } from "vitest"

const retrieve = vi.hoisted(() => vi.fn())
vi.mock("@/application/context/rag", () => ({
  retrieveContextFromSources: retrieve
}))
vi.mock("@/lib/plasmo-global-storage", () => ({
  getPlasmoStoredValue: vi.fn(),
  setPlasmoStoredValue: vi.fn()
}))

import { textTokens } from "@/lib/prompt-budget"
import { ToolRegistry } from "@/lib/tools"
import { browserReadResult } from "@/lib/tools/internal/browser-read-provenance"
import type { ToolDefinition } from "@/lib/tools/types"
import { prepareToolCall, runPreparedToolCall } from "../tool-execution"

const definition: ToolDefinition = {
  name: "current_tab",
  description: "",
  parameters: { type: "object", properties: {} },
  risk: "low"
}
const LIMIT = 4000

const read = async (text: string, question?: string, tokens = Infinity) => {
  const registry = new ToolRegistry()
  registry.register({
    id: "test",
    listTools: () => [definition],
    callTool: async () =>
      browserReadResult("current_tab", 7, text, { title: "Page" })
  })
  const ctx = { sessionId: "s", ...(question ? { question } : {}) }
  const call = { id: "c", name: "current_tab", arguments: {} }
  const prepared = await prepareToolCall(registry, call, LIMIT, ctx)
  const { content } = await runPreparedToolCall(
    prepared,
    registry,
    ctx,
    undefined,
    undefined,
    undefined,
    undefined,
    () => tokens
  )
  return { content, run: prepared.run }
}
const long = "Opening words. ".repeat(1000)

describe("a page too long for one tool result", () => {
  beforeEach(() => {
    retrieve.mockReset().mockResolvedValue({
      sources: [
        { content: "The late passage", chunkIndex: 9 },
        { content: "The early passage", chunkIndex: 2 }
      ]
    })
  })

  it("gives the passages that match the question, in page order", async () => {
    const { content, run } = await read(long, "When was it built?")
    expect(retrieve.mock.calls[0][0]).toBe("When was it built?")
    expect(content.indexOf("early")).toBeLessThan(content.indexOf("late"))
    expect(content).toContain("Source reference:")
    expect(content).not.toContain("Opening words")
    expect(content.length).toBeLessThanOrEqual(LIMIT)
    expect(run.truncated).toBe(true)
  })

  it("leaves a page that fits alone", async () => {
    const { content } = await read("Short page.", "When was it built?")
    expect(content).toContain("Short page.")
    expect(retrieve).not.toHaveBeenCalled()
  })

  it("falls back to the start of the page", async () => {
    retrieve.mockRejectedValue(new Error("no embeddings"))
    expect((await read(long, "When was it built?")).content).toContain(
      "Opening words"
    )
    expect((await read(long)).content).toContain("Opening words")
    expect((await read(long, "Summarize this page")).content).toContain(
      "Opening words"
    )
  })

  it.each([
    ["English", "A sentence about refunds. ".repeat(140)],
    ["Chinese", "这是一个关于退款政策的句子。".repeat(250)],
    ["Hindi", "यह धनवापसी नीति के बारे में एक वाक्य है। ".repeat(90)]
  ])(
    "cuts a %s page inside the character cap to what the window holds",
    async (_language, page) => {
      expect(page.length).toBeLessThan(LIMIT)
      const { content, run } = await read(page, undefined, 1000)
      expect(textTokens(content)).toBeLessThanOrEqual(1000)
      expect(textTokens(content)).toBeGreaterThan(800)
      expect(content).toContain("context window has room for")
      expect(run.truncated).toBe(true)
    }
  )

  it("clips passages that are denser than their page", async () => {
    retrieve.mockResolvedValue({
      sources: [{ content: "退款".repeat(800), chunkIndex: 0 }]
    })
    const { content } = await read(long, "When was it built?", 900)
    expect(textTokens(content)).toBeLessThanOrEqual(900)
  })

  it("says so when the window has no room at all", async () => {
    const { content } = await read(long, "When was it built?", 20)
    expect(content).toContain("this result was left out")
    expect(content).not.toContain("Opening words")
  })
})
