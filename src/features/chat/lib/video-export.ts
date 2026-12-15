import { sanitizeMarkdownForExport } from "@/lib/exporters/markdown-exporter"
import { getYouTubeVideoId } from "@/lib/youtube-url"
import { parseTime, stamp, type VideoNote } from "./video-transcript"

const cleanTitle = (title: string) =>
  title
    .replace(/^\(\d+\)\s*/, "")
    .replace(/\s+[-–—|]\s+(YouTube|Coursera|Udemy)\s*$/i, "")

export function notesFilename(title: string) {
  const clean = cleanTitle(title)
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/[\p{Cc}\s]+/gu, " ")
    .replace(/^[. ]+/, "")
    .trim()
  let name = ""
  const encoder = new TextEncoder()
  for (const character of clean) {
    if (encoder.encode(name + character).length > 200) break
    name += character
  }
  return name ? name.trimEnd() + " - notes.md" : "video-notes.md"
}

export function exportNotes(
  title: string,
  url: string,
  notes: VideoNote[],
  chapterLabel: string
) {
  const source = new URL(url)
  const id = getYouTubeVideoId(url)
  const clean = id
    ? "https://www.youtube.com/watch?v=" + encodeURIComponent(id)
    : source.origin + source.pathname
  const escape = (text: string) =>
    text.replace(/\s+/g, " ").replace(/[\\`*_<>[\]#|!]/g, "\\$&")
  const link = (seconds: number) => clean + "&t=" + seconds + "s"
  const time = (seconds: number) =>
    id ? `[${stamp(seconds)}](${link(seconds)})` : stamp(seconds)
  return [
    `# ${escape(cleanTitle(title)) || escape(title)}`,
    clean,
    ...notes.map((note) => {
      const body = sanitizeMarkdownForExport(note.answer, {
        timestampUrl: (timestamp) => {
          const seconds = parseTime(timestamp)
          return id && seconds !== null && note.times.has(seconds)
            ? link(seconds)
            : undefined
        }
      })
      const start = note.times.values().next().value
      const heading = `## ${start === undefined ? "" : time(start) + " · "}${escape(note.title)}`
      const outline = note.chapters
        ?.map(
          (chapter) => `- ${time(chapter.seconds)} ${escape(chapter.title)}`
        )
        .join("\n")
      return [
        heading,
        body,
        outline && `### ${escape(chapterLabel)}\n\n${outline}`
      ]
        .filter(Boolean)
        .join("\n\n")
    })
  ].join("\n\n")
}
