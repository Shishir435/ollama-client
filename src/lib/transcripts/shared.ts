import { logger } from "@/lib/logger"

export const sleep = (delayMs: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, delayMs))

/** Waits for an element to appear in the DOM with retries. */
export const waitForElement = async (
  selector: string,
  maxAttempts = 10,
  delayMs = 500
): Promise<HTMLElement | null> => {
  for (let i = 0; i < maxAttempts; i++) {
    const element = document.querySelector<HTMLElement>(selector)
    if (element) {
      logger.debug(
        `Found element with selector "${selector}" after ${i + 1} attempts`,
        "TranscriptExtractor"
      )
      return element
    }
    await sleep(delayMs)
  }
  logger.debug(
    `Element "${selector}" not found after ${maxAttempts} attempts`,
    "TranscriptExtractor"
  )
  return null
}

export const normalizeTranscriptLine = (text: string): string =>
  text.replace(/\s+/g, " ").trim()

export const formatTranscriptTimestamp = (milliseconds: number): string => {
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000))
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60

  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`
  }

  return `${minutes}:${String(seconds).padStart(2, "0")}`
}

/** Seconds of a whole `m:ss` or `h:mm:ss`, or null for anything else. */
export const parseTranscriptTimestamp = (value: string): number | null => {
  const match = /^(?:(\d{1,3}):)?(\d{1,3}):([0-5]\d)$/.exec(value.trim())
  if (!match || (match[1] && Number(match[2]) > 59)) return null
  return Number(match[1] ?? 0) * 3600 + Number(match[2]) * 60 + Number(match[3])
}

export const normalizeTranscriptTimestamp = (text?: string | null): string => {
  const normalized = normalizeTranscriptLine(text || "")
  const match = normalized.match(/\b\d{1,2}:\d{2}(?::\d{2})?\b/)
  return match?.[0] ?? ""
}

export const withTranscriptTimestamp = (
  timestamp: string,
  text: string
): string => {
  const normalizedText = normalizeTranscriptLine(text)
  if (!normalizedText) return ""
  if (!timestamp || normalizedText.startsWith(timestamp)) return normalizedText
  return `${timestamp} ${normalizedText}`
}

/** Read already-loaded caption tracks without changing the player's language or mode. */
export const captionTrackText = (): string | null => {
  const tracks = Array.from(document.querySelector("video")?.textTracks ?? [])
    .filter((track) => track.kind === "captions" || track.kind === "subtitles")
    .sort((a, b) => Number(b.mode === "showing") - Number(a.mode === "showing"))
  for (const track of tracks) {
    const text = Array.from(track.cues ?? [])
      .map((cue) =>
        "text" in cue && typeof cue.text === "string"
          ? withTranscriptTimestamp(
              formatTranscriptTimestamp(cue.startTime * 1000),
              cue.text
            )
          : ""
      )
      .filter(Boolean)
      .join("\n")
    if (text) return text
  }
  return null
}

/** Lecture players may put the time on a parent row or beside the phrase. */
export const lectureLine = (phrase: Element) => {
  const timed = phrase.closest("[data-start-ms],[data-start-time],[data-start]")
  const ms = timed?.getAttribute("data-start-ms")
  const seconds =
    timed?.getAttribute("data-start-time") ?? timed?.getAttribute("data-start")
  const row =
    phrase.closest(
      '[data-purpose="transcript-cue"],.rc-Paragraph,button,[role="button"]'
    ) ?? phrase.parentElement
  const stamp = row?.querySelector(
    '[data-purpose="cue-time"],[data-purpose="cue-timestamp"],time,.timestamp,.rc-Timestamp'
  )
  const numeric = ms ?? seconds
  const time =
    numeric?.trim() && Number.isFinite(Number(numeric)) && Number(numeric) >= 0
      ? formatTranscriptTimestamp(Number(numeric) * (ms == null ? 1000 : 1))
      : normalizeTranscriptTimestamp(
          seconds ?? stamp?.textContent ?? row?.getAttribute("aria-label")
        )
  return withTranscriptTimestamp(time, phrase.textContent ?? "")
}
