import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { extractYouTubeTranscript, getYouTubeTranscriptIssue } from "../youtube"

/** Runs the extractor's waits on a fake clock, which `beforeEach` installs. */
const getTranscript: typeof extractYouTubeTranscript = async (...args) => {
  const transcript = extractYouTubeTranscript(...args)
  await vi.runAllTimersAsync()
  return transcript
}

describe("YouTube transcript extractor", () => {
  const originalLocation = window.location

  beforeEach(() => {
    vi.useFakeTimers()
    // Reset DOM
    document.body.innerHTML = ""
    document.head.innerHTML = ""
    vi.clearAllMocks()

    // Mock console to keep output clean
    vi.spyOn(console, "log").mockImplementation(() => {})
    vi.spyOn(console, "info").mockImplementation(() => {})
    vi.spyOn(console, "warn").mockImplementation(() => {})
  })

  afterEach(() => {
    vi.useRealTimers()
    // Restore location
    Object.defineProperty(window, "location", {
      value: originalLocation,
      writable: true
    })
    // Globals stubbed by one test used to survive into the next, so a test that
    // never stubbed `fetch` could still pass on a neighbour's mock.
    vi.unstubAllGlobals()
  })

  const mockLocation = (href: string) => {
    Object.defineProperty(window, "location", {
      value: { href },
      writable: true
    })
  }

  /**
   * A watch document loaded for `videoId`, which is what every real one is: the
   * inline player response is part of the document, so naming the video in the
   * address bar is what proves no navigation has happened since load — and
   * therefore that a mounted transcript panel belongs to this video.
   */
  const mountPlayerResponse = (videoId: string) => {
    const script = document.createElement("script")
    script.textContent = `var ytInitialPlayerResponse = ${JSON.stringify({
      videoDetails: { videoId },
      captions: {
        playerCaptionsTracklistRenderer: {
          captionTracks: [
            {
              baseUrl: `https://www.youtube.com/api/timedtext?v=${videoId}`,
              languageCode: "en",
              name: { simpleText: "English" }
            }
          ]
        }
      }
    })};`
    document.head.appendChild(script)
  }

  /** Caption retrieval unavailable, so the panel fallback is what answers. */
  const failCaptionFetch = () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")))
  }

  describe("extractYouTubeTranscript", () => {
    describe("YouTube", () => {
      beforeEach(() => {
        mockLocation("https://www.youtube.com/watch?v=123")
        failCaptionFetch()
      })

      it("should extract existing transcript", async () => {
        mountPlayerResponse("123")
        failCaptionFetch()
        // Setup DOM with existing transcript
        const renderer = document.createElement("ytd-transcript-renderer")
        const cueGroup = document.createElement("div")
        cueGroup.className = "cue-group"
        const cue = document.createElement("div")
        cue.className = "cue"
        cue.textContent = "Hello world"
        cueGroup.appendChild(cue)
        renderer.appendChild(cueGroup)
        document.body.appendChild(renderer)

        const result = await getTranscript()
        expect(result).toBe("Hello world")
      })

      it("should extract transcript from legacy segment renderers", async () => {
        mountPlayerResponse("123")
        failCaptionFetch()
        const renderer = document.createElement("ytd-transcript-renderer")
        renderer.innerHTML = `
          <ytd-transcript-segment-renderer>
            <yt-formatted-string>Legacy line one.</yt-formatted-string>
          </ytd-transcript-segment-renderer>
          <ytd-transcript-segment-renderer>
            <yt-formatted-string>Legacy line two.</yt-formatted-string>
          </ytd-transcript-segment-renderer>
        `
        document.body.appendChild(renderer)

        const result = await getTranscript()
        expect(result).toBe("Legacy line one.\nLegacy line two.")
      })

      it("should extract transcript from YouTube caption tracks", async () => {
        const script = document.createElement("script")
        script.textContent = `var ytInitialPlayerResponse = ${JSON.stringify({
          // Real payloads always name their video; the resolver requires it.
          videoDetails: { videoId: "123" },
          captions: {
            playerCaptionsTracklistRenderer: {
              captionTracks: [
                {
                  baseUrl: "https://www.youtube.com/api/timedtext?v=123",
                  languageCode: "en",
                  name: { simpleText: "English" }
                }
              ]
            }
          }
        })};`
        document.head.appendChild(script)

        vi.stubGlobal(
          "fetch",
          vi.fn().mockResolvedValue({
            ok: true,
            text: vi.fn().mockResolvedValue(
              JSON.stringify({
                events: [
                  {
                    tStartMs: 0,
                    segs: [{ utf8: "Hello " }, { utf8: "world" }]
                  },
                  { tStartMs: 7000, segs: [{ utf8: "Next line" }] }
                ]
              })
            )
          })
        )

        const result = await getTranscript()
        expect(result).toBe("0:00 Hello world\n0:07 Next line")
      })

      it.each([
        ["https://www.youtube.com/live/live-video", "live-video"],
        ["https://www.youtube.com/shorts/short-video", "short-video"]
      ])("extracts captions from %s", async (url, videoId) => {
        mockLocation(url)
        mountPlayerResponse(videoId)
        vi.stubGlobal(
          "fetch",
          vi.fn().mockResolvedValue({
            ok: true,
            text: vi.fn().mockResolvedValue(
              JSON.stringify({
                events: [{ tStartMs: 0, segs: [{ utf8: "Path works" }] }]
              })
            )
          })
        )

        expect(await getTranscript()).toBe("0:00 Path works")
      })

      it("should keep timestamps from XML caption tracks", async () => {
        const script = document.createElement("script")
        script.textContent = `var ytInitialPlayerResponse = ${JSON.stringify({
          // Real payloads always name their video; the resolver requires it.
          videoDetails: { videoId: "123" },
          captions: {
            playerCaptionsTracklistRenderer: {
              captionTracks: [
                {
                  baseUrl: "https://www.youtube.com/api/timedtext?v=123",
                  languageCode: "en",
                  name: { simpleText: "English" }
                }
              ]
            }
          }
        })};`
        document.head.appendChild(script)

        vi.stubGlobal(
          "fetch",
          vi.fn().mockResolvedValue({
            ok: true,
            text: vi
              .fn()
              .mockResolvedValue(
                `<transcript><text start="65">Late line</text></transcript>`
              )
          })
        )

        const result = await getTranscript()
        expect(result).toBe("1:05 Late line")
      })

      it("should not add 0:00 for XML caption nodes without start", async () => {
        const script = document.createElement("script")
        script.textContent = `var ytInitialPlayerResponse = ${JSON.stringify({
          // Real payloads always name their video; the resolver requires it.
          videoDetails: { videoId: "123" },
          captions: {
            playerCaptionsTracklistRenderer: {
              captionTracks: [
                {
                  baseUrl: "https://www.youtube.com/api/timedtext?v=123",
                  languageCode: "en",
                  name: { simpleText: "English" }
                }
              ]
            }
          }
        })};`
        document.head.appendChild(script)

        vi.stubGlobal(
          "fetch",
          vi.fn().mockResolvedValue({
            ok: true,
            text: vi
              .fn()
              .mockResolvedValue(
                `<transcript><text>Untimed line</text></transcript>`
              )
          })
        )

        const result = await getTranscript()
        expect(result).toBe("Untimed line")
      })

      it("refetches the watch page when the inline payload is for another video", async () => {
        // YouTube navigates without a reload, so after moving from one video to
        // the next this script still describes the first one — and its caption
        // baseUrl still points there. Trusting it answers a question about the
        // open video with a different video's transcript, and nothing looks
        // wrong from the outside.
        const staleScript = document.createElement("script")
        staleScript.textContent = `var ytInitialPlayerResponse = ${JSON.stringify(
          {
            videoDetails: { videoId: "previous-video" },
            captions: {
              playerCaptionsTracklistRenderer: {
                captionTracks: [
                  {
                    baseUrl:
                      "https://www.youtube.com/api/timedtext?v=previous-video",
                    languageCode: "en",
                    name: { simpleText: "English" }
                  }
                ]
              }
            }
          }
        )};`
        document.head.appendChild(staleScript)

        const fetchMock = vi.fn(async (url: string) => {
          if (url.includes("/watch")) {
            return {
              ok: true,
              text: async () =>
                `<html><script>var ytInitialPlayerResponse = ${JSON.stringify({
                  videoDetails: { videoId: "123" },
                  captions: {
                    playerCaptionsTracklistRenderer: {
                      captionTracks: [
                        {
                          baseUrl:
                            "https://www.youtube.com/api/timedtext?v=123",
                          languageCode: "en",
                          name: { simpleText: "English" }
                        }
                      ]
                    }
                  }
                })};</script></html>`
            }
          }
          return {
            ok: true,
            text: async () =>
              JSON.stringify({
                events: [{ tStartMs: 3000, segs: [{ utf8: "Current video" }] }]
              })
          }
        })
        vi.stubGlobal("fetch", fetchMock)

        const result = await getTranscript()

        expect(result).toBe("0:03 Current video")
        const captionUrl = fetchMock.mock.calls
          .map(([url]) => String(url))
          .find((url) => url.includes("timedtext"))
        expect(captionUrl).toContain("v=123")
        expect(captionUrl).not.toContain("previous-video")
      })

      it("prefers the verified caption track over an already-open panel", async () => {
        // The panel is the one source that cannot be tied to the current video —
        // no id in that DOM — and it renders lazily, so a long video's panel can
        // hold only part of its segments. Captions are checked against the
        // address bar and arrive whole, so they win when both are available.
        const panel = document.createElement("yt-section-list-renderer")
        panel.setAttribute("data-target-id", "PAmodern_transcript_view")
        panel.innerHTML = `
          <transcript-segment-view-model>
            <span class="ytAttributedStringHost" role="text">Panel text.</span>
          </transcript-segment-view-model>
        `
        document.body.appendChild(panel)

        const script = document.createElement("script")
        script.textContent = `var ytInitialPlayerResponse = ${JSON.stringify({
          videoDetails: { videoId: "123" },
          captions: {
            playerCaptionsTracklistRenderer: {
              captionTracks: [
                {
                  baseUrl: "https://www.youtube.com/api/timedtext?v=123",
                  languageCode: "en",
                  name: { simpleText: "English" }
                }
              ]
            }
          }
        })};`
        document.head.appendChild(script)

        vi.stubGlobal(
          "fetch",
          vi.fn().mockResolvedValue({
            ok: true,
            text: vi.fn().mockResolvedValue(
              JSON.stringify({
                events: [{ tStartMs: 0, segs: [{ utf8: "Caption text." }] }]
              })
            )
          })
        )

        const result = await getTranscript()
        expect(result).toBe("0:00 Caption text.")
      })

      it("falls back to the open panel when the caption fetch fails", async () => {
        // YouTube's own player already resolved that data, so the panel still
        // has it when a direct request does not.
        const panel = document.createElement("yt-section-list-renderer")
        panel.setAttribute("data-target-id", "PAmodern_transcript_view")
        panel.innerHTML = `
          <transcript-segment-view-model>
            <span class="ytAttributedStringHost" role="text">Panel text.</span>
          </transcript-segment-view-model>
        `
        document.body.appendChild(panel)

        mountPlayerResponse("123")
        failCaptionFetch()

        const result = await getTranscript()
        expect(result).toBe("Panel text.")
      })

      it.each(["previous-video", undefined])(
        "reads the current watch panel after in-page navigation with initial video %s",
        async (initialId) => {
          if (initialId) mountPlayerResponse(initialId)
          document.body.innerHTML = `
            <ytd-watch-flexy video-id="123">
              <ytd-engagement-panel-section-list-renderer target-id="engagement-panel-timeline-view-consolidated">
                <button aria-pressed="true">Transcript</button>
                <transcript-segment-view-model>
                  <div class="ytwTranscriptSegmentViewModelTimestamp">1:33</div>
                  <span class="ytAttributedStringHost" role="text">Current video.</span>
                </transcript-segment-view-model>
              </ytd-engagement-panel-section-list-renderer>
            </ytd-watch-flexy>
          `
          const click = vi.fn()
          document.querySelector("button")!.addEventListener("click", click)
          expect(await getTranscript()).toBe("1:33 Current video.")
          expect(click).not.toHaveBeenCalled()
        }
      )

      it("ignores hidden transcripts and panels belonging to another watch page", async () => {
        mountPlayerResponse("123")
        document.body.innerHTML = `
          <ytd-watch-flexy video-id="previous">
            <ytd-transcript-renderer><div class="cue-group">Earlier video</div></ytd-transcript-renderer>
          </ytd-watch-flexy>
          <ytd-watch-flexy video-id="123">
            <ytd-engagement-panel-section-list-renderer visibility="ENGAGEMENT_PANEL_VISIBILITY_HIDDEN">
              <ytd-transcript-renderer><div class="cue-group">Hidden transcript</div></ytd-transcript-renderer>
            </ytd-engagement-panel-section-list-renderer>
            <ytd-transcript-renderer><div class="cue-group">Current transcript</div></ytd-transcript-renderer>
          </ytd-watch-flexy>
        `
        expect(await getTranscript()).toBe("Current transcript")
      })

      it("reads the timestamp and words once when a modern segment wraps a host", async () => {
        document.body.innerHTML = `
          <ytd-watch-grid video-id="123">
            <transcript-search-panel-view-model>
              <yt-transcript-segment-view-model>
                <div class="ytwTranscriptSegmentViewModelHost">
                  <span class="ytwTranscriptSegmentViewModelTimestamp" role="text">1:33</span>
                  <span class="ytwTranscriptSegmentViewModelText">A comparison.</span>
                </div>
              </yt-transcript-segment-view-model>
            </transcript-search-panel-view-model>
          </ytd-watch-grid>
        `
        expect(await getTranscript()).toBe("1:33 A comparison.")
      })

      it("returns nothing rather than a panel left behind by a navigation", async () => {
        // Caption retrieval failed and a transcript panel is mounted, but this
        // document was loaded for another video — so the panel was rendered for
        // that one. No id exists in panel DOM to check, which is exactly why the
        // document's own identity is what decides.
        const panel = document.createElement("yt-section-list-renderer")
        panel.setAttribute("data-target-id", "PAmodern_transcript_view")
        panel.innerHTML = `
          <transcript-segment-view-model>
            <span class="ytAttributedStringHost" role="text">Previous video.</span>
          </transcript-segment-view-model>
        `
        document.body.appendChild(panel)

        mountPlayerResponse("previous-video")
        failCaptionFetch()

        const result = await getTranscript()

        // Null, not the mounted text: no transcript is a true and checkable
        // answer, a previous video's transcript is neither.
        expect(result).toBeNull()
      })

      it("reads a freshly opened panel even when the document is stale", async () => {
        // Nothing was mounted, so whatever the click renders is built by the live
        // page for the video it is showing — current by construction, which is
        // why a stale inline payload does not disqualify it.
        mountPlayerResponse("previous-video")
        failCaptionFetch()

        const transcriptButton = document.createElement("button")
        transcriptButton.setAttribute("aria-label", "Show transcript")
        transcriptButton.addEventListener("click", () => {
          const panel = document.createElement("yt-section-list-renderer")
          panel.setAttribute("data-target-id", "PAmodern_transcript_view")
          panel.innerHTML = `
            <transcript-segment-view-model>
              <span class="ytAttributedStringHost" role="text">Freshly rendered.</span>
            </transcript-segment-view-model>
          `
          document.body.appendChild(panel)
        })
        document.body.appendChild(transcriptButton)

        const result = await getTranscript()
        expect(result).toBe("Freshly rendered.")
      })

      it("reads the consolidated 'In this video' panel once it shows the transcript", async () => {
        // The Timeline / Chapters / Transcript panel exists while it shows the
        // timeline, so its presence alone is not an open transcript: the click
        // has to happen, and the segments it renders sit in a container the
        // older selectors never matched.
        mountPlayerResponse("123")
        failCaptionFetch()

        const consolidated = document.createElement(
          "ytd-engagement-panel-section-list-renderer"
        )
        consolidated.setAttribute(
          "target-id",
          "engagement-panel-timeline-view-consolidated"
        )
        consolidated.innerHTML = "<div>Timeline</div>"
        document.body.appendChild(consolidated)

        const chip = document.createElement("button")
        chip.textContent = "Transcript"
        chip.addEventListener("click", () => {
          setTimeout(() => {
            consolidated.innerHTML = `
              <transcript-segment-view-model>
                <span class="ytAttributedStringHost" role="text">Rendered late.</span>
              </transcript-segment-view-model>
            `
          }, 300)
        })
        document.body.appendChild(chip)

        const result = await getTranscript()
        expect(result).toBe("Rendered late.")
      })

      it("reads every batch the panel renders, not only the first", async () => {
        mountPlayerResponse("123")
        failCaptionFetch()

        const segment = (text: string) =>
          `<transcript-segment-view-model><span class="ytAttributedStringHost" role="text">${text}</span></transcript-segment-view-model>`
        const panel = document.createElement(
          "ytd-engagement-panel-section-list-renderer"
        )
        panel.setAttribute(
          "target-id",
          "engagement-panel-timeline-view-consolidated"
        )
        document.body.appendChild(panel)

        const chip = document.createElement("button")
        chip.textContent = "Transcript"
        chip.addEventListener(
          "click",
          () => {
            setTimeout(() => {
              panel.innerHTML = segment("First batch.")
            }, 100)
            setTimeout(() => {
              panel.insertAdjacentHTML("beforeend", segment("Second batch."))
            }, 600)
          },
          { once: true }
        )
        document.body.appendChild(chip)

        const result = await getTranscript()
        expect(result).toBe("First batch.\nSecond batch.")
      })

      it("ignores transcript-shaped markup outside any panel", async () => {
        // Nothing ties a stray cue group to the video being watched, so it is
        // not a transcript for it.
        mountPlayerResponse("123")
        failCaptionFetch()
        document.body.innerHTML = `
          <div class="cue-group"><div class="cue">Leftover text.</div></div>
        `

        vi.useFakeTimers()
        try {
          const pending = getTranscript()
          await vi.advanceTimersByTimeAsync(20_000)
          expect(await pending).toBeNull()
        } finally {
          vi.useRealTimers()
        }
      })

      it("bounds every click attempt by one shared wait", async () => {
        // A button that never renders segments used to cost a full wait per
        // retry — five of them before the page answered with metadata only.
        mountPlayerResponse("123")
        failCaptionFetch()
        const button = document.createElement("button")
        button.setAttribute("aria-label", "Show transcript")
        document.body.appendChild(button)

        vi.useFakeTimers()
        try {
          const started = Date.now()
          let settledAt = 0
          const pending = getTranscript().then((value) => {
            settledAt = Date.now()
            return value
          })
          await vi.advanceTimersByTimeAsync(30_000)
          expect(await pending).toBeNull()
          expect(settledAt - started).toBeLessThanOrEqual(8000)
        } finally {
          vi.useRealTimers()
        }
      })

      it("moves on to a working control when the first click renders nothing", async () => {
        // One dead control must not spend the whole budget: a working one that
        // appears while it is being waited on still gets clicked.
        mountPlayerResponse("123")
        failCaptionFetch()
        const dead = document.createElement("button")
        dead.setAttribute("aria-label", "Show transcript")
        document.body.appendChild(dead)

        const panel = document.createElement(
          "ytd-engagement-panel-section-list-renderer"
        )
        panel.setAttribute(
          "target-id",
          "engagement-panel-timeline-view-consolidated"
        )
        document.body.appendChild(panel)

        vi.useFakeTimers()
        try {
          setTimeout(() => {
            const chip = document.createElement("div")
            chip.setAttribute("role", "button")
            chip.textContent = "Transcript"
            chip.addEventListener("click", () => {
              panel.innerHTML = `
                <transcript-segment-view-model>
                  <span class="ytAttributedStringHost" role="text">From the working chip.</span>
                </transcript-segment-view-model>
              `
            })
            document.body.appendChild(chip)
          }, 1000)

          const pending = getTranscript()
          await vi.advanceTimersByTimeAsync(20_000)
          expect(await pending).toBe("From the working chip.")
        } finally {
          vi.useRealTimers()
        }
      })

      it("keeps waiting on the only control rather than clicking it again", async () => {
        // A slow load on the one control there is. The click visibly opened the
        // panel, so a second click would close it and the transcript on its
        // way would never land.
        mountPlayerResponse("123")
        failCaptionFetch()
        const panel = document.createElement(
          "ytd-engagement-panel-section-list-renderer"
        )
        panel.setAttribute(
          "target-id",
          "engagement-panel-timeline-view-consolidated"
        )
        document.body.appendChild(panel)

        const button = document.createElement("button")
        button.setAttribute("aria-label", "Show transcript")
        let presses = 0
        let pending: ReturnType<typeof setTimeout> | undefined
        button.addEventListener("pointerdown", () => {
          presses += 1
          if (pending) {
            clearTimeout(pending)
            pending = undefined
            panel.setAttribute(
              "visibility",
              "ENGAGEMENT_PANEL_VISIBILITY_HIDDEN"
            )
            return
          }
          panel.setAttribute(
            "visibility",
            "ENGAGEMENT_PANEL_VISIBILITY_EXPANDED"
          )
          pending = setTimeout(() => {
            panel.innerHTML = `
              <transcript-segment-view-model>
                <span class="ytAttributedStringHost" role="text">Slow load.</span>
              </transcript-segment-view-model>
            `
          }, 3000)
        })
        document.body.appendChild(button)

        vi.useFakeTimers()
        try {
          const result = getTranscript()
          await vi.advanceTimersByTimeAsync(20_000)
          expect(await result).toBe("Slow load.")
          expect(presses).toBe(1)
        } finally {
          vi.useRealTimers()
        }
      })

      it("clicks again when the first click changed nothing", async () => {
        // The control rendered before its handler was attached, so the first
        // click did nothing at all. Nothing is pending, so a retry is safe.
        mountPlayerResponse("123")
        failCaptionFetch()
        const panel = document.createElement(
          "ytd-engagement-panel-section-list-renderer"
        )
        panel.setAttribute(
          "target-id",
          "engagement-panel-timeline-view-consolidated"
        )
        document.body.appendChild(panel)

        const button = document.createElement("button")
        button.setAttribute("aria-label", "Show transcript")
        document.body.appendChild(button)

        vi.useFakeTimers()
        try {
          setTimeout(() => {
            button.addEventListener("click", () => {
              panel.innerHTML = `
                <transcript-segment-view-model>
                  <span class="ytAttributedStringHost" role="text">Handler ready.</span>
                </transcript-segment-view-model>
              `
            })
          }, 2500)

          const result = getTranscript()
          await vi.advanceTimersByTimeAsync(20_000)
          expect(await result).toBe("Handler ready.")
        } finally {
          vi.useRealTimers()
        }
      })

      it("retries an ignored click while an unrelated panel keeps changing", async () => {
        // Comments loading beside the video say nothing about the transcript
        // control, so they must not make its ignored click look like a load.
        mountPlayerResponse("123")
        failCaptionFetch()
        const panel = document.createElement(
          "ytd-engagement-panel-section-list-renderer"
        )
        panel.setAttribute(
          "target-id",
          "engagement-panel-timeline-view-consolidated"
        )
        const comments = document.createElement(
          "ytd-engagement-panel-section-list-renderer"
        )
        comments.setAttribute("target-id", "engagement-panel-comments-section")
        document.body.append(panel, comments)

        const button = document.createElement("button")
        button.setAttribute("aria-label", "Show transcript")
        document.body.appendChild(button)

        vi.useFakeTimers()
        try {
          const churn = setInterval(() => {
            comments.insertAdjacentHTML("beforeend", "<div>comment</div>")
            comments.setAttribute(
              "visibility",
              comments.getAttribute("visibility") === "A" ? "B" : "A"
            )
          }, 200)
          setTimeout(() => {
            button.addEventListener("click", () => {
              panel.innerHTML = `
                <transcript-segment-view-model>
                  <span class="ytAttributedStringHost" role="text">Retried.</span>
                </transcript-segment-view-model>
              `
            })
          }, 2500)

          const result = getTranscript()
          await vi.advanceTimersByTimeAsync(20_000)
          clearInterval(churn)
          expect(await result).toBe("Retried.")
        } finally {
          vi.useRealTimers()
        }
      })

      it("waits on a transcript opening in a panel with another target id", async () => {
        // The click mounts the transcript view at once and its segments land
        // later. Every container that can be read is also watched, so this is
        // seen as a pending load and not clicked again.
        mountPlayerResponse("123")
        failCaptionFetch()
        const panel = document.createElement(
          "ytd-engagement-panel-section-list-renderer"
        )
        panel.setAttribute("target-id", "engagement-panel-some-future-id")
        document.body.appendChild(panel)

        const button = document.createElement("button")
        button.setAttribute("aria-label", "Show transcript")
        let presses = 0
        button.addEventListener("pointerdown", () => {
          presses += 1
          if (presses > 1) {
            panel.innerHTML = ""
            return
          }
          const view = document.createElement("ytd-transcript-renderer")
          panel.appendChild(view)
          setTimeout(() => {
            view.innerHTML = `
              <transcript-segment-view-model>
                <span class="ytAttributedStringHost" role="text">Other panel.</span>
              </transcript-segment-view-model>
            `
          }, 3000)
        })
        document.body.appendChild(button)

        vi.useFakeTimers()
        try {
          const result = getTranscript()
          await vi.advanceTimersByTimeAsync(20_000)
          expect(await result).toBe("Other panel.")
          expect(presses).toBe(1)
        } finally {
          vi.useRealTimers()
        }
      })

      it("refetches when the inline payload names no video at all", async () => {
        // Unverifiable is not the same as current: without an id there is no way
        // to tell a stale payload from a fresh one, and the stale one's caption
        // URL points at the previously loaded video.
        const script = document.createElement("script")
        script.textContent = `var ytInitialPlayerResponse = ${JSON.stringify({
          captions: {
            playerCaptionsTracklistRenderer: {
              captionTracks: [
                {
                  baseUrl:
                    "https://www.youtube.com/api/timedtext?v=unverifiable",
                  languageCode: "en",
                  name: { simpleText: "English" }
                }
              ]
            }
          }
        })};`
        document.head.appendChild(script)

        const fetchMock = vi.fn(async (url: string) => {
          if (url.includes("/watch")) {
            return {
              ok: true,
              text: async () =>
                `<script>var ytInitialPlayerResponse = ${JSON.stringify({
                  videoDetails: { videoId: "123" },
                  captions: {
                    playerCaptionsTracklistRenderer: {
                      captionTracks: [
                        {
                          baseUrl:
                            "https://www.youtube.com/api/timedtext?v=123",
                          languageCode: "en",
                          name: { simpleText: "English" }
                        }
                      ]
                    }
                  }
                })};</script>`
            }
          }
          return {
            ok: true,
            text: async () =>
              JSON.stringify({
                events: [{ tStartMs: 0, segs: [{ utf8: "Confirmed video" }] }]
              })
          }
        })
        vi.stubGlobal("fetch", fetchMock)

        const result = await getTranscript()

        expect(result).toBe("0:00 Confirmed video")
        const captionUrl = fetchMock.mock.calls
          .map(([url]) => String(url))
          .find((url) => url.includes("timedtext"))
        expect(captionUrl).toContain("v=123")
        expect(captionUrl).not.toContain("unverifiable")
      })

      it("discards a caption track whose url belongs to another video", async () => {
        // The track URL is what decides whose words arrive, so it is checked on
        // its own rather than trusted because the payload looked right.
        const script = document.createElement("script")
        script.textContent = `var ytInitialPlayerResponse = ${JSON.stringify({
          videoDetails: { videoId: "123" },
          captions: {
            playerCaptionsTracklistRenderer: {
              captionTracks: [
                {
                  baseUrl:
                    "https://www.youtube.com/api/timedtext?v=other-video",
                  languageCode: "en",
                  name: { simpleText: "English" }
                }
              ]
            }
          }
        })};`
        document.head.appendChild(script)

        const fetchMock = vi.fn().mockResolvedValue({
          ok: true,
          text: vi.fn().mockResolvedValue(
            JSON.stringify({
              events: [{ tStartMs: 0, segs: [{ utf8: "Wrong video" }] }]
            })
          )
        })
        vi.stubGlobal("fetch", fetchMock)

        const result = await getTranscript()

        expect(result).toBeNull()
        expect(
          fetchMock.mock.calls.filter(([url]) =>
            String(url).includes("timedtext")
          )
        ).toHaveLength(0)
      })

      it("uses the inline payload when it names the video being watched", async () => {
        const script = document.createElement("script")
        script.textContent = `var ytInitialPlayerResponse = ${JSON.stringify({
          videoDetails: { videoId: "123" },
          captions: {
            playerCaptionsTracklistRenderer: {
              captionTracks: [
                {
                  baseUrl: "https://www.youtube.com/api/timedtext?v=123",
                  languageCode: "en",
                  name: { simpleText: "English" }
                }
              ]
            }
          }
        })};`
        document.head.appendChild(script)

        const fetchMock = vi.fn().mockResolvedValue({
          ok: true,
          text: vi.fn().mockResolvedValue(
            JSON.stringify({
              events: [{ tStartMs: 0, segs: [{ utf8: "Inline line" }] }]
            })
          )
        })
        vi.stubGlobal("fetch", fetchMock)

        const result = await getTranscript()

        expect(result).toBe("0:00 Inline line")
        // Matching id means no extra document fetch: only the caption request.
        expect(fetchMock).toHaveBeenCalledTimes(1)
        expect(String(fetchMock.mock.calls[0][0])).toContain("timedtext")
      })

      it("prefers captions in the reader's own language over the English track", async () => {
        const languageSpy = vi
          .spyOn(navigator, "language", "get")
          .mockReturnValue("de-AT")
        const script = document.createElement("script")
        script.textContent = `var ytInitialPlayerResponse = ${JSON.stringify({
          videoDetails: { videoId: "123" },
          captions: {
            playerCaptionsTracklistRenderer: {
              captionTracks: [
                {
                  baseUrl:
                    "https://www.youtube.com/api/timedtext?v=123&lang=en",
                  languageCode: "en",
                  name: { simpleText: "English" }
                },
                {
                  baseUrl:
                    "https://www.youtube.com/api/timedtext?v=123&lang=de",
                  languageCode: "de",
                  name: { simpleText: "Deutsch" }
                }
              ]
            }
          }
        })};`
        document.head.appendChild(script)

        const fetchMock = vi.fn().mockResolvedValue({
          ok: true,
          text: vi.fn().mockResolvedValue(
            JSON.stringify({
              events: [{ tStartMs: 0, segs: [{ utf8: "Guten Tag" }] }]
            })
          )
        })
        vi.stubGlobal("fetch", fetchMock)

        await getTranscript()

        expect(String(fetchMock.mock.calls[0][0])).toContain("lang=de")
        languageSpy.mockRestore()
      })

      it("falls back to the English track when none matches the reader", async () => {
        const languageSpy = vi
          .spyOn(navigator, "language", "get")
          .mockReturnValue("hi-IN")
        const script = document.createElement("script")
        script.textContent = `var ytInitialPlayerResponse = ${JSON.stringify({
          videoDetails: { videoId: "123" },
          captions: {
            playerCaptionsTracklistRenderer: {
              captionTracks: [
                {
                  baseUrl:
                    "https://www.youtube.com/api/timedtext?v=123&lang=ja",
                  languageCode: "ja",
                  name: { simpleText: "日本語" }
                },
                {
                  baseUrl:
                    "https://www.youtube.com/api/timedtext?v=123&lang=en",
                  languageCode: "en",
                  name: { simpleText: "English" }
                }
              ]
            }
          }
        })};`
        document.head.appendChild(script)

        const fetchMock = vi.fn().mockResolvedValue({
          ok: true,
          text: vi.fn().mockResolvedValue(
            JSON.stringify({
              events: [{ tStartMs: 0, segs: [{ utf8: "Hello" }] }]
            })
          )
        })
        vi.stubGlobal("fetch", fetchMock)

        await getTranscript()

        expect(String(fetchMock.mock.calls[0][0])).toContain("lang=en")
        languageSpy.mockRestore()
      })

      it("should extract transcript from modern YouTube transcript panel", async () => {
        mountPlayerResponse("123")
        failCaptionFetch()
        const panel = document.createElement("yt-section-list-renderer")
        panel.setAttribute("data-target-id", "PAmodern_transcript_view")
        panel.innerHTML = `
          <transcript-segment-view-model>
            <div aria-hidden="true">0:00</div>
            <span class="ytAttributedStringHost" role="text">
              First transcript line.
            </span>
          </transcript-segment-view-model>
          <transcript-segment-view-model>
            <div aria-hidden="true">0:07</div>
            <span class="ytAttributedStringHost" role="text">
              Second transcript line.
            </span>
          </transcript-segment-view-model>
        `
        document.body.appendChild(panel)

        const result = await getTranscript()
        expect(result).toBe(
          "0:00 First transcript line.\n0:07 Second transcript line."
        )
      })

      it("should not infer timestamp from transcript text content", async () => {
        mountPlayerResponse("123")
        failCaptionFetch()
        const panel = document.createElement("yt-section-list-renderer")
        panel.setAttribute("data-target-id", "PAmodern_transcript_view")
        panel.innerHTML = `
          <transcript-segment-view-model>
            <span class="ytAttributedStringHost" role="text">
              Finished in 1:30 after launch.
            </span>
          </transcript-segment-view-model>
        `
        document.body.appendChild(panel)

        const result = await getTranscript()
        expect(result).toBe("Finished in 1:30 after launch.")
      })

      it("reports no captions when YouTube lists no caption track", async () => {
        const script = document.createElement("script")
        script.textContent = `var ytInitialPlayerResponse = ${JSON.stringify({
          videoDetails: { videoId: "123" }
        })};`
        document.head.appendChild(script)

        expect(await getTranscript()).toBeNull()
        expect(getYouTubeTranscriptIssue()).toBe("no_captions")
      })

      it("says a stream that is still on air has no transcript yet", async () => {
        const script = document.createElement("script")
        script.textContent = `var ytInitialPlayerResponse = ${JSON.stringify({
          videoDetails: { videoId: "123", isLive: true }
        })};`
        document.head.appendChild(script)

        expect(await getTranscript()).toBeNull()
        expect(getYouTubeTranscriptIssue()).toBe("live")
      })

      it("does not say there are no captions when the track exists but could not be fetched", async () => {
        mountPlayerResponse("123")
        failCaptionFetch()

        expect(await getTranscript()).toBeNull()
        expect(getYouTubeTranscriptIssue()).toBe("failed")
      })

      it("forgets the last reason when the next read finds a transcript", async () => {
        const script = document.createElement("script")
        script.textContent = `var ytInitialPlayerResponse = ${JSON.stringify({
          videoDetails: { videoId: "123" }
        })};`
        document.head.appendChild(script)
        await getTranscript()
        expect(getYouTubeTranscriptIssue()).toBe("no_captions")

        script.remove()
        mountPlayerResponse("123")
        failCaptionFetch()
        const renderer = document.createElement("ytd-transcript-renderer")
        renderer.innerHTML =
          '<div class="cue-group"><div class="cue">Back again</div></div>'
        document.body.appendChild(renderer)

        expect(await getTranscript()).toBe("Back again")
        expect(getYouTubeTranscriptIssue()).not.toBe("no_captions")
      })

      it("should handle empty transcript", async () => {
        // Setup DOM with empty transcript renderer
        const renderer = document.createElement("ytd-transcript-renderer")
        document.body.appendChild(renderer)

        const result = await getTranscript()
        expect(result).toBeNull()
      })

      it("should attempt to open transcript if not found", async () => {
        // This is tricky to test fully without complex DOM mocking for the "open" flow
        // But we can verify it returns null if it fails to open (which it will in this empty DOM)
        const result = await getTranscript()
        expect(result).toBeNull()
      })
    })
  })
})
