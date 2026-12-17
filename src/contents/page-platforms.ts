import { isYouTubeVideoPage } from "@/lib/youtube-url"

export { isYouTubeVideoPage }

const lecture = (url: string, host: string, path: RegExp) => {
  try {
    const parsed = new URL(url)
    return (
      /^https?:$/.test(parsed.protocol) &&
      (parsed.hostname === host || parsed.hostname.endsWith(`.${host}`)) &&
      path.test(parsed.pathname)
    )
  } catch {
    return false
  }
}

export const isUdemyLecturePage = (url: string) =>
  lecture(url, "udemy.com", /\/course\/[^/]+\/learn\/lecture\/[^/]+/)

export const isCourseraLecturePage = (url: string) =>
  lecture(url, "coursera.org", /\/learn\/[^/]+\/lecture\/[^/]+/)

export const isVideoPage = (url: string) =>
  /^https?:/i.test(url) &&
  (isYouTubeVideoPage(url) ||
    isUdemyLecturePage(url) ||
    isCourseraLecturePage(url))
