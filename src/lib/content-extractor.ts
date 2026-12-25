import { getErrorMessage } from "@/lib/error-utils"
import { logger } from "@/lib/logger"
import { isRegexUrlPattern } from "@/lib/url-exclusion-pattern"
import { matchesUserPattern, profilePatternMatchesUrl } from "@/lib/url-pattern"
import type {
  ContentExtractionConfig,
  ExtractionLogEntry,
  ExtractionMetrics
} from "@/types"

/**
 * Recent extraction logs, module-local to the content-script world.
 * Previously stashed on `window.__providerExtractionLogs`; kept off the
 * window so nothing about extraction behavior is discoverable from page
 * context and the global namespace stays clean.
 */
const MAX_EXTRACTION_LOGS = 50
const extractionLogs: ExtractionLogEntry[] = []

const recordExtractionLog = (entry: ExtractionLogEntry): void => {
  extractionLogs.push(entry)
  if (extractionLogs.length > MAX_EXTRACTION_LOGS) {
    extractionLogs.shift()
  }
}

/** Read-only snapshot of recent extraction logs (debug tooling). */
export const getExtractionLogs = (): ExtractionLogEntry[] => [...extractionLogs]

/**
 * Extract domain from URL for site matching
 */
export const extractDomain = (url: string): string => {
  try {
    const urlObj = new URL(url)
    return urlObj.hostname.replace(/^www\./, "")
  } catch {
    return ""
  }
}

/**
 * Reading options share their pattern with the site's context rule, so a
 * wildcard pattern (`*.example.com`, `example.com/docs/*`) matches exactly as
 * that rule does. Regular expressions keep their guarded, match-anywhere
 * behaviour, and other plain patterns match either way so none matches less.
 */
const matchesSiteOverridePattern = (
  url: string,
  domain: string,
  pattern: string
): boolean => {
  const legacy = () =>
    matchesUserPattern(url, pattern) || matchesUserPattern(domain, pattern)
  if (isRegexUrlPattern(pattern)) return legacy()
  if (pattern.includes("*")) return profilePatternMatchesUrl(pattern, url)
  return profilePatternMatchesUrl(pattern, url) || legacy()
}

/**
 * Find matching site override for a URL
 */
export const findMatchingSiteOverride = (
  url: string,
  siteOverrides: Record<string, Partial<ContentExtractionConfig>>
): Partial<ContentExtractionConfig> | null => {
  const domain = extractDomain(url)

  // Exact domain match
  if (siteOverrides[domain]) {
    return siteOverrides[domain]
  }

  for (const [pattern, config] of Object.entries(siteOverrides)) {
    if (matchesSiteOverridePattern(url, domain, pattern)) return config
  }

  return null
}

/**
 * Get effective configuration for a URL
 * Priority: Site override > Global config > Defaults
 */
export const getEffectiveConfig = (
  url: string,
  globalConfig: ContentExtractionConfig,
  defaults: ContentExtractionConfig
): ContentExtractionConfig => {
  const siteOverride = findMatchingSiteOverride(url, globalConfig.siteOverrides)

  return {
    ...defaults,
    ...globalConfig,
    ...siteOverride,
    // Preserve siteOverrides from global config
    siteOverrides: globalConfig.siteOverrides
  }
}

/**
 * Detect common patterns on the page for logging/feedback
 */
export const detectPagePatterns = (): string[] => {
  const patterns: string[] = []

  // Infinite scroll detection
  const scrollContainers = document.querySelectorAll(
    '[data-scroll-container], [class*="infinite"], [class*="lazy"]'
  )
  if (scrollContainers.length > 0) {
    patterns.push("infinite-scroll")
  }

  // Lazy loading detection
  const lazyImages = document.querySelectorAll('img[loading="lazy"]')
  if (lazyImages.length > 5) {
    patterns.push("lazy-loaded-images")
  }

  // Dynamic content detection
  const reactRoot = document.querySelector('[data-reactroot], [id*="root"]')
  if (reactRoot) {
    patterns.push("react-spa")
  }

  // Modal/tabbed content
  const modals = document.querySelectorAll('[role="dialog"], [class*="modal"]')
  if (modals.length > 0) {
    patterns.push("modal-content")
  }

  // Expandable sections
  const expandables = document.querySelectorAll(
    'details, [aria-expanded], [class*="collapse"], [class*="expand"]'
  )
  if (expandables.length > 3) {
    patterns.push("expandable-content")
  }

  // Intersection Observer usage (common lazy loading pattern)
  if (window.IntersectionObserver) {
    patterns.push("intersection-observer-available")
  }

  return patterns
}

/**
 * Reports each request the page finishes, through one observer shared by every
 * extraction that is waiting. A content script runs in its own world, so a
 * patched `fetch` there never sees the page's requests; resource timing does.
 * It reports a request only once it is done, so one that stays silent for longer
 * than the idle time goes unseen.
 */
type NetworkActivityListener = () => void

const networkActivityListeners = new Set<NetworkActivityListener>()
let resourceObserver: PerformanceObserver | null = null

const notifyNetworkActivity = (): void => {
  /** A copy, so a listener that removes itself cannot disturb the loop. */
  for (const listener of Array.from(networkActivityListeners)) listener()
}

const addNetworkActivityListener = (
  listener: NetworkActivityListener
): (() => void) => {
  networkActivityListeners.add(listener)
  if (!resourceObserver && typeof PerformanceObserver !== "undefined") {
    resourceObserver = new PerformanceObserver(notifyNetworkActivity)
    resourceObserver.observe({ type: "resource" })
  }

  return () => {
    networkActivityListeners.delete(listener)
    if (networkActivityListeners.size === 0) {
      resourceObserver?.disconnect()
      resourceObserver = null
    }
  }
}

/**
 * Wait for network idle
 */
export const waitForNetworkIdle = (
  timeout: number,
  minIdleTime: number = 200
): Promise<void> => {
  return new Promise((resolve) => {
    let idleTimer: ReturnType<typeof setTimeout> | null = null
    let timeoutTimer: ReturnType<typeof setTimeout> | null = null
    let lastActivity = Date.now()
    let settled = false
    let removeActivityListener: (() => void) | null = null

    const cleanupAndResolve = () => {
      if (settled) return
      settled = true
      if (idleTimer) clearTimeout(idleTimer)
      if (timeoutTimer) clearTimeout(timeoutTimer)
      removeActivityListener?.()
      resolve()
    }

    const resetIdleTimer = () => {
      if (settled) return
      if (idleTimer) clearTimeout(idleTimer)
      lastActivity = Date.now()
      idleTimer = setTimeout(() => {
        if (Date.now() - lastActivity >= minIdleTime) {
          cleanupAndResolve()
        }
      }, minIdleTime)
    }

    removeActivityListener = addNetworkActivityListener(resetIdleTimer)

    // Start idle timer
    resetIdleTimer()

    // Timeout fallback
    timeoutTimer = setTimeout(cleanupAndResolve, timeout)
  })
}

/** How long a page must have been loaded before its silence means it is done. */
const SETTLED_PAGE_AGE_MS = 5000

/** How long a settled page must stay still for the wait to end early. */
const STILL_PAGE_MS = 500

/** Whether a hash is a link to a section here, not a route such as `#/report`. */
const namesSection = (hash: string): boolean => {
  const name = hash.slice(1)
  try {
    return document.getElementById(decodeURIComponent(name)) !== null
  } catch {
    return false
  }
}

/**
 * Whether the page finished loading a while ago and has not moved to another
 * address since. A page that changes its address without a load can still be
 * fetching, and a content script cannot see a request until it is done, so
 * such a page never counts as settled.
 */
export const isSettledPage = (): boolean => {
  const [load] = performance.getEntriesByType(
    "navigation"
  ) as PerformanceNavigationTiming[]
  if (
    !load?.loadEventEnd ||
    performance.now() - load.loadEventEnd < SETTLED_PAGE_AGE_MS
  )
    return false
  const loaded = new URL(load.name)
  const { origin, pathname, search, hash } = window.location
  if (
    loaded.origin + loaded.pathname + loaded.search !==
    origin + pathname + search
  )
    return false
  return loaded.hash === hash || namesSection(hash)
}

const watchDOM = (
  onMutation: (mutations: MutationRecord[]) => void
): (() => void) => {
  const observer = new MutationObserver(onMutation)
  observer.observe(document.body ?? document.documentElement, {
    childList: true,
    subtree: true,
    attributes: false,
    characterData: true
  })
  return () => observer.disconnect()
}

/**
 * Counts DOM changes until the timeout. With `stillFor`, it stops after that
 * long if nothing has changed and no request has finished, and says the page
 * was still; any sign of life brings back the whole wait.
 */
export const observeDOMChanges = (
  timeout: number,
  onMutation?: (mutations: MutationRecord[]) => void,
  stillFor?: number
): Promise<{ changes: number; still: boolean }> => {
  return new Promise((resolve) => {
    let mutationCount = 0
    let stillTimer: ReturnType<typeof setTimeout> | undefined
    const stopWatching = watchDOM((mutations) => {
      clearTimeout(stillTimer)
      mutationCount += mutations.length
      onMutation?.(mutations)
    })
    const stopListening = addNetworkActivityListener(() =>
      clearTimeout(stillTimer)
    )
    const finish = (still: boolean) => {
      clearTimeout(stillTimer)
      clearTimeout(timeoutTimer)
      stopWatching()
      stopListening()
      resolve({ changes: mutationCount, still })
    }
    const timeoutTimer = setTimeout(() => finish(false), timeout)
    if (stillFor !== undefined && stillFor < timeout)
      stillTimer = setTimeout(() => finish(true), stillFor)
  })
}

const SMART_SCROLL_STEPS = 20

/**
 * Steps of at least half a screen, so a page a little taller than the window
 * is not scrolled a few pixels at a time. Every part still comes into view.
 */
const smartStepsFor = (depth: number): number => {
  const distance =
    (document.documentElement.scrollHeight - window.innerHeight) * depth
  const steps = Math.ceil(distance / (window.innerHeight / 2))
  return Math.min(SMART_SCROLL_STEPS, Math.max(1, steps))
}

/**
 * Scroll strategy implementations
 */
export const scrollStrategies = {
  none: async (): Promise<number> => {
    return 0
  },

  instant: async (depth: number): Promise<number> => {
    const maxScroll =
      (document.documentElement.scrollHeight - window.innerHeight) * depth
    window.scrollTo(0, maxScroll)
    return 1
  },

  gradual: async (
    depth: number,
    delay: number,
    onProgress?: (progress: number) => void,
    signal?: AbortSignal
  ): Promise<number> => {
    const maxScroll =
      (document.documentElement.scrollHeight - window.innerHeight) * depth
    const scrollStep = maxScroll / 10 // 10 steps
    let currentScroll = 0
    let steps = 0

    while (currentScroll < maxScroll && !signal?.aborted) {
      currentScroll = Math.min(currentScroll + scrollStep, maxScroll)
      window.scrollTo({
        top: currentScroll,
        behavior: "smooth"
      })
      steps++

      if (onProgress) {
        onProgress(currentScroll / maxScroll)
      }

      await new Promise((resolve) => setTimeout(resolve, delay))
    }

    return steps
  },

  smart: async (
    depth: number,
    delay: number,
    onProgress?: (progress: number) => void,
    signal?: AbortSignal,
    stepCount: number = SMART_SCROLL_STEPS
  ): Promise<number> => {
    // Smart strategy: Use Intersection Observer to detect when content loads
    const maxScroll =
      (document.documentElement.scrollHeight - window.innerHeight) * depth
    const scrollStep = maxScroll / stepCount
    let currentScroll = 0
    let steps = 0
    let lastContentHeight = document.documentElement.scrollHeight

    while (currentScroll < maxScroll && !signal?.aborted) {
      currentScroll = Math.min(currentScroll + scrollStep, maxScroll)
      window.scrollTo({
        top: currentScroll,
        behavior: "smooth"
      })
      steps++

      if (onProgress) {
        onProgress(currentScroll / maxScroll)
      }

      // Wait a bit for lazy loading
      await new Promise((resolve) => setTimeout(resolve, delay))

      // Check if content height increased (new content loaded)
      const newContentHeight = document.documentElement.scrollHeight
      if (newContentHeight > lastContentHeight) {
        // Content loaded, wait a bit more
        await new Promise((resolve) => setTimeout(resolve, delay * 2))
        lastContentHeight = newContentHeight
      }
    }

    return steps
  }
}

/**
 * Enhanced content extraction with lazy loading support. When the signal
 * aborts, the page goes back to where the user left it and is not moved again.
 */
export const extractContentWithLoading = async (
  config: ContentExtractionConfig,
  signal?: AbortSignal
): Promise<{
  content: string
  metrics: ExtractionMetrics
  logEntry: ExtractionLogEntry
}> => {
  const startTime = Date.now()
  const url = window.location.href
  const site = extractDomain(url)
  const detectedPatterns = detectPagePatterns()

  const metrics: ExtractionMetrics = {
    startTime,
    scrollSteps: 0,
    mutationsDetected: 0,
    contentLength: 0,
    config,
    site,
    detectedPatterns
  }

  const errors: string[] = []
  const initialScrollX = window.scrollX
  const initialScrollY = window.scrollY

  logger.info("Starting content extraction", "extractContentWithLoading", {
    site
  })
  logger.verbose("Extraction config", "extractContentWithLoading", { config })
  logger.verbose("Detected patterns", "extractContentWithLoading", {
    detectedPatterns
  })

  let stopWatching = () => {}
  /** Instant, or a page styled to scroll smoothly would animate the way back. */
  const restoreScroll = () =>
    window.scrollTo({
      left: initialScrollX,
      top: initialScrollY,
      behavior: "instant"
    })

  try {
    // Step 1: Wait for initial page load
    if (document.readyState !== "complete") {
      logger.verbose("Waiting for page load", "extractContentWithLoading")
      await new Promise((resolve) => {
        if (document.readyState === "complete") {
          resolve(undefined)
        } else {
          window.addEventListener("load", () => resolve(undefined), {
            once: true
          })
        }
      })
    }
    signal?.throwIfAborted()

    const settled = isSettledPage()
    /** A page that reacts to the scroll may still be loading what it asked for. */
    let mayFinishEarly = settled
    let finishedEarly = false
    stopWatching = watchDOM(() => {
      mayFinishEarly = false
    })

    // Step 2: Scroll and trigger lazy loading
    if (config.scrollStrategy !== "none" && config.enabled) {
      signal?.addEventListener("abort", restoreScroll, { once: true })
      // Always start extraction from top so we scan the full page deterministically.
      window.scrollTo(0, 0)
      await new Promise((resolve) => setTimeout(resolve, 120))
      signal?.throwIfAborted()

      logger.verbose("Executing scroll strategy", "extractContentWithLoading", {
        strategy: config.scrollStrategy
      })
      try {
        metrics.scrollSteps = await scrollStrategies[config.scrollStrategy](
          config.scrollDepth,
          config.scrollDelay,
          (progress) => {
            logger.verbose("Scroll progress", "extractContentWithLoading", {
              percent: (progress * 100).toFixed(0)
            })
          },
          signal,
          settled ? smartStepsFor(config.scrollDepth) : undefined
        )
      } catch (error) {
        const errorMsg = `Scroll error: ${getErrorMessage(error)}`
        errors.push(errorMsg)
        logger.error("Scroll error", "extractContentWithLoading", {
          error: errorMsg
        })
      }
      signal?.throwIfAborted()

      /** So the short wait below also covers what the bottom loads. */
      if (mayFinishEarly)
        window.scrollTo(0, document.documentElement.scrollHeight)
    }
    stopWatching()

    // Step 3: Monitor DOM mutations
    if (config.mutationObserverTimeout > 0 && config.enabled) {
      logger.verbose("Monitoring DOM mutations", "extractContentWithLoading")
      try {
        const watched = await observeDOMChanges(
          config.mutationObserverTimeout,
          (mutations) => {
            logger.verbose("Detected mutations", "extractContentWithLoading", {
              count: mutations.length
            })
          },
          mayFinishEarly ? STILL_PAGE_MS : undefined
        )
        metrics.mutationsDetected = watched.changes
        finishedEarly = watched.still
      } catch (error) {
        const errorMsg = `Mutation observer error: ${getErrorMessage(error)}`
        errors.push(errorMsg)
        logger.error("Mutation observer error", "extractContentWithLoading", {
          error: errorMsg
        })
      }
    }

    // Step 4: Wait for network idle
    if (config.networkIdleTimeout > 0 && config.enabled) {
      logger.verbose("Waiting for network idle", "extractContentWithLoading")
      try {
        await waitForNetworkIdle(config.networkIdleTimeout)
        logger.verbose("Network idle detected", "extractContentWithLoading")
      } catch (error) {
        const errorMsg = `Network idle error: ${getErrorMessage(error)}`
        errors.push(errorMsg)
        logger.error("Network idle error", "extractContentWithLoading", {
          error: errorMsg
        })
      }
    }

    signal?.throwIfAborted()

    // Step 5: Final scroll to bottom to ensure all content is loaded
    if (config.scrollStrategy !== "none" && config.enabled && !finishedEarly) {
      window.scrollTo(0, document.documentElement.scrollHeight)
      await new Promise((resolve) => setTimeout(resolve, 500))
      signal?.throwIfAborted()
    }

    // Step 6: Clone document for Readability (will be done in index.ts)
    // Restore user's prior scroll position after extraction to avoid visual jump.
    restoreScroll()

    metrics.endTime = Date.now()
    metrics.duration = metrics.endTime - metrics.startTime

    const logEntry: ExtractionLogEntry = {
      timestamp: Date.now(),
      url,
      site,
      metrics: { ...metrics },
      config,
      detectedPatterns,
      ...(errors.length > 0 && { errors })
    }

    // Log comprehensive metrics
    logger.info("Extraction completed", "extractContentWithLoading", {
      duration: `${metrics.duration}ms`
    })
    logger.verbose("Extraction metrics", "extractContentWithLoading", {
      duration: `${metrics.duration}ms`,
      scrollSteps: metrics.scrollSteps,
      mutationsDetected: metrics.mutationsDetected,
      detectedPatterns: metrics.detectedPatterns,
      site,
      config: {
        scrollStrategy: config.scrollStrategy,
        scrollDepth: `${(config.scrollDepth * 100).toFixed(0)}%`,
        scrollDelay: `${config.scrollDelay}ms`
      }
    })

    recordExtractionLog(logEntry)

    return {
      content: "", // Will be filled by Readability in index.ts
      metrics,
      logEntry
    }
  } catch (error) {
    const errorMsg = `Extraction error: ${getErrorMessage(error)}`
    errors.push(errorMsg)
    logger.error("Extraction error", "extractContentWithLoading", {
      error: errorMsg
    })

    metrics.endTime = Date.now()
    metrics.duration = metrics.endTime - metrics.startTime

    const logEntry: ExtractionLogEntry = {
      timestamp: Date.now(),
      url,
      site,
      metrics: { ...metrics },
      config,
      detectedPatterns,
      errors
    }

    recordExtractionLog(logEntry)

    throw {
      error,
      metrics,
      logEntry
    }
  } finally {
    stopWatching()
    signal?.removeEventListener("abort", restoreScroll)
  }
}
