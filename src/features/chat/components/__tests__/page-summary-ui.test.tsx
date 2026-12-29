import { fireEvent, render, screen } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  searches: true,
  openOptionsInTab: vi.fn(),
  seek: vi.fn(async () => undefined)
}))
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: object) =>
      values ? `${key} ${JSON.stringify(values)}` : key,
    i18n: { language: "en" }
  })
}))
vi.mock("@/features/chat/hooks/use-chat-context-switch", () => ({
  useChatContextSwitch: () => [mocks.searches]
}))
vi.mock("@/hooks/use-setting", () => ({
  useSetting: () => [10_000]
}))
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }))
vi.mock("../../lib/seek-video", () => ({
  VideoError: class extends Error {},
  seekPageVideo: mocks.seek
}))

import {
  answerVideo,
  passageStart,
  splitAnswerTimes
} from "../../lib/answer-times"
import { PageCutNotice } from "../chat-input/page-cut-notice"
import { PageLengthNote } from "../page-read"
import SummaryProgress from "../summary-progress"
import { VideoTime } from "../video-time-button"

const page = (content: string, fileId = "7") => ({
  id: `${fileId}:0`,
  title: "Talk",
  content,
  score: 1,
  fileId,
  type: "webpage" as const
})
const videoOf = (...ragSources: ReturnType<typeof page>[]) =>
  answerVideo({ ragSources })

describe("times in an answer", () => {
  it("splits bracketed times from the text and leaves clock times alone", () => {
    expect(
      splitAnswerTimes("[1:05] Starts at 10:30 [2:00 - 1:02:03] end").map(
        ({ text, seconds }) => [text, seconds]
      )
    ).toEqual([
      ["1:05", 65],
      [" Starts at 10:30 ", undefined],
      ["2:00", 120],
      [" - ", undefined],
      ["1:02:03", 3723],
      [" end", undefined]
    ])
  })

  it("belong to a video only when the answer had one transcript", () => {
    const video = page("0:30 spoken words")
    expect(videoOf(video, page("An article", "8"))).toEqual({
      tabId: 7,
      title: "Talk"
    })
    expect(videoOf(page("An article"))).toBeUndefined()
    expect(videoOf(video, page("1:00 other", "8"))).toBeUndefined()
    expect(answerVideo(undefined)).toBeUndefined()
    expect(passageStart("… 1:30 spoken")).toBe(90)
    expect(passageStart("An article")).toBeUndefined()
    expect(passageStart("end of a line\n20:19 Llama\n20:50 more")).toBe(1189)
    expect(passageStart("A plan\n9:00 Doors\nThen lunch")).toBeUndefined()
  })

  it("play the video from there", () => {
    render(
      <VideoTime video={{ tabId: 7, title: "Talk" }} seconds={65} text="1:05" />
    )
    fireEvent.click(screen.getByText("1:05"))
    expect(mocks.seek).toHaveBeenCalledWith({ tabId: 7, title: "Talk" }, 65)
  })
})

describe("summary progress", () => {
  const show = (done: number, busy: boolean, failed = false) =>
    render(
      <SummaryProgress
        progress={{ done, parts: 6, range: "10:00–18:30" }}
        busy={busy}
        failed={failed}
      />
    ).container.textContent

  it("counts parts, then says where a stopped summary ended", () => {
    expect(show(2, true)).toContain(
      'chat.page_summary.reading {"part":3,"parts":6}10:00–18:30'
    )
    expect(screen.getByRole("progressbar")).toHaveAttribute(
      "aria-valuenow",
      "2"
    )
    expect(show(6, true)).toContain("chat.page_summary.finishing")
    expect(show(2, false)).toBe(
      'chat.page_summary.stopped {"done":2,"parts":6}'
    )
    expect(show(6, false)).toBe("")
    expect(show(2, false, true)).toBe("")
  })

  it("names the parts nothing was written for", () => {
    const { container } = render(
      <SummaryProgress
        progress={{ done: 6, parts: 6, missed: [2, 5] }}
        busy={false}
        failed={false}
      />
    )
    expect(container.textContent).toBe(
      'chat.page_summary.missed {"list":"2, 5","parts":6}'
    )
  })
})

describe("before a message is sent", () => {
  beforeEach(() => {
    mocks.searches = true
  })
  const long = "word ".repeat(6000)
  const notice = (draft: string, page = long) =>
    render(<PageCutNotice pages={[page]} draft={draft} />).container.textContent

  it("names the length of a long page only", () => {
    render(<PageLengthNote text={long} />)
    expect(screen.getByText('tabs.read.words {"number":"6,000"}')).toBeVisible()
    expect(
      render(<PageLengthNote text="Short." />).container
    ).toBeEmptyDOMElement()
  })

  it("warns when text will be cut, and only then", () => {
    expect(notice("Who wrote it?")).toBe("")
    mocks.searches = false
    expect(notice("Who wrote it?")).toContain('{"percent":33}')
    expect(notice("Summarize this page")).toBe("")
    expect(notice("Who wrote it?", "Short.")).toBe("")
  })
})
