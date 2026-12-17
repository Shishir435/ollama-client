import { afterEach, describe, expect, it } from "vitest"
import { readYouTubeChapters } from "../youtube-chapters"

function watchData(videoId: string) {
  const track = (key: string, label: string) => ({
    key,
    value: {
      chapters: [
        {
          chapterRenderer: {
            timeRangeStartMillis: 0,
            title: { simpleText: label }
          }
        },
        {
          chapterRenderer: {
            timeRangeStartMillis: "93500",
            title: { runs: [{ text: "CPU " }, { text: "test" }] }
          }
        }
      ]
    }
  })
  const playerBar = {
    multiMarkersPlayerBarRenderer: {
      markersMap: [
        track("AUTO_CHAPTERS", "Automatic"),
        track("DESCRIPTION_CHAPTERS", "Introduction")
      ]
    }
  }
  const data = {
    currentVideoEndpoint: { watchEndpoint: { videoId } },
    playerOverlays: {
      playerOverlayRenderer: {
        decoratedPlayerBarRenderer: {
          decoratedPlayerBarRenderer: { playerBar }
        }
      }
    }
  }
  return `var ytInitialData = ${JSON.stringify(data)};`
}
describe("YouTube chapters", () => {
  afterEach(() => {
    document.head.innerHTML = ""
    document.body.innerHTML = ""
  })
  it("prefers creator markers from the refetched watch page over automatic and stale inline chapters", () => {
    document.head.innerHTML = `<script>${watchData("previous")}</script>`
    expect(readYouTubeChapters("current", false)).toEqual([])
    expect(readYouTubeChapters("current", true, watchData("current"))).toEqual([
      { seconds: 0, title: "Introduction" },
      { seconds: 93, title: "CPU test" }
    ])
  })
  it("uses chapter panel metadata while the Transcript tab is selected", () => {
    const contents = [
      {
        macroMarkersListItemRenderer: {
          title: { simpleText: "Battery" },
          timeDescription: { simpleText: "2:10" }
        }
      },
      {
        macroMarkersListItemRenderer: {
          title: { content: "Build times" },
          onTap: {
            watchEndpoint: { videoId: "current", startTimeSeconds: 211 }
          }
        }
      },
      {
        macroMarkersListItemRenderer: {
          title: { simpleText: "Unrelated" },
          onTap: { watchEndpoint: { videoId: "other", startTimeSeconds: 300 } }
        }
      }
    ]
    const data = {
      engagementPanels: [
        {
          engagementPanelSectionListRenderer: {
            content: { macroMarkersListRenderer: { contents } }
          }
        }
      ]
    }
    const html = `<script>window["ytInitialData"] = ${JSON.stringify(data)};</script>`
    expect(readYouTubeChapters("current", false, html)).toEqual([])
    expect(readYouTubeChapters("current", true, html)).toEqual([
      { seconds: 130, title: "Battery" },
      { seconds: 211, title: "Build times" }
    ])
  })
  it("reads only chapter rows in the current watch page", () => {
    document.body.innerHTML = `<ytd-watch-flexy video-id="current">
      <ytd-macro-markers-list-item-renderer><a href="https://www.youtube.com/watch?v=previous"></a><span id="title">Old</span><span id="time">0:00</span></ytd-macro-markers-list-item-renderer>
      <ytd-macro-markers-list-item-renderer><span id="title">Recap</span><span id="time">1:02:03</span></ytd-macro-markers-list-item-renderer>
    </ytd-watch-flexy>`
    expect(readYouTubeChapters("current", false)).toEqual([
      { seconds: 3723, title: "Recap" }
    ])
  })
  it("ignores timestamps elsewhere and isolated mentions in the description", () => {
    document.body.innerHTML = `<div id="description">1:24 My favorite moment</div><div id="comments">0:00 Intro\n1:01 Fake</div>`
    expect(readYouTubeChapters("current", true)).toEqual([])
  })
})
