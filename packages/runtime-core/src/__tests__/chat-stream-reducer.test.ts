import type { ChatMessageParsed } from "@ollama-client/contracts/chat"
import { describe, expect, it } from "vitest"
import {
  makeStreamReducerState,
  reduceStreamEvent,
  type StreamMessage,
  type StreamReducerState
} from "../chat-stream-reducer"

const shell = (): ChatMessageParsed => ({
  role: "assistant",
  content: "",
  model: "m"
})

const start = (): StreamReducerState => makeStreamReducerState(shell())

const apply = (
  state: StreamReducerState,
  msgs: StreamMessage[]
): {
  state: StreamReducerState
  last: ReturnType<typeof reduceStreamEvent>
} => {
  let s = state
  let last = reduceStreamEvent(s, msgs[0])
  s = last.state
  for (const m of msgs.slice(1)) {
    last = reduceStreamEvent(s, m)
    s = last.state
  }
  return { state: s, last }
}

describe("reduceStreamEvent", () => {
  it("accumulates visible deltas and emits tokens", () => {
    const r1 = reduceStreamEvent(start(), { delta: "Hel" })
    expect(r1.tokens).toEqual(["Hel"])
    expect(r1.changed).toBe(true)
    expect(r1.justStarted).toBe(true)
    expect(r1.state.assistant.content).toBe("Hel")

    const r2 = reduceStreamEvent(r1.state, { delta: "lo" })
    expect(r2.tokens).toEqual(["lo"])
    expect(r2.justStarted).toBe(false)
    expect(r2.state.assistant.content).toBe("Hello")
  })

  it("drops duplicate/out-of-order sequenced chunks", () => {
    const r1 = reduceStreamEvent(start(), { seq: 0, delta: "a" })
    const r2 = reduceStreamEvent(r1.state, { seq: 1, delta: "b" })
    expect(r2.state.assistant.content).toBe("ab")

    const dup = reduceStreamEvent(r2.state, { seq: 1, delta: "b" })
    expect(dup.dropped).toBe(true)
    expect(dup.state.assistant.content).toBe("ab")

    const stale = reduceStreamEvent(r2.state, { seq: 0, delta: "x" })
    expect(stale.dropped).toBe(true)
  })

  it("folds rag_sources into metrics without a visible change or token", () => {
    const r = reduceStreamEvent(start(), {
      type: "rag_sources",
      payload: {
        query: "q",
        sources: [{ id: 1, title: "t", content: "c", score: 0.9 }]
      }
    })
    expect(r.changed).toBe(false)
    expect(r.tokens).toEqual([])
    expect(r.justStarted).toBe(true)
    expect(r.state.assistant.metrics?.ragQuery).toBe("q")
    expect(r.state.assistant.metrics?.ragSources).toHaveLength(1)
  })

  it("puts prepended text first and keeps the latest progress", () => {
    const { state } = apply(start(), [
      { summaryProgress: { done: 0, parts: 2 } },
      { delta: "Parts" },
      { summaryProgress: { done: 2, parts: 2 } },
      { prepend: "Overview\n\n" },
      { done: true, metrics: { eval_count: 3 } }
    ])
    expect(state.assistant.content).toBe("Overview\n\nParts")
    expect(state.assistant.metrics).toMatchObject({
      summaryProgress: { done: 2, parts: 2 },
      eval_count: 3
    })
  })

  it("splits inline <think> tags across chunk boundaries into thinking", () => {
    // The open tag is split across two deltas; the parser state must carry the
    // pending prefix so nothing leaks into visible content.
    const { state, last } = apply(start(), [
      { delta: "<thin" },
      { delta: "k>secret</think>answer" }
    ])
    expect(state.assistant.thinking).toBe("secret")
    expect(state.assistant.content).toBe("answer")
    expect(last.tokens).toEqual(["answer"])
  })

  it("appends explicit thinkingDelta and reasoning fields", () => {
    const r1 = reduceStreamEvent(start(), { thinkingDelta: "step " })
    const r2 = reduceStreamEvent(r1.state, {
      message: { reasoning: "more" }
    })
    expect(r2.state.assistant.thinking).toBe("step more")
    expect(r2.state.assistant.content).toBe("")
  })

  it("replaces the tool-run snapshot and stores the replay artifact", () => {
    const artifact: NonNullable<ChatMessageParsed["replayArtifact"]> = {
      version: 1,
      wire: "anthropic",
      providerId: "anthropic",
      model: "m",
      blocks: [{ type: "thinking", thinking: "reasoning", signature: "sig" }]
    }
    const r = reduceStreamEvent(start(), {
      toolRuns: [
        {
          toolId: "web_search",
          label: "Search",
          status: "running",
          startedAt: 1
        }
      ],
      replayArtifact: artifact
    })
    expect(r.changed).toBe(true)
    expect(r.state.assistant.metrics?.toolRuns).toHaveLength(1)
    expect(r.state.assistant.replayArtifact).toBe(artifact)
  })

  it("merges web citations from every model call, keeping them through the finish", () => {
    const { state } = apply(start(), [
      { webCitations: [{ url: "https://a.example" }] },
      { delta: "answer" },
      {
        webCitations: [
          { url: "https://a.example", title: "A" },
          { url: "https://b.example", title: "B" }
        ]
      },
      { done: true, metrics: { eval_count: 5 } }
    ])
    expect(state.assistant.metrics?.webCitations).toEqual([
      { url: "https://a.example", title: "A" },
      { url: "https://b.example", title: "B" }
    ])
    expect(state.assistant.metrics?.eval_count).toBe(5)
  })

  it("finalizes a successful stream, merging terminal metrics", () => {
    const { state, last } = apply(start(), [
      { delta: "done" },
      { done: true, metrics: { eval_count: 5 } }
    ])
    expect(last.terminal?.type).toBe("success")
    if (last.terminal?.type === "success") {
      expect(last.terminal.message.content).toBe("done")
      expect(last.terminal.message.done).toBe(true)
      expect(last.terminal.message.metrics?.eval_count).toBe(5)
    }
    expect(state.assistant.done).toBe(true)
  })

  it("promotes thinking to content when a tool-backed turn has no visible answer", () => {
    const { last } = apply(start(), [
      {
        toolRuns: [
          {
            toolId: "web_search",
            label: "Search",
            status: "done",
            startedAt: 1
          }
        ]
      },
      { thinkingDelta: "reasoned result" },
      { done: true }
    ])
    if (last.terminal?.type === "success") {
      expect(last.terminal.message.content).toBe("reasoned result")
      expect(last.terminal.message.metrics?.thinkingOnlyResponse).toBe(true)
    } else {
      throw new Error("expected success terminal")
    }
  })

  it("reports a thinking-only turn without composing its copy", () => {
    const { last } = apply(start(), [
      { thinkingDelta: "just musing" },
      { done: true }
    ])
    if (last.terminal?.type === "success") {
      // The reason travels to the caller, which owns the localized text: this
      // module has no `t`, so an English sentence here could not be translated.
      expect(last.terminal.emptyReason).toBe("thinking-only")
      expect(last.terminal.message.content).toBe("")
      expect(last.terminal.message.metrics?.thinkingOnlyResponse).toBe(true)
    } else {
      throw new Error("expected success terminal")
    }
  })

  it("keeps an answer that arrives on the final chunk", () => {
    const { last } = apply(start(), [{ delta: "whole answer", done: true }])
    expect(last.terminal?.type).toBe("success")
    expect(last.state.assistant.content).toBe("whole answer")
    expect(last.tokens).toEqual(["whole answer"])
  })

  it("releases a tail held back as a possible tag when the stream ends", () => {
    /**
     * The tag parser holds a trailing `<` or `<thi` back in case the next
     * chunk completes a tag. A stream that ends there has no next chunk.
     */
    const visible = apply(start(), [{ delta: "x is a <" }, { done: true }])
    expect(visible.state.assistant.content).toBe("x is a <")
    expect(visible.last.tokens).toEqual(["<"])
    expect(visible.last.terminal?.type).toBe("success")

    const reasoning = apply(start(), [
      { delta: "<think>still going </thi" },
      { done: true }
    ])
    expect(reasoning.state.assistant.thinking).toBe("still going </thi")
    expect(reasoning.state.thinkingState.pending).toBe("")
  })

  it("reports reasoning left inside an unclosed think tag as thinking-only", () => {
    const { last } = apply(start(), [
      { delta: "<think>weighing it up" },
      { done: true }
    ])
    if (last.terminal?.type !== "success") throw new Error("expected success")
    expect(last.terminal.emptyReason).toBe("thinking-only")
    expect(last.terminal.message.thinking).toBe("weighing it up")
  })

  it("does not call a turn stopped mid-reasoning thinking-only", () => {
    const { last } = apply(start(), [
      { thinkingDelta: "half a thought" },
      { done: true, aborted: true }
    ])
    if (last.terminal?.type !== "success") throw new Error("expected success")
    expect(last.terminal.emptyReason).toBeUndefined()
    expect(last.terminal.message.metrics?.thinkingOnlyResponse).toBeUndefined()
    expect(last.terminal.message.thinking).toBe("half a thought")
  })

  it("reports a turn that finished with no output at all", () => {
    // A server that unloads the model mid-turn, or has no context left to
    // answer in, closes the stream as a clean success with nothing in it. That
    // used to finalize as an empty bubble with no explanation and no retry.
    const { last } = apply(start(), [{ done: true }])
    if (last.terminal?.type === "success") {
      expect(last.terminal.emptyReason).toBe("no-output")
      expect(last.terminal.message.metrics?.emptyResponse).toBe(true)
      expect(last.terminal.message.done).toBe(true)
    } else {
      throw new Error("expected success terminal")
    }
  })

  it("does not call a user-stopped turn an empty answer", () => {
    // Stopping before the first token is a stop, not a server that answered
    // nothing; the abort path owns that copy.
    const { last } = apply(start(), [{ aborted: true, done: true }])
    if (last.terminal?.type === "success") {
      expect(last.terminal.emptyReason).toBeUndefined()
      expect(last.terminal.message.metrics?.emptyResponse).toBeUndefined()
    } else {
      throw new Error("expected success terminal")
    }
  })

  it("leaves an answered turn unflagged", () => {
    const { last } = apply(start(), [{ delta: "here you go" }, { done: true }])
    if (last.terminal?.type === "success") {
      expect(last.terminal.emptyReason).toBeUndefined()
      expect(last.terminal.message.metrics?.emptyResponse).toBeUndefined()
    } else {
      throw new Error("expected success terminal")
    }
  })

  it("treats an image-only response as visible output", () => {
    const { state, last } = apply(start(), [
      { generatedImages: [{ imageId: "image-1" }] },
      { done: true }
    ])
    expect(state.assistant.images).toEqual([{ imageId: "image-1" }])
    if (last.terminal?.type === "success") {
      expect(last.terminal.emptyReason).toBeUndefined()
      expect(last.terminal.message.metrics?.emptyResponse).toBeUndefined()
    } else {
      throw new Error("expected success terminal")
    }
  })

  it("deduplicates generated image stream snapshots by image id", () => {
    const { state } = apply(start(), [
      { generatedImages: [{ imageId: "image-1" }] },
      { generatedImages: [{ imageId: "image-1" }, { imageId: "image-2" }] }
    ])
    expect(state.assistant.images).toEqual([
      { imageId: "image-1" },
      { imageId: "image-2" }
    ])
  })

  it("surfaces a terminal error with the accumulated partial for display", () => {
    const { last } = apply(start(), [
      { delta: "partial" },
      { error: { status: 500, message: "boom", kind: "provider" } }
    ])
    expect(last.terminal?.type).toBe("error")
    if (last.terminal?.type === "error") {
      expect(last.terminal.error.status).toBe(500)
      expect(last.terminal.partial.content).toBe("partial")
    }
    expect(last.state.assistant.done).toBe(true)
  })

  it("does not mutate the input state's thinking parser", () => {
    const s0 = start()
    reduceStreamEvent(s0, { delta: "<think>hidden" })
    // The original state's parser must be untouched (still not in-thinking).
    expect(s0.thinkingState.inThinking).toBe(false)
    expect(s0.thinkingState.pending).toBe("")
  })
})
