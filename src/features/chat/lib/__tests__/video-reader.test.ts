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
vi.mock("../temporary-chat", () => ({ streamTemporary: fixtures.stream }))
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
    "en",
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
      signal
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
        "en",
        new AbortController().signal,
        vi.fn()
      )
    ).rejects.toThrow()
    expect(fixtures.stream).not.toHaveBeenCalled()
  })
  it("splits long summaries at cue boundaries and preserves local-only policy", async () => {
    fixtures.stream
      .mockRejectedValueOnce(tooLong)
      .mockImplementation(
        async (_target, messages, _pages, _signal, update) => {
          update(messages[1].content.includes("Intro") ? "Opening" : "Closing")
        }
      )
    await expect(summarize()).resolves.toEqual("Opening\n\nClosing")
    expect(fixtures.stream).toHaveBeenCalledTimes(3)
    expect(fixtures.stream.mock.calls[1][1][1].content).not.toContain("End")
    expect(fixtures.stream.mock.calls[2][1][1].content).not.toContain("Intro")
    for (const call of fixtures.stream.mock.calls) expect(call[5]).toBe(true)
  })
  it("does not split a question and give a partial answer", async () => {
    fixtures.stream.mockRejectedValue(tooLong)
    await expect(summarize("What changed?")).rejects.toThrow("media.shorten")
    expect(fixtures.stream).toHaveBeenCalledOnce()
  })
})
