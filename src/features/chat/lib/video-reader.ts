import { isVideoPage } from "@/contents/page-platforms"
import { chatSessionStore } from "@/features/sessions/stores/chat-session-store"
import { useWorkspaceStore } from "@/features/workspaces/store"
import { anySignal } from "@/lib/any-signal"
import { browser } from "@/lib/browser-api"
import { isAppError } from "@/lib/error-utils"
import { readVideoNotesPrompt } from "@/lib/storage/video-notes-prompt"
import { tabReadIssueMessageKey } from "@/lib/tab-read-issue"
import { requestPageContentWithRecovery } from "@/lib/tools/internal/tab-utils"
import type { VideoChapter } from "@/lib/transcripts/youtube-chapters"
import { streamDirect } from "./direct-stream"
import { summaryPageIssue } from "./summary-page"
import {
  createVideoPrompt,
  parseTranscript,
  type Cue
} from "./video-transcript"

export type VideoSource = { id: number; url: string; title: string }
type VideoContext = VideoSource & {
  sessionId: string | null
  workspaceId: string
  localOnly: boolean
}
export class VideoError extends Error {}

const READ_TIMEOUT_MS = 30_000

/** Bind every operation to the exact tab and chat that opened the sheet. */
async function checkSource(source: VideoContext) {
  const { id, url, sessionId, workspaceId, localOnly } = source
  const tab = await browser.tabs.get(id).catch(() => undefined)
  if (!tab || tab.incognito || !isVideoPage(url))
    throw new VideoError("smart.readError")
  if (tab.url !== url) throw new VideoError("media.tabChanged")
  const issue = await summaryPageIssue(sessionId, url)
  if (issue) throw new VideoError(issue)
  const { active, catalog } = useWorkspaceStore.getState()
  if (
    chatSessionStore.getState().currentSessionId !== sessionId ||
    active !== workspaceId ||
    (catalog.items.find((item) => item.id === active)?.localOnly ?? false) !==
      localOnly
  )
    throw new VideoError("smart.readError")
}

export async function readVideo(source: VideoContext, signal: AbortSignal) {
  await checkSource(source)
  signal.throwIfAborted()
  const timeout = new AbortController()
  const timer = setTimeout(() => timeout.abort(), READ_TIMEOUT_MS)
  const timedOut = new VideoError(tabReadIssueMessageKey("transcript_failed"))
  let response: Awaited<ReturnType<typeof requestPageContentWithRecovery>>
  try {
    response = await Promise.race([
      requestPageContentWithRecovery(source.id, "name", {
        transcriptOnly: true,
        expectedUrl: source.url,
        signal: anySignal([signal, timeout.signal])
      }),
      new Promise<never>((_, reject) =>
        timeout.signal.addEventListener("abort", () => reject(timedOut))
      )
    ])
  } catch (error) {
    if (timeout.signal.aborted && !signal.aborted) throw timedOut
    throw error
  } finally {
    clearTimeout(timer)
  }
  signal.throwIfAborted()
  await checkSource(source)
  if (!response.success || !response.transcript)
    throw new VideoError(
      tabReadIssueMessageKey(response.issue ?? "transcript_failed")
    )
  return {
    cues: parseTranscript(response.transcript),
    chapters: response.chapters ?? []
  }
}

export async function seekVideo(source: VideoContext, seconds: number) {
  await checkSource(source)
  const [result] = await browser.scripting.executeScript({
    target: { tabId: source.id },
    args: [source.url, seconds],
    func: (url: string, time: number) => {
      if (location.href !== url || !Number.isFinite(time) || time < 0)
        return "failed"
      if (document.querySelector(".html5-video-player.ad-showing")) return "ad"
      const videos = Array.from(document.querySelectorAll("video"))
      const video =
        document.querySelector<HTMLVideoElement>(
          "video.html5-main-video, .html5-video-player:not(.ad-showing) video"
        ) ??
        videos.find((v) => !v.paused) ??
        videos.find((v) => v.clientWidth > 0) ??
        videos[0]
      if (!video || time > video.duration) return "failed"
      video.currentTime = time
      return "ok"
    }
  })
  if (result?.result === "ad") throw new VideoError("media.adPlaying")
  if (result?.result !== "ok") throw new VideoError("media.seekError")
  const tab = await browser.tabs.update(source.id, { active: true })
  if (tab?.windowId !== undefined)
    await browser.windows
      ?.update?.(tab.windowId, { focused: true })
      .catch(() => undefined)
}

/** A long lecture can exceed the model window. Split summaries at cue
 * boundaries only when packing rejected the request before any text was sent. */
export async function generateNotes(
  source: VideoContext,
  target: Parameters<typeof streamDirect>[0],
  cues: Cue[],
  question: string,
  signal: AbortSignal,
  update: (answer: string) => void,
  chapters: VideoChapter[] = []
) {
  // Read once per request, including when a long summary is split.
  signal.throwIfAborted()
  const summaryPrompt = question
    ? undefined
    : await readVideoNotesPrompt().catch(() => undefined)
  const promptFor = createVideoPrompt(cues, question, chapters, summaryPrompt)
  let answer = ""
  async function section(part: Cue[], depth: number) {
    signal.throwIfAborted()
    await checkSource(source)
    const prefix = answer ? answer + "\n\n" : ""
    let received = false
    try {
      await streamDirect(
        target,
        promptFor(part),
        signal,
        (delta) => {
          if (!received) answer = prefix
          received = true
          answer += delta
          update(answer)
        },
        source.localOnly
      )
      signal.throwIfAborted()
      if (!received) throw new VideoError("smart.sendError")
    } catch (error) {
      if (
        received ||
        !isAppError(error) ||
        error.code !== "OLC-CONTEXT-TOO-LARGE"
      )
        throw error
      if (question || part.length < 2 || depth >= 5)
        throw new VideoError("media.shorten")
      const split = Math.ceil(part.length / 2)
      await section(part.slice(0, split), depth + 1)
      await section(part.slice(split), depth + 1)
    }
  }
  await section(cues, 0)
  return answer
}
