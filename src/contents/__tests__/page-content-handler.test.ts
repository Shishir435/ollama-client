import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  extractContentWithLoading: vi.fn(),
  extractReadableContent: vi.fn(),
  harvestPage: vi.fn(),
  shownText: vi.fn(),
  otherPageLinks: vi.fn(),
  getTranscript: vi.fn(),
  getYouTubeTranscriptIssue: vi.fn(),
  getYouTubeVideoId: vi.fn(),
  isExcludedUrl: vi.fn(),
  isUdemyLecturePage: vi.fn(),
  isYouTubeVideoPage: vi.fn(),
  readSetting: vi.fn(),
  resolveActiveConfig: vi.fn(),
  resolvePageTitle: vi.fn()
}))

vi.mock("@/lib/content-extractor", () => ({
  detectPagePatterns: () => [],
  extractContentWithLoading: mocks.extractContentWithLoading
}))

vi.mock("../page-harvest", () => ({ harvestPage: mocks.harvestPage }))

vi.mock("@/lib/storage/setting-access", () => ({
  readSetting: mocks.readSetting
}))

vi.mock("@/lib/transcript-extractor", () => ({
  getTranscript: mocks.getTranscript
}))

vi.mock("@/lib/transcripts/youtube", () => ({
  getYouTubeTranscriptIssue: mocks.getYouTubeTranscriptIssue
}))

vi.mock("@/lib/youtube-url", () => ({
  getYouTubeVideoId: mocks.getYouTubeVideoId
}))

vi.mock("../content-config", () => ({
  resolveActiveConfig: mocks.resolveActiveConfig
}))

vi.mock("../content-extraction", () => ({
  extractReadableContent: mocks.extractReadableContent,
  otherPageLinks: mocks.otherPageLinks,
  shownText: mocks.shownText,
  resolvePageTitle: mocks.resolvePageTitle
}))

vi.mock("../page-platforms", () => ({
  isVideoPage: () => true,
  isUdemyLecturePage: mocks.isUdemyLecturePage,
  isYouTubeVideoPage: mocks.isYouTubeVideoPage
}))

vi.mock("../url-filter", () => ({
  isExcludedUrl: mocks.isExcludedUrl
}))

import { handleGetPageContent } from "../page-content-handler"

const extractionConfig = {
  contentScraper: "auto",
  enabled: true,
  maxWaitTime: 1000,
  scrollDepth: 0.8,
  scrollStrategy: "incremental"
}

beforeEach(() => {
  vi.clearAllMocks()
  document.head.innerHTML = ""
  document.body.innerHTML = ""
  document.title = "Page title"
  window.history.replaceState({}, "", "/article")
  mocks.readSetting.mockResolvedValue(true)
  mocks.isExcludedUrl.mockResolvedValue(false)
  mocks.isYouTubeVideoPage.mockReturnValue(false)
  mocks.isUdemyLecturePage.mockReturnValue(false)
  mocks.resolveActiveConfig.mockResolvedValue({
    effectiveConfig: extractionConfig,
    hasSiteOverride: false
  })
  mocks.extractContentWithLoading.mockResolvedValue({
    metrics: { duration: 12, scrollSteps: 2 }
  })
  mocks.extractReadableContent.mockReturnValue({
    pageTitle: "Extracted title",
    readableText: "Useful article text. ".repeat(8),
    selectedExtractor: "defuddle",
    selectedReason: "defuddle-markdown"
  })
  /** Not what an earlier test scrolled through on the same address. */
  mocks.shownText.mockReturnValue("Nothing any test has scrolled through.")
  mocks.resolvePageTitle.mockReturnValue("Resolved title")
  mocks.getTranscript.mockResolvedValue(null)
  mocks.getYouTubeVideoId.mockReturnValue(null)
})

describe("handleGetPageContent", () => {
  it("never substitutes page content or another lecture for a caption-only request", async () => {
    const send = vi.fn()
    await handleGetPageContent(send, location.href)
    expect(send).toHaveBeenCalledWith({
      success: false,
      issue: "transcript_failed"
    })
    mocks.getTranscript.mockImplementationOnce(async () => {
      window.history.replaceState({}, "", "/next")
      return "0:00 changed"
    })
    await handleGetPageContent(send, location.href)
    expect(send).toHaveBeenLastCalledWith({
      success: false,
      issue: "transcript_failed"
    })
    expect(mocks.extractReadableContent).not.toHaveBeenCalled()
  })

  it("fails closed before extraction when tab access is disabled", async () => {
    mocks.readSetting.mockResolvedValueOnce(false)
    const sendResponse = vi.fn()

    await handleGetPageContent(sendResponse)

    expect(sendResponse).toHaveBeenCalledWith({
      success: false,
      reason: "disabled",
      html: "Tab access is disabled by the user.",
      title: "Page title"
    })
    expect(mocks.resolveActiveConfig).not.toHaveBeenCalled()
    expect(mocks.extractReadableContent).not.toHaveBeenCalled()
  })

  it("rejects an excluded URL before resolving extraction config", async () => {
    mocks.isExcludedUrl.mockResolvedValueOnce(true)
    const sendResponse = vi.fn()

    await handleGetPageContent(sendResponse)

    expect(sendResponse).toHaveBeenCalledWith({
      success: false,
      reason: "excluded",
      html: "This page is excluded by your settings.",
      title: "Page title"
    })
    expect(mocks.resolveActiveConfig).not.toHaveBeenCalled()
  })

  it("returns canonical YouTube metadata and transcript without scraping the page", async () => {
    mocks.isYouTubeVideoPage.mockReturnValueOnce(true)
    mocks.getYouTubeVideoId.mockReturnValueOnce("video-123")
    mocks.getTranscript.mockResolvedValueOnce("First line\nSecond line")
    document.body.innerHTML = `
      <div id="channel-name"><a> Test Channel </a></div>
      <div id="top-level-buttons-computed">
        <button aria-label="1,234 likes"></button>
        <button aria-label="5 dislikes"></button>
      </div>
    `
    const sendResponse = vi.fn()

    await handleGetPageContent(sendResponse)

    expect(sendResponse).toHaveBeenCalledOnce()
    const response = sendResponse.mock.calls[0]?.[0] as {
      html: string
      title: string
    }
    expect(response.title).toBe("Resolved title")
    expect(response.html).toContain(
      "Video URL: https://www.youtube.com/watch?v=video-123"
    )
    expect(response.html).toContain("Channel: Test Channel")
    expect(response.html).toContain("Likes: 1,234 likes")
    expect(response.html).toContain("First line\nSecond line")
    expect(mocks.extractContentWithLoading).not.toHaveBeenCalled()
    expect(mocks.extractReadableContent).not.toHaveBeenCalled()
  })

  it("puts a video's links before its transcript when they are asked for", async () => {
    mocks.isYouTubeVideoPage.mockReturnValue(true)
    mocks.getTranscript.mockResolvedValue("Spoken words")
    mocks.otherPageLinks.mockReturnValue(
      "Other links on this page:\n- Shop <https://shop.example/>"
    )
    const sendResponse = vi.fn()
    await handleGetPageContent(sendResponse, undefined, true, true)
    expect(sendResponse.mock.calls[0]?.[0].html).toMatch(
      /shop\.example[\s\S]*Transcript:\s+Spoken words$/
    )
    mocks.isYouTubeVideoPage.mockReturnValue(false)
  })

  it("says a YouTube video has no captions, to the model and to the user", async () => {
    mocks.isYouTubeVideoPage.mockReturnValueOnce(true)
    mocks.getYouTubeVideoId.mockReturnValueOnce("video-404")
    mocks.getYouTubeTranscriptIssue.mockReturnValueOnce("no_captions")
    const sendResponse = vi.fn()

    await handleGetPageContent(sendResponse)

    const response = sendResponse.mock.calls[0]?.[0] as {
      html: string
      issue?: string
    }
    expect(response.html).toContain("it has no captions")
    expect(response.html).toContain("Transcript:")
    expect(response.issue).toBe("transcript_no_captions")
    expect(mocks.extractReadableContent).not.toHaveBeenCalled()
  })

  it("says a live YouTube stream has no transcript yet", async () => {
    mocks.isYouTubeVideoPage.mockReturnValueOnce(true)
    mocks.getYouTubeVideoId.mockReturnValueOnce("video-live")
    mocks.getYouTubeTranscriptIssue.mockReturnValueOnce("live")
    const sendResponse = vi.fn()

    await handleGetPageContent(sendResponse)

    const response = sendResponse.mock.calls[0]?.[0] as {
      html: string
      issue?: string
    }
    expect(response.html).toContain("live stream that is still on air")
    expect(response.issue).toBe("transcript_live")
  })

  it("does not claim a video has no captions when the transcript merely failed to load", async () => {
    mocks.isYouTubeVideoPage.mockReturnValueOnce(true)
    mocks.getYouTubeVideoId.mockReturnValueOnce("video-500")
    mocks.getYouTubeTranscriptIssue.mockReturnValueOnce("failed")
    const sendResponse = vi.fn()

    await handleGetPageContent(sendResponse)

    const response = sendResponse.mock.calls[0]?.[0] as {
      html: string
      issue?: string
    }
    expect(response.html).toContain("could not be loaded")
    expect(response.html).not.toContain("no captions")
    expect(response.issue).toBe("transcript_failed")
  })

  it("leaves no issue on a video whose transcript was found", async () => {
    mocks.isYouTubeVideoPage.mockReturnValueOnce(true)
    mocks.getYouTubeVideoId.mockReturnValueOnce("video-ok")
    mocks.getTranscript.mockResolvedValueOnce("Hello there")
    const sendResponse = vi.fn()

    await handleGetPageContent(sendResponse)

    expect(sendResponse.mock.calls[0]?.[0]).not.toHaveProperty("issue")
  })

  it("reports a PDF viewer document so the caller reads the file", async () => {
    Object.defineProperty(document, "contentType", {
      value: "application/pdf",
      configurable: true
    })
    try {
      const sendResponse = vi.fn()

      await handleGetPageContent(sendResponse)

      expect(sendResponse).toHaveBeenCalledWith(
        expect.objectContaining({ success: false, reason: "pdf" })
      )
      expect(mocks.extractContentWithLoading).not.toHaveBeenCalled()
    } finally {
      Reflect.deleteProperty(document, "contentType")
    }
  })

  it("returns a Udemy transcript without regular page extraction", async () => {
    mocks.isUdemyLecturePage.mockReturnValueOnce(true)
    mocks.getTranscript.mockResolvedValueOnce("Lecture transcript")
    const sendResponse = vi.fn()

    await handleGetPageContent(sendResponse)

    expect(sendResponse).toHaveBeenCalledWith(
      expect.objectContaining({
        html: "Lecture transcript",
        title: "Resolved title"
      })
    )
    expect(mocks.extractContentWithLoading).not.toHaveBeenCalled()
    expect(mocks.extractReadableContent).not.toHaveBeenCalled()
  })

  it("falls back to page extraction when a Udemy transcript is missing", async () => {
    mocks.isUdemyLecturePage.mockReturnValueOnce(true)
    const sendResponse = vi.fn()

    await handleGetPageContent(sendResponse)

    expect(mocks.extractContentWithLoading).toHaveBeenCalled()
    expect(mocks.extractReadableContent).toHaveBeenCalled()
    expect(sendResponse).toHaveBeenCalledWith(
      expect.objectContaining({ success: true })
    )
  })

  it("reads a page as it stands when an earlier read scrolled it", async () => {
    const sendResponse = vi.fn()

    await handleGetPageContent(sendResponse, undefined, true)

    expect(mocks.extractContentWithLoading).not.toHaveBeenCalled()
    expect(sendResponse).toHaveBeenCalledWith(
      expect.objectContaining({ success: true })
    )
  })

  it("skips enhanced extraction when it is disabled by configuration", async () => {
    mocks.resolveActiveConfig.mockResolvedValueOnce({
      effectiveConfig: { ...extractionConfig, enabled: false },
      hasSiteOverride: true
    })
    const sendResponse = vi.fn()

    await handleGetPageContent(sendResponse)

    expect(mocks.extractContentWithLoading).not.toHaveBeenCalled()
    expect(mocks.extractReadableContent).toHaveBeenCalledWith(
      document,
      "auto",
      "shortened",
      undefined,
      undefined
    )
    expect(sendResponse).toHaveBeenCalledWith(
      expect.objectContaining({ success: true })
    )
  })

  it("puts the page's other links last, and only when every link is asked for", async () => {
    mocks.otherPageLinks.mockReturnValue("Other links on this page:\n- Menu")
    const read = async (allLinks: boolean) => {
      const sendResponse = vi.fn()
      await handleGetPageContent(sendResponse, undefined, true, allLinks)
      return sendResponse.mock.calls[0]?.[0].html as string
    }

    expect(await read(false)).not.toContain("Other links")
    expect(mocks.otherPageLinks).not.toHaveBeenCalled()
    expect(await read(true)).toMatch(
      /text\. \n\nOther links on this page:\n- Menu$/
    )
    expect(mocks.extractReadableContent).toHaveBeenLastCalledWith(
      document,
      "auto",
      "all",
      undefined,
      undefined
    )
  })

  it("keeps the user's choice of the whole page until the page is left", async () => {
    const choice = async (wholePage?: boolean) => {
      await handleGetPageContent(vi.fn(), undefined, true, false, wholePage)
      return mocks.extractReadableContent.mock.lastCall?.[3]
    }
    window.history.replaceState({}, "", "/chosen")
    expect(await choice()).toBeUndefined()
    expect(await choice(true)).toBe(true)
    window.history.replaceState({}, "", "/chosen#details")
    expect(await choice()).toBe(true)
    window.history.replaceState({}, "", "/another")
    expect(await choice()).toBeUndefined()
    window.history.replaceState({}, "", "/chosen")
    expect(await choice(false)).toBe(false)
  })

  it("says how much of the page was read, unless all of its text was used instead", async () => {
    const read = { percent: 62, whole: false }
    const readable = {
      pageTitle: "",
      selectedExtractor: "defuddle",
      selectedReason: "defuddle-html",
      read
    }
    const answer = async (readableText: string) => {
      mocks.extractReadableContent.mockReturnValueOnce({
        ...readable,
        readableText
      })
      const sendResponse = vi.fn()
      await handleGetPageContent(sendResponse)
      return sendResponse.mock.calls[0]?.[0]
    }
    expect((await answer("Article text. ".repeat(10))).read).toEqual(read)
    document.body.innerHTML = "<p>Status: Pending review</p>"
    expect(await answer("Status")).not.toHaveProperty("read")
  })

  describe("a page that is read as it is scrolled", () => {
    const row = (from: number) =>
      Array.from({ length: 4 }, (_, i) => `row number ${from + i} here`)
    const position = { top: 900 }
    const read = async (...args: unknown[]) => {
      const send = vi.fn()
      await handleGetPageContent(
        send,
        ...(args as [undefined, boolean?, boolean?, boolean?, boolean?])
      )
      return {
        response: send.mock.calls[0]?.[0],
        shown: mocks.extractReadableContent.mock.lastCall?.[4]
      }
    }

    beforeEach(() => {
      mocks.resolveActiveConfig.mockResolvedValue({
        effectiveConfig: { ...extractionConfig, scrollStrategy: "smart" },
        hasSiteOverride: false
      })
      mocks.harvestPage.mockResolvedValue({
        shown: [...row(1), ...row(5)].join("\n"),
        more: true,
        steps: 3,
        position
      })
      mocks.shownText.mockReturnValue(row(5).join("\n"))
      mocks.extractReadableContent.mockReturnValue({
        readableText: "Useful article text. ".repeat(8),
        read: { percent: 100, whole: true }
      })
    })

    it("hands on all it met on the way, and says the page goes on", async () => {
      const { response, shown } = await read()
      expect(shown).toContain("row number 1 here")
      expect(response.read).toEqual({ percent: 100, whole: true, more: true })
      expect(mocks.extractContentWithLoading).not.toHaveBeenCalled()
    })

    it("still has the rows the page dropped when a follow-up reads it", async () => {
      await read()
      const { shown } = await read(undefined, true)
      expect(shown).toContain("row number 1 here")
      expect(mocks.harvestPage).toHaveBeenCalledOnce()
    })

    it("forgets them once the page shows something else, or is another page", async () => {
      await read()
      mocks.shownText.mockReturnValue("nothing the reader has met before now")
      expect((await read(undefined, true)).shown).toBeUndefined()
      mocks.shownText.mockReturnValue(row(5).join("\n"))
      window.history.replaceState({}, "", "/other")
      expect((await read(undefined, true)).shown).toBeUndefined()
    })

    it("goes on from where it stopped only when asked to", async () => {
      await read()
      await read()
      expect(mocks.harvestPage.mock.lastCall?.[0].resume).toBeUndefined()
      await read(undefined, false, false, undefined, true)
      expect(mocks.harvestPage.mock.lastCall?.[0].resume).toBe(position)
    })

    it("keeps what it had when the page is now in the background", async () => {
      await read()
      mocks.harvestPage.mockResolvedValue({ more: false, steps: 0 })
      vi.spyOn(document, "hidden", "get").mockReturnValue(true)
      const { response, shown } = await read()
      expect(shown).toContain("row number 1 here")
      expect(response.read.more).toBe(true)
      vi.restoreAllMocks()
    })
  })

  it("stops the scrolling at the time limit, and reads what is there", async () => {
    vi.useFakeTimers()
    try {
      mocks.extractContentWithLoading.mockReturnValueOnce(new Promise(() => {}))
      const sendResponse = vi.fn()
      const reading = handleGetPageContent(sendResponse)
      await vi.advanceTimersByTimeAsync(999)
      const signal: AbortSignal =
        mocks.extractContentWithLoading.mock.calls[0]?.[1]
      expect(signal.aborted).toBe(false)
      expect(sendResponse).not.toHaveBeenCalled()

      await vi.advanceTimersByTimeAsync(1)
      await reading
      expect(signal.aborted).toBe(true)
      expect(sendResponse).toHaveBeenCalledWith(
        expect.objectContaining({ success: true })
      )
    } finally {
      vi.useRealTimers()
    }
  })

  it("leaves no time limit running after a read that finished", async () => {
    vi.useFakeTimers()
    try {
      await handleGetPageContent(vi.fn())
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it("falls back to readable extraction when enhanced extraction fails", async () => {
    mocks.extractContentWithLoading.mockRejectedValueOnce(
      new Error("provider unavailable")
    )
    mocks.getTranscript.mockResolvedValueOnce("Transcript text")
    const sendResponse = vi.fn()

    await handleGetPageContent(sendResponse)

    expect(mocks.extractReadableContent).toHaveBeenCalledWith(
      document,
      "auto",
      "shortened",
      undefined,
      undefined
    )
    expect(sendResponse).toHaveBeenCalledOnce()
    const response = sendResponse.mock.calls[0]?.[0] as {
      extractionDebug: Record<string, unknown>
      html: string
      success: boolean
      title: string
    }
    expect(response).toMatchObject({
      success: true,
      title: "Resolved title"
    })
    expect(response.html).toContain("Transcript text")
    expect(response.html).toContain("Useful article text")
    expect(response.extractionDebug).toMatchObject({
      hasTranscript: true,
      selectedExtractor: "defuddle",
      selectedReason: "defuddle-markdown"
    })
  })

  /**
   * A status line beside a button is the whole page. Extraction finds no
   * article in it, and rejecting it left the chat model telling the user it
   * could not read a page that plainly said what they asked.
   */
  it("reads a short page from its visible text when extraction misses it", async () => {
    document.body.innerHTML =
      "<main><p>Status: Pending</p><button>Continue</button></main>"
    mocks.extractReadableContent.mockReturnValueOnce({
      pageTitle: "Short",
      readableText: "",
      selectedExtractor: "basic",
      selectedReason: "fallback-basic"
    })
    const sendResponse = vi.fn()

    await handleGetPageContent(sendResponse)

    const response = sendResponse.mock.calls[0]?.[0] as { html: string }
    expect(response.html).toContain("Status: Pending")
  })

  it("rejects a page that shows no text at all", async () => {
    document.body.innerHTML = "<main></main>"
    mocks.extractReadableContent.mockReturnValueOnce({
      pageTitle: "Empty",
      readableText: "",
      selectedExtractor: "basic",
      selectedReason: "fallback-basic"
    })

    await expect(handleGetPageContent(vi.fn())).rejects.toThrow(
      "Failed to extract meaningful content"
    )
  })
})
