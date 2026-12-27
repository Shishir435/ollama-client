import { beforeEach, describe, expect, it, vi } from "vitest"

const retrieve = vi.hoisted(() => vi.fn())
vi.mock("@/application/context/rag", () => ({
  retrieveContextFromSources: retrieve
}))
vi.mock("@/lib/plasmo-global-storage", () => ({
  getPlasmoStoredValue: vi.fn(),
  setPlasmoStoredValue: vi.fn()
}))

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

const read = async (text: string, question?: string) => {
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
  const { content } = await runPreparedToolCall(prepared, registry, ctx)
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
})
