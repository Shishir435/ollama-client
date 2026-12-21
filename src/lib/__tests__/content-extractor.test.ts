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
    beforeEach(() => {
      vi.useFakeTimers()
    })

    afterEach(() => {
      vi.useRealTimers()
      vi.restoreAllMocks()
    })

    it("restores fetch and XMLHttpRequest.open after settling", async () => {
      const originalFetch = window.fetch
      const originalOpen = XMLHttpRequest.prototype.open

      const promise = waitForNetworkIdle(1000, 100)
      expect(window.fetch).not.toBe(originalFetch)
      expect(XMLHttpRequest.prototype.open).not.toBe(originalOpen)

      await vi.advanceTimersByTimeAsync(100)
      await promise

      expect(window.fetch).toBe(originalFetch)
      expect(XMLHttpRequest.prototype.open).toBe(originalOpen)
    })

    it("installs the patch once for concurrent waiters", async () => {
      const originalFetch = window.fetch
      const originalOpen = XMLHttpRequest.prototype.open

      const first = waitForNetworkIdle(1000, 5000)
      const patchedFetch = window.fetch
      const patchedOpen = XMLHttpRequest.prototype.open
      expect(patchedFetch).not.toBe(originalFetch)

      const second = waitForNetworkIdle(300, 5000)
      // The second waiter must not adopt the first waiter's wrapper as its
      // "original" — that is what left a permanent wrapper chain behind.
      expect(window.fetch).toBe(patchedFetch)
      expect(XMLHttpRequest.prototype.open).toBe(patchedOpen)

      await vi.advanceTimersByTimeAsync(300)
      await second

      // Out-of-order settle: the earlier waiter still needs instrumentation.
      expect(window.fetch).toBe(patchedFetch)

      await vi.advanceTimersByTimeAsync(700)
      await first

      expect(window.fetch).toBe(originalFetch)
      expect(XMLHttpRequest.prototype.open).toBe(originalOpen)
    })

    it("resets every waiter's idle timer from the single patch", async () => {
      const settled: string[] = []
      const first = waitForNetworkIdle(10_000, 200).then(() =>
        settled.push("first")
      )
      const second = waitForNetworkIdle(10_000, 200).then(() =>
        settled.push("second")
      )

      await vi.advanceTimersByTimeAsync(150)
      new XMLHttpRequest().open("GET", "https://example.com/")

      // One request, two waiters: both idle timers restart, so neither settles
      // at the deadline it had before the request.
      await vi.advanceTimersByTimeAsync(100)
      expect(settled).toEqual([])

      await vi.advanceTimersByTimeAsync(150)
      await Promise.all([first, second])
      expect(settled).toHaveLength(2)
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
      vi.restoreAllMocks()
    })

    it("should extract content with basic config", async () => {
      const result = await extractContentWithLoading(defaultConfig)

      expect(result.metrics).toBeDefined()
      expect(result.logEntry).toBeDefined()
      expect(result.metrics.site).toBeDefined()
    })

    it("should execute scroll strategy", async () => {
      const config = { ...defaultConfig, scrollStrategy: "instant" as const }

      const promise = extractContentWithLoading(config)
      await vi.runAllTimersAsync()
      const result = await promise

      expect(window.scrollTo).toHaveBeenCalled()
      expect(result.metrics.scrollSteps).toBeGreaterThan(0)
    })

    it("should handle mutation observer", async () => {
      const config = { ...defaultConfig, mutationObserverTimeout: 100 }

      const promise = extractContentWithLoading(config)

      // Trigger mutation
      document.body.appendChild(document.createElement("div"))

      await vi.runAllTimersAsync()
      const result = await promise

      expect(result.metrics.mutationsDetected).toBeDefined()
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
