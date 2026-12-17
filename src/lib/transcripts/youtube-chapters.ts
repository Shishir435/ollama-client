import { getYouTubeVideoId } from "@/lib/youtube-url"
import { normalizeTranscriptLine } from "./shared"

export type VideoChapter = { seconds: number; title: string }

export const extractBalancedJson = (
  source: string,
  startIndex: number
): string | null => {
  let depth = 0
  let inString = false
  let escapeNext = false

  for (let i = startIndex; i < source.length; i++) {
    const char = source[i]

    if (escapeNext) {
      escapeNext = false
      continue
    }

    if (char === "\\") {
      escapeNext = true
      continue
    }

    if (char === '"') {
      inString = !inString
      continue
    }

    if (inString) continue

    if (char === "{") {
      depth++
    } else if (char === "}") {
      depth--
      if (depth === 0) return source.slice(startIndex, i + 1)
    }
  }

  return null
}

type ChapterText = {
  simpleText?: string
  runs?: Array<{ text?: string }>
  content?: string
}
const chapterText = (value?: ChapterText) =>
  normalizeTranscriptLine(
    value?.simpleText ??
      value?.content ??
      value?.runs?.map((run) => run.text).join("") ??
      ""
  )

type ChapterPanel = {
  engagementPanelSectionListRenderer?: {
    content?: {
      macroMarkersListRenderer?: {
        contents?: Array<{
          macroMarkersListItemRenderer?: {
            title?: ChapterText
            timeDescription?: ChapterText
            onTap?: {
              watchEndpoint?: { videoId?: string; startTimeSeconds?: number }
            }
          }
        }>
      }
    }
  }
}

type Marker = {
  chapterRenderer?: {
    timeRangeStartMillis?: number | string
    title?: ChapterText
  }
}
type InitialData = {
  engagementPanels?: ChapterPanel[]
  currentVideoEndpoint?: { watchEndpoint?: { videoId?: string } }
  playerOverlays?: {
    playerOverlayRenderer?: {
      decoratedPlayerBarRenderer?: {
        decoratedPlayerBarRenderer?: {
          playerBar?: {
            multiMarkersPlayerBarRenderer?: {
              markersMap?: Array<{
                key: string
                value?: { chapters?: Marker[] }
              }>
            }
          }
        }
      }
    }
  }
}

const chaptersFromData = (
  source: string,
  videoId: string,
  verified: boolean
) => {
  const match =
    /(?:\bytInitialData|window\[['"]ytInitialData['"]\])\s*=\s*\{/.exec(source)
  if (!match) return []
  const json = extractBalancedJson(source, match.index + match[0].length - 1)
  if (!json) return []
  try {
    const data = JSON.parse(json) as InitialData
    const owner = data.currentVideoEndpoint?.watchEndpoint?.videoId
    if (owner ? owner !== videoId : !verified) return []
    const markers =
      data.playerOverlays?.playerOverlayRenderer?.decoratedPlayerBarRenderer
        ?.decoratedPlayerBarRenderer?.playerBar?.multiMarkersPlayerBarRenderer
        ?.markersMap
    const track =
      markers?.find(
        (entry) =>
          entry.key === "DESCRIPTION_CHAPTERS" && entry.value?.chapters?.length
      ) ?? markers?.find((entry) => entry.value?.chapters?.length)
    const chapters = (track?.value?.chapters ?? []).flatMap(
      ({ chapterRenderer: row }) => {
        const title = chapterText(row?.title)
        const seconds = Math.floor(Number(row?.timeRangeStartMillis) / 1000)
        return title && Number.isSafeInteger(seconds) && seconds >= 0
          ? [{ seconds, title }]
          : []
      }
    )
    if (chapters.length) return chapters

    // The Chapters tab can be unmounted while Transcript is selected.
    for (const panel of data.engagementPanels ?? []) {
      const items =
        panel.engagementPanelSectionListRenderer?.content
          ?.macroMarkersListRenderer?.contents
      if (!items) continue
      const rows = items.flatMap(({ macroMarkersListItemRenderer: row }) => {
        const endpoint = row?.onTap?.watchEndpoint
        if (endpoint?.videoId && endpoint.videoId !== videoId) return []
        const title = chapterText(row?.title)
        const seconds =
          endpoint?.startTimeSeconds ?? time(chapterText(row?.timeDescription))
        return title &&
          seconds !== null &&
          Number.isSafeInteger(seconds) &&
          seconds >= 0
          ? [{ seconds, title }]
          : []
      })
      if (rows.length) return rows
    }
    return []
  } catch {
    return []
  }
}

const time = (label: string) => {
  const parts = label.trim().split(":")
  if (!/^(?:\d+:)?\d{1,2}:[0-5]\d$/.test(label.trim())) return null
  return parts.reduce((sum, value) => sum * 60 + Number(value), 0)
}

const chaptersFromPanel = (root: Element, videoId: string) =>
  Array.from(
    root.querySelectorAll(
      "ytd-macro-markers-list-item-renderer, ytd-macro-markers-list-item-renderer-v2"
    )
  ).flatMap((row) => {
    const anchor = row.querySelector<HTMLAnchorElement>("a[href]")
    const id = anchor && getYouTubeVideoId(anchor.href)
    if (id && id !== videoId) return []
    const title = normalizeTranscriptLine(
      row.querySelector("#title, #chapter-title, .macro-markers")
        ?.textContent ?? ""
    )
    const seconds = time(
      row.querySelector("#time, #time-description, .time")?.textContent ?? ""
    )
    return title && seconds !== null ? [{ seconds, title }] : []
  })

/** Only a chronological list starting at zero counts as chapters. A link
 * to a moment in the middle of the description is not a chapter list. */
const descriptionChapters = (root: Element) => {
  const description = root.querySelector<HTMLElement>(
    "#description-inline-expander, #description, ytd-text-inline-expander"
  )
  if (!description) return []
  const list: VideoChapter[] = []
  for (const line of (
    description.innerText ||
    description.textContent ||
    ""
  ).split("\n")) {
    const match =
      /^\s*(?:[-*•]\s*)?\[?((?:\d+:)?\d{1,2}:\d{2})\]?\s*[-–—:|.)]?\s+(.+)$/u.exec(
        line
      )
    if (!match) continue
    const seconds = time(match[1])
    if (
      seconds !== null &&
      seconds > (list.at(-1)?.seconds ?? -1) &&
      (list.length || seconds === 0)
    )
      list.push({ seconds, title: match[2].trim() })
  }
  return list.length >= 2 ? list : []
}

export function readYouTubeChapters(
  videoId: string,
  verified: boolean,
  watchPage?: string
): VideoChapter[] {
  /**
   * Reuse the current watch response after SPA navigation. Inline scripts
   * can still describe the video that loaded the original document.
   */
  let chapters: VideoChapter[] = []
  if (watchPage) chapters = chaptersFromData(watchPage, videoId, verified)
  if (!chapters.length) {
    for (const script of document.scripts) {
      chapters = chaptersFromData(
        script.textContent ?? "",
        videoId,
        verified && !watchPage
      )
      if (chapters.length) break
    }
  }
  if (!chapters.length) {
    const pages = Array.from(
      document.querySelectorAll(
        "ytd-watch-flexy[video-id], ytd-watch-grid[video-id]"
      )
    )
    const root =
      pages.find(
        (page) =>
          page.getAttribute("video-id") === videoId && !page.closest("[hidden]")
      ) ?? (!pages.length && verified && !watchPage ? document.body : null)
    if (root) {
      chapters = chaptersFromPanel(root, videoId)
      const description = descriptionChapters(root)
      if (description.length > chapters.length) chapters = description
    }
  }
  return Array.from(
    new Map(chapters.map((chapter) => [chapter.seconds, chapter])).values()
  ).sort((a, b) => a.seconds - b.seconds)
}
