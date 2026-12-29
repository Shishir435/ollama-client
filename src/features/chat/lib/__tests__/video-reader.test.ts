import { beforeEach, describe, expect, it, vi } from "vitest"
import { createAppError } from "@/lib/error-utils"
import { generateNotes, readVideo } from "../video-reader"
import { parseTranscript } from "../video-transcript"

const fixtures = vi.hoisted(() => ({
  get: vi.fn(),
  issue: vi.fn(),
  request: vi.fn(),
  stream: vi.fn()
}))
vi.mock("@/lib/browser-api", () => ({
  browser: { tabs: { get: fixtures.get } }
}))
vi.mock("../summary-page", () => ({ summaryPageIssue: fixtures.issue }))
vi.mock("../direct-stream", () => ({ streamDirect: fixtures.stream }))
vi.mock("@/lib/tools/internal/tab-utils", () => ({
  requestPageContentWithRecovery: fixtures.request
}))
vi.mock("@/features/sessions/stores/chat-session-store", () => ({
  chatSessionStore: { getState: () => ({ currentSessionId: "chat" }) }
}))
vi.mock("@/features/workspaces/store", () => ({
  useWorkspaceStore: {
    getState: () => ({
      active: "dev",
      catalog: { items: [{ id: "dev", localOnly: true }] }
    })
  }
}))

const source = {
  url: "https://www.youtube.com/watch?v=abc",
  id: 8,
  title: "Course",
  sessionId: "chat",
  workspaceId: "dev",
  localOnly: true
}
const target = {
  providerId: "ollama",
  modelId: "test",
  baseUrl: "http://localhost:11434"
}
const cues = parseTranscript("0:00 Intro\n1:00 End")
const summarize = (question = "") =>
  generateNotes(
    source,
    target,
    cues,
    question,
    new AbortController().signal,
    vi.fn()
  )
const tooLong = createAppError("Budget exceeded", {
  code: "OLC-CONTEXT-TOO-LARGE"
})

describe("video reader", () => {
  beforeEach(() => {
    vi.resetAllMocks()
    fixtures.get.mockResolvedValue({ url: source.url })
  })
  it("rejects an old receiver's general page text and rechecks before returning captions", async () => {
    const signal = new AbortController().signal
    fixtures.request
      .mockResolvedValueOnce({ success: true, html: "unrelated page" })
      .mockResolvedValueOnce({ success: true, transcript: "0:00 Introduction" })
    await expect(readVideo(source, signal)).rejects.toThrow("transcript_failed")
    expect(fixtures.request).toHaveBeenCalledWith(8, "name", {
      expectedUrl: source.url,
      transcriptOnly: true,
      signal: expect.any(AbortSignal)
    })
    fixtures.issue
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce("excluded")
    await expect(readVideo(source, signal)).rejects.toThrow("excluded")
  })
  it("rejects incognito, changed workspace rules and stale URLs before inference", async () => {
    fixtures.get
      .mockResolvedValueOnce({ url: source.url, incognito: true })
      .mockResolvedValueOnce({ url: source.url + "2" })
    await expect(summarize()).rejects.toThrow()
    await expect(summarize()).rejects.toThrow()
    await expect(
      generateNotes(
        { ...source, localOnly: false },
        target,
        cues,
        "",
        new AbortController().signal,
        vi.fn()
      )
    ).rejects.toThrow()
    expect(fixtures.stream).not.toHaveBeenCalled()
  })
  it("reports a navigated tab specifically and times out stalled caption reads", async () => {
    fixtures.get.mockResolvedValueOnce({ url: source.url + "2" })
    await expect(summarize()).rejects.toThrow("media.tabChanged")
    vi.useFakeTimers()
    fixtures.request.mockReturnValue(new Promise(() => {}))
    const read = expect(
      readVideo(source, new AbortController().signal)
    ).rejects.toThrow("transcript_failed")
    await vi.advanceTimersByTimeAsync(30_000)
    await read
    vi.useRealTimers()
  })
  it("still summarizes with the default prompt when the saved prompt cannot be read", async () => {
    const storage = await import("@/lib/storage/video-notes-prompt")
    vi.spyOn(storage, "readVideoNotesPrompt").mockRejectedValueOnce(
      new Error("idb")
    )
    fixtures.stream.mockImplementation(async (_t, _m, _s, update) =>
      update("ok")
    )
    await expect(summarize()).resolves.toBe("ok")
  })
  it("splits long summaries at cue boundaries and preserves local-only policy", async () => {
    fixtures.stream
      .mockRejectedValueOnce(tooLong)
      .mockImplementation(async (_target, messages, _signal, update) => {
        const { content } = messages[1]
        update(
          content.startsWith("Notes from a full video")
            ? "All of it"
            : content.includes("Intro")
              ? "Opening"
              : "Closing"
        )
      })
    await expect(summarize()).resolves.toEqual(
      "**Summary**: All of it\n\nOpening\n\nClosing"
    )
    expect(fixtures.stream).toHaveBeenCalledTimes(4)
    expect(fixtures.stream.mock.calls[1][1][1].content).not.toContain("End")
    expect(fixtures.stream.mock.calls[2][1][1].content).not.toContain("Intro")
    for (const call of fixtures.stream.mock.calls) expect(call[4]).toBe(true)
  })
  it("keeps notes written in parts when their overall summary fails", async () => {
    fixtures.stream
      .mockRejectedValueOnce(tooLong)
      .mockImplementationOnce(async (_t, _m, _s, update) => update("Opening"))
      .mockImplementationOnce(async (_t, _m, _s, update) => update("Closing"))
      .mockRejectedValueOnce(new Error("offline"))
    await expect(summarize()).resolves.toBe("Opening\n\nClosing")
  })
  it("keeps one Hinglish style across sections and follows native chapters", async () => {
    fixtures.stream
      .mockRejectedValueOnce(tooLong)
      .mockImplementation(async (_target, _messages, _signal, update) => {
        update("सारांश")
      })
    await generateNotes(
      source,
      target,
      parseTranscript(
        "0:00 आई सी अ लॉट ऑफ पीपल। आई हैव बिल्ट इट।\n0:10 आज हम बात करेंगे कि ये कैसे काम करता है"
      ),
      "",
      new AbortController().signal,
      vi.fn(),
      [{ seconds: 0, title: "Intro" }]
    )
    expect(fixtures.stream).toHaveBeenCalledTimes(4)
    const [, first, next] = fixtures.stream.mock.calls.map(
      (call) => call[1][0].content as string
    )
    for (const system of [first, next]) {
      expect(system).toContain("Write in conversational Roman Hinglish")
      expect(system).not.toContain("AI-generated")
    }
    expect(first).toContain('one section for each entry in "chapters"')
    expect(next).toContain("starts inside a section")
    expect(fixtures.stream.mock.calls[1][1][1].content).not.toContain("आज")
  })
  it("does not split a question and give a partial answer", async () => {
    fixtures.stream.mockRejectedValue(tooLong)
    await expect(summarize("What changed?")).rejects.toThrow("media.shorten")
    expect(fixtures.stream).toHaveBeenCalledOnce()
  })
})
