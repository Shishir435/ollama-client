import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { ContentExtractionConfig } from "@/types"
import {
  detectPagePatterns,
  extractContentWithLoading,
  extractDomain,
  findMatchingSiteOverride,
  getEffectiveConfig,
  waitForNetworkIdle
} from "../content-extractor"

describe("Content Extractor", () => {
  const defaultConfig: ContentExtractionConfig = {
    enabled: true,
    scrollStrategy: "none",
    scrollDepth: 1,
    scrollDelay: 100,
    mutationObserverTimeout: 0,
    networkIdleTimeout: 0,
    siteOverrides: {},
    contentScraper: "auto",
    excludedUrlPatterns: [],
    maxWaitTime: 0,
    showSelectionButton: false,
    selectionActionsEnabled: true,
    selectionActionsMinChars: 3,
    selectionActionsEnabledIds: ["summarize"]
  }

  describe("extractDomain", () => {
    it("should extract domain from URL", () => {
      expect(extractDomain("https://www.example.com/page")).toBe("example.com")
      expect(extractDomain("http://sub.domain.com")).toBe("sub.domain.com")
      expect(extractDomain("invalid-url")).toBe("")
    })
  })

  describe("findMatchingSiteOverride", () => {
    const overrides = {
      "example.com": { scrollStrategy: "smart" },
      "regex.*": { scrollStrategy: "gradual" },
      "simple-match": { scrollStrategy: "instant" }
    } as any

    it("should match exact domain", () => {
      const match = findMatchingSiteOverride("https://example.com", overrides)
      expect(match).toEqual({ scrollStrategy: "smart" })
    })

    it("should match regex pattern", () => {
      const match = findMatchingSiteOverride(
        "https://regex-test.com",
        overrides
      )
      expect(match).toEqual({ scrollStrategy: "gradual" })
    })

    it("should match simple string inclusion", () => {
      const match = findMatchingSiteOverride(
        "https://site.com/simple-match",
        overrides
      )
      expect(match).toEqual({ scrollStrategy: "instant" })
    })

    it("should return null for no match", () => {
      const match = findMatchingSiteOverride("https://other.com", overrides)
      expect(match).toBeNull()
    })

    it("matches a subdomain wildcard the way the site rule does", () => {
      const wildcard = { "*.example.com": { scrollStrategy: "none" } } as any
      expect(
        findMatchingSiteOverride("https://docs.example.com/page", wildcard)
      ).toEqual({ scrollStrategy: "none" })
      expect(
        findMatchingSiteOverride("https://example.org/page", wildcard)
      ).toBeNull()
    })

    it("limits a path wildcard to that folder", () => {
      const path = {
        "docs.example.com/private/*": { scrollStrategy: "none" }
      } as any
      expect(
        findMatchingSiteOverride("https://docs.example.com/private/a", path)
      ).toEqual({ scrollStrategy: "none" })
      expect(
        findMatchingSiteOverride("https://docs.example.com/private-notes", path)
      ).toBeNull()
    })
  })

  describe("getEffectiveConfig", () => {
    it("should merge configs correctly with priority", () => {
      const globalConfig = { ...defaultConfig, scrollDelay: 500 }
      const overrides = { "example.com": { scrollDelay: 1000 } }
      globalConfig.siteOverrides = overrides as any

      const config = getEffectiveConfig(
        "https://example.com",
        globalConfig,
        defaultConfig
      )

      expect(config.scrollDelay).toBe(1000) // Override wins
      expect(config.scrollStrategy).toBe("none") // Inherited
    })
  })

  describe("detectPagePatterns", () => {
    beforeEach(() => {
      document.body.innerHTML = ""
    })

    it("should detect infinite scroll", () => {
      const div = document.createElement("div")
      div.setAttribute("data-scroll-container", "true")
      document.body.appendChild(div)

      expect(detectPagePatterns()).toContain("infinite-scroll")
    })

    it("should detect lazy loaded images", () => {
      for (let i = 0; i < 6; i++) {
        const img = document.createElement("img")
        img.setAttribute("loading", "lazy")
        document.body.appendChild(img)
      }

      expect(detectPagePatterns()).toContain("lazy-loaded-images")
    })

    it("should detect React apps", () => {
      const root = document.createElement("div")
      root.id = "root"
      document.body.appendChild(root)

      expect(detectPagePatterns()).toContain("react-spa")
    })
  })

  describe("waitForNetworkIdle", () => {
    const observers: { finishRequest: () => void; connected: boolean }[] = []

    beforeEach(() => {
      vi.useFakeTimers()
      observers.length = 0
      vi.stubGlobal(
        "PerformanceObserver",
        class {
          connected = false
          constructor(public finishRequest: () => void) {
            observers.push(this)
          }
          observe() {
            this.connected = true
          }
          disconnect() {
            this.connected = false
          }
        }
      )
    })

    afterEach(() => {
      vi.useRealTimers()
      vi.unstubAllGlobals()
    })

    it("shares one observer and drops it with the last waiter", async () => {
      const first = waitForNetworkIdle(1000, 5000)
      const second = waitForNetworkIdle(300, 5000)
      expect(observers).toHaveLength(1)

      await vi.advanceTimersByTimeAsync(300)
      await second
      expect(observers[0].connected).toBe(true)

      await vi.advanceTimersByTimeAsync(700)
      await first
      expect(observers[0].connected).toBe(false)
    })

    it("keeps every waiter waiting while the page still loads", async () => {
      const settled: string[] = []
      const first = waitForNetworkIdle(10_000, 200).then(() =>
        settled.push("first")
      )
      const second = waitForNetworkIdle(10_000, 200).then(() =>
        settled.push("second")
      )

      await vi.advanceTimersByTimeAsync(150)
      observers[0].finishRequest()
      await vi.advanceTimersByTimeAsync(100)
      expect(settled).toEqual([])

      await vi.advanceTimersByTimeAsync(150)
      await Promise.all([first, second])
      expect(settled).toHaveLength(2)
    })

    it("gives up at the timeout on a page that never goes quiet", async () => {
      const waiting = waitForNetworkIdle(500, 200)
      const polling = setInterval(() => observers[0].finishRequest(), 100)
      await vi.advanceTimersByTimeAsync(500)
      await expect(waiting).resolves.toBeUndefined()
      clearInterval(polling)
    })

    it("still settles where resource timing is missing", async () => {
      vi.stubGlobal("PerformanceObserver", undefined)
      const waiting = waitForNetworkIdle(1000, 200)
      await vi.advanceTimersByTimeAsync(200)
      await expect(waiting).resolves.toBeUndefined()
    })
  })

  describe("extractContentWithLoading", () => {
    beforeEach(() => {
      vi.useFakeTimers()
      document.body.innerHTML = "<div>Content</div>"
      window.scrollTo = vi.fn()
      // Mock console to keep output clean
      vi.spyOn(console, "log").mockImplementation(() => {})
      vi.spyOn(console, "error").mockImplementation(() => {})
    })

    afterEach(() => {
      vi.useRealTimers()
      vi.unstubAllGlobals()
      vi.restoreAllMocks()
    })

    it("reports the site and address it read, and no errors", async () => {
      window.location.href = "https://www.example.com/article"

      const { metrics, logEntry } =
        await extractContentWithLoading(defaultConfig)

      expect(metrics).toMatchObject({
        site: "example.com",
        scrollSteps: 0,
        mutationsDetected: 0
      })
      expect(logEntry).toMatchObject({
        url: "https://www.example.com/article",
        site: "example.com",
        config: defaultConfig,
        metrics
      })
      expect(logEntry.errors).toBeUndefined()
    })

    it("should execute scroll strategy", async () => {
      const config = { ...defaultConfig, scrollStrategy: "instant" as const }

      const promise = extractContentWithLoading(config)
      await vi.runAllTimersAsync()
      const result = await promise

      expect(window.scrollTo).toHaveBeenCalled()
      expect(result.metrics.scrollSteps).toBeGreaterThan(0)
    })

    it("counts the changes a page makes while it is being watched", async () => {
      const config = { ...defaultConfig, mutationObserverTimeout: 100 }

      const promise = extractContentWithLoading(config)
      document.body.appendChild(document.createElement("div"))
      await vi.runAllTimersAsync()

      expect((await promise).metrics.mutationsDetected).toBe(1)
    })

    describe("how long it waits", () => {
      const address = "https://www.example.com/article"
      const waits: ContentExtractionConfig = {
        ...defaultConfig,
        scrollStrategy: "smart",
        scrollDelay: 300,
        mutationObserverTimeout: 2000,
        networkIdleTimeout: 1000
      }
      const FULL_WAIT = 500 + 2000 + 200
      const STILL_WAIT = 500 + 200

      /** A page loaded `age` ms ago at `loadedFrom`, and `height` px tall. */
      const openPage = ({
        age = 60_000,
        loadedFrom = address,
        at = address,
        height = window.innerHeight
      } = {}) => {
        window.location.href = at
        vi.setSystemTime(0)
        vi.spyOn(performance, "now").mockReturnValue(age + 1000)
        vi.spyOn(performance, "getEntriesByType").mockReturnValue([
          { name: loadedFrom, loadEventEnd: 1000 } as never
        ])
        vi.spyOn(
          document.documentElement,
          "scrollHeight",
          "get"
        ).mockReturnValue(height)
      }
      const addText = () => document.body.append("more")
      const read = async (config = waits) => {
        const reading = extractContentWithLoading(config)
        await vi.runAllTimersAsync()
        const { metrics } = await reading
        return { ...metrics, duration: metrics.duration as number }
      }

      it("finishes early on a page that stays still", async () => {
        openPage()
        expect((await read()).duration).toBe(120 + STILL_WAIT)
      })

      it("waits in full on a page that only just loaded", async () => {
        openPage({ age: 4999 })
        expect((await read()).duration).toBe(120 + FULL_WAIT)
      })

      it("waits in full on a page that changed its address without a load", async () => {
        openPage({ loadedFrom: "https://www.example.com/" })
        expect((await read()).duration).toBe(120 + FULL_WAIT)
      })

      it("tells a link to a section here from a route in the hash", async () => {
        document.body.innerHTML = '<h2 id="día">Section</h2>'
        const readAt = async (at: string, loadedFrom = address) => {
          openPage({ at: `${address}${at}`, loadedFrom })
          return (await read()).duration
        }
        expect(await readAt("#d%C3%ADa")).toBe(120 + STILL_WAIT)
        expect(await readAt("#/report")).toBe(120 + FULL_WAIT)
        expect(await readAt("#%")).toBe(120 + FULL_WAIT)
        expect(await readAt("", `${address}#/report`)).toBe(120 + FULL_WAIT)
        expect(await readAt("#/report", `${address}#/report`)).toBe(
          120 + STILL_WAIT
        )
      })

      it("waits in full when only the part after ? has changed", async () => {
        openPage({ at: `${address}?page=2` })
        expect((await read()).duration).toBe(120 + FULL_WAIT)
      })

      it("waits in full when the first scroll to the top changes the page", async () => {
        openPage()
        vi.mocked(window.scrollTo).mockImplementationOnce(addText)
        expect((await read()).duration).toBe(120 + FULL_WAIT)
      })

      it("waits in full when the browser has no time for the end of the load", async () => {
        openPage()
        for (const entries of [[], [{ name: address, loadEventEnd: 0 }]]) {
          vi.mocked(performance.getEntriesByType).mockReturnValue(
            entries as never
          )
          expect((await read()).duration).toBe(120 + FULL_WAIT)
        }
      })

      it("waits in full on a page that changed while it was scrolled", async () => {
        openPage({ height: window.innerHeight * 2 })
        setTimeout(addText, 200)
        const { duration, mutationsDetected } = await read()
        expect(duration).toBe(120 + 2 * 300 + FULL_WAIT)
        expect(mutationsDetected).toBe(0)
      })

      it("waits in full when text arrives just after the scroll", async () => {
        openPage()
        setTimeout(addText, 120 + 499)
        const { duration, mutationsDetected } = await read()
        expect(duration).toBe(120 + FULL_WAIT)
        expect(mutationsDetected).toBe(1)
      })

      it("waits in full when a request finishes just after the scroll", async () => {
        let finishRequest = () => {}
        vi.stubGlobal(
          "PerformanceObserver",
          class {
            constructor(callback: () => void) {
              finishRequest = callback
            }
            observe() {}
            disconnect() {}
          }
        )
        openPage()
        setTimeout(() => finishRequest(), 120 + 499)
        expect((await read()).duration).toBe(120 + FULL_WAIT)
      })

      it("scrolls a settled page half a screen at a time, up to 20 steps", async () => {
        const screens = async (count: number, age?: number) => {
          openPage({ height: window.innerHeight * (1 + count), age })
          return (await read({ ...waits, scrollDepth: 1 })).scrollSteps
        }
        expect(await screens(0.4)).toBe(1)
        expect(await screens(3)).toBe(6)
        expect(await screens(50)).toBe(20)
        expect(await screens(0.4, 0)).toBe(20)
      })

      it("reaches the bottom of a still page before the short wait", async () => {
        openPage({ height: 5000 })
        const reading = extractContentWithLoading({
          ...waits,
          scrollStrategy: "instant"
        })
        await vi.advanceTimersByTimeAsync(120)
        expect(window.scrollTo).toHaveBeenLastCalledWith(0, 5000)
        await vi.runAllTimersAsync()
        expect((await reading).metrics.duration).toBe(120 + STILL_WAIT)
      })

      it("goes to the new bottom of a page that grew during the wait", async () => {
        openPage({ height: 5000 })
        setTimeout(() => {
          addText()
          vi.spyOn(
            document.documentElement,
            "scrollHeight",
            "get"
          ).mockReturnValue(8000)
        }, 120 + 400)
        const reading = extractContentWithLoading({
          ...waits,
          scrollStrategy: "instant"
        })
        await vi.advanceTimersByTimeAsync(120 + 2000 + 200)
        expect(window.scrollTo).toHaveBeenLastCalledWith(0, 8000)
        await vi.runAllTimersAsync()
        await reading
      })

      it("still reads a document that has no body", async () => {
        openPage()
        vi.spyOn(document, "body", "get").mockReturnValue(null as never)
        expect((await read()).duration).toBe(120 + STILL_WAIT)
      })
    })

    describe("when it is told to stop", () => {
      const config: ContentExtractionConfig = {
        ...defaultConfig,
        scrollDelay: 300,
        mutationObserverTimeout: 2000,
        networkIdleTimeout: 1000
      }

      beforeEach(() => {
        vi.stubGlobal("scrollX", 3)
        vi.stubGlobal("scrollY", 700)
        vi.spyOn(
          document.documentElement,
          "scrollHeight",
          "get"
        ).mockReturnValue(9000)
      })

      const stopAfter = async (
        ms: number,
        scrollStrategy: ContentExtractionConfig["scrollStrategy"]
      ) => {
        const limit = new AbortController()
        const reading = extractContentWithLoading(
          { ...config, scrollStrategy },
          limit.signal
        ).catch((failure) => failure)
        await vi.advanceTimersByTimeAsync(ms)
        const scrolls = vi.mocked(window.scrollTo).mock.calls
        const before = scrolls.length
        limit.abort(new Error("Extraction timeout"))
        const atOnce = scrolls.slice(before)
        await vi.runAllTimersAsync()
        expect((await reading).logEntry.errors).toEqual([
          "Extraction error: Extraction timeout"
        ])
        return { atOnce, later: scrolls.slice(before + atOnce.length) }
      }

      it.each([
        ["before the first step", "instant", 60],
        ["during a smart scroll", "smart", 1000],
        ["during a gradual scroll", "gradual", 1000],
        ["while it watches for changes", "instant", 1000],
        ["while it waits for the network", "instant", 120 + 2000 + 100],
        ["during the last wait", "instant", 120 + 2000 + 200 + 100]
      ] as const)(
        "puts the page back at once and leaves it there, %s",
        async (_, strategy, ms) => {
          expect(await stopAfter(ms, strategy)).toEqual({
            atOnce: [[{ left: 3, top: 700, behavior: "instant" }]],
            later: []
          })
        }
      )

      it("does not jump to the bottom of a settled page after the stop", async () => {
        window.location.href = "https://www.example.com/article"
        vi.spyOn(performance, "now").mockReturnValue(60_000)
        vi.spyOn(performance, "getEntriesByType").mockReturnValue([
          { name: window.location.href, loadEventEnd: 1000 } as never
        ])
        expect(await stopAfter(1000, "smart")).toEqual({
          atOnce: [[{ left: 3, top: 700, behavior: "instant" }]],
          later: []
        })
      })

      it("never moves a page that finishes loading after the stop", async () => {
        const state = vi
          .spyOn(document, "readyState", "get")
          .mockReturnValue("loading")
        const limit = new AbortController()
        const reading = extractContentWithLoading(
          { ...config, scrollStrategy: "smart" },
          limit.signal
        ).catch((failure) => failure)
        limit.abort(new Error("Extraction timeout"))
        state.mockReturnValue("complete")
        window.dispatchEvent(new Event("load"))
        await vi.runAllTimersAsync()
        await reading
        expect(window.scrollTo).not.toHaveBeenCalled()
      })

      it("leaves the page alone when the stop comes after the read", async () => {
        const limit = new AbortController()
        const reading = extractContentWithLoading(
          { ...config, scrollStrategy: "instant" },
          limit.signal
        )
        await vi.runAllTimersAsync()
        await reading
        vi.mocked(window.scrollTo).mockClear()
        limit.abort()
        expect(window.scrollTo).not.toHaveBeenCalled()
      })
    })

    it("should handle errors gracefully", async () => {
      // Mock scrollTo to throw
      window.scrollTo = vi.fn().mockImplementation(() => {
        throw new Error("Scroll failed")
      })

      const config = { ...defaultConfig, scrollStrategy: "instant" as const }

      // Should reject with structured error object
      await expect(extractContentWithLoading(config)).rejects.toHaveProperty(
        "error"
      )
    })
  })
})
