import { isCourseraLecturePage } from "@/contents/page-platforms"
import { captionTrackText, lectureLine } from "./shared"

export const extractCourseraTranscript = (): string | null => {
  if (!isCourseraLecturePage(window.location.href)) return null
  const track = captionTrackText()
  if (track) return track
  const lines = Array.from(
    document.querySelectorAll(".rc-Phrase"),
    lectureLine
  ).filter(Boolean)
  return (
    lines.join(lines.some((line) => /^\d+:\d\d/.test(line)) ? "\n" : " ") ||
    null
  )
}
