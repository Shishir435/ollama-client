import { browser } from "@/lib/browser-api"
import { classifyTabAccess } from "@/lib/browser-tab-access"
import { stableTitle } from "@/lib/page-identity"
import { TAB_ACCESS_SETTING } from "@/lib/storage/content-policy-settings"
import { readSetting } from "@/lib/storage/setting-access"

/** Its message is the key of the text to show. */
export class VideoError extends Error {}

/** Move the video a tab plays, and bring that tab to the front. */
export async function seekInTab(tabId: number, url: string, seconds: number) {
  const [result] = await browser.scripting.executeScript({
    target: { tabId: tabId },
    args: [url, seconds],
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
  const tab = await browser.tabs.update(tabId, { active: true })
  if (tab?.windowId !== undefined)
    await browser.windows
      ?.update?.(tab.windowId, { focused: true })
      .catch(() => undefined)
}

/** The tab an answer was read from, if it still shows the same video. */
export async function seekPageVideo(
  page: { tabId: number; title: string },
  seconds: number
) {
  const tab = await browser.tabs.get(page.tabId).catch(() => undefined)
  if (!tab?.url) throw new VideoError("smart.jumpClosed")
  if (stableTitle(tab.title) !== stableTitle(page.title))
    throw new VideoError("media.tabChanged")
  if (
    tab.incognito ||
    !(await readSetting(TAB_ACCESS_SETTING)) ||
    (await classifyTabAccess(tab.url)) !== "ok"
  )
    throw new VideoError("smart.jumpDenied")
  await seekInTab(page.tabId, tab.url, seconds)
}
