import { isSettledPage } from "@/lib/content-extractor"
import { textWeight } from "@/lib/text-utils"
import { MergedText } from "./text-merge"

/** What scrolling through a page brought. */
export interface Harvest {
  /** All text the page showed on the way. Absent when it never changed. */
  shown?: string
  /** The page went on when the time or the room ran out. */
  more: boolean
  steps: number
}

interface HarvestOptions {
  /** Reads the text on the page now. */
  read: () => string
  /** The text is an article, so nothing is waiting below it. */
  isArticle: (text: string) => boolean
  signal: AbortSignal
  /** Goes on from where the last harvest of this page stopped. */
  resume?: HarvestPosition
}

export interface HarvestPosition {
  merged: MergedText
  top: number
}

/** How long a page that is still loading must stay still, and at most. */
const LOADED_STILL_MS = 400
const MOVED_STILL_MS = 1000
const READY_LIMIT_MS = 4000
/** So little text on a page run by scripts is a shell waiting for the rest. */
const SHELL_CHARS = 1500
/** How long the bottom of a page is watched for a first sign of more. */
const PROBE_MS = 900
/** How long a page known to go on may take to bring its next part. */
const NEXT_PART_MS = 1500
/** Lets a list that swaps its rows draw them. */
const DRAW_MS = 60
const STEP = 0.8
/** Less new text than this at the end of a page is an advert or a counter. */
const MIN_PART_CHARS = 200
const SCROLLABLE = 200
/** About 40,000 words. A feed has no end, and no model reads more than this. */
export const MAX_HARVEST_CHARS = 200_000

const pause = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) return resolve()
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener("abort", done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener("abort", done, { once: true })
  })

/** Text worth reading. A clock that ticks or a counter is not. */
const MIN_NEW_WEIGHT = 20

const bringsText = ({ addedNodes }: MutationRecord): boolean => {
  let weight = 0
  for (const node of addedNodes) weight += textWeight(node.textContent ?? "")
  return weight >= MIN_NEW_WEIGHT
}

/**
 * Watches the page until `finish` is called or the time is up. A request shows
 * only once it is done, and then the page has yet to draw what it brought.
 */
const watchPage = (
  limit: number,
  signal: AbortSignal,
  onChange: (change: "text" | "other" | "request", finish: () => void) => void
): Promise<void> => {
  const stop = new AbortController()
  const onAbort = () => stop.abort()
  signal.addEventListener("abort", onAbort, { once: true })
  if (signal.aborted) stop.abort()
  const observer = new MutationObserver((records) =>
    onChange(records.some(bringsText) ? "text" : "other", onAbort)
  )
  const requests =
    typeof PerformanceObserver === "undefined"
      ? undefined
      : new PerformanceObserver((list) => {
          const fetched = (
            list.getEntries() as PerformanceResourceTiming[]
          ).some(({ initiatorType }) =>
            /^(fetch|xmlhttprequest)$/.test(initiatorType)
          )
          if (fetched) onChange("request", onAbort)
        })
  requests?.observe({ type: "resource" })
  observer.observe(document, {
    childList: true,
    subtree: true
  })
  return pause(limit, stop.signal).finally(() => {
    observer.disconnect()
    requests?.disconnect()
    signal.removeEventListener("abort", onAbort)
  })
}

/** What a page shows in place of text it is still fetching. */
const PLACEHOLDER =
  '[aria-busy="true"],[role="progressbar"],[class*="skeleton" i],[class*="spinner" i]'

const showsPlaceholder = (): boolean =>
  Array.from(document.querySelectorAll<HTMLElement>(PLACEHOLDER)).some(
    (element) => {
      const { width, height, top } = element.getBoundingClientRect()
      return width > 0 && height > 0 && top < window.innerHeight
    }
  )

/**
 * Waits only for a page that has just loaded, or that moved to another address
 * without loading: there a request can be under way that nothing here can see.
 */
const pageReady = async (
  read: () => string,
  signal: AbortSignal
): Promise<void> => {
  if (document.readyState === "loading")
    await new Promise<void>((resolve) => {
      const ready = () => resolve()
      document.addEventListener("DOMContentLoaded", ready, { once: true })
      signal.addEventListener("abort", ready, { once: true })
    })
  if (isSettledPage()) return
  const [load] = performance.getEntriesByType("navigation")
  const still =
    load && new URL(load.name).pathname === window.location.pathname
      ? LOADED_STILL_MS
      : MOVED_STILL_MS
  const end = Date.now() + READY_LIMIT_MS
  const mayBeShell = document.scripts.length > 0
  let quiet = false
  while (!signal.aborted && Date.now() < end && !quiet) {
    quiet = true
    await watchPage(still, signal, (change, finish) => {
      if (change === "other") return
      quiet = false
      finish()
    })
    /** A change ends the watch at once, so the next one starts it afresh. */
    if (!quiet) await pause(DRAW_MS, signal)
    else if (showsPlaceholder() || (mayBeShell && read().length < SHELL_CHARS))
      quiet = false
  }
}

/** The page itself, or the box that scrolls in place of it. */
const findScroller = (): Element | undefined => {
  const page = document.scrollingElement ?? document.documentElement
  if (page.scrollHeight - window.innerHeight > SCROLLABLE) return page
  let widest: Element | undefined
  for (const element of document.body?.querySelectorAll("*") ?? []) {
    if (
      element.scrollHeight - element.clientHeight <= SCROLLABLE ||
      element.clientHeight < window.innerHeight / 2 ||
      element.clientWidth < window.innerWidth * 0.4 ||
      element.clientWidth <= (widest?.clientWidth ?? 0) ||
      !/^(auto|scroll|overlay)$/.test(getComputedStyle(element).overflowY)
    )
      continue
    widest = element
  }
  return widest
}

/**
 * Words of a button that brings more of the same page. The whole label has to
 * match, so nothing that buys, sends or opens something is ever pressed.
 */
const MORE_LABEL =
  /^(?:(?:load|show|view|see) (?:\d+ )?more(?: (?:posts|results|comments|replies|items|stories|articles|products))?|more (?:results|posts|comments)|mehr (?:laden|anzeigen)|(?:cargar|mostrar|ver) más|(?:charger|afficher|voir) plus|(?:carica|mostra) altr[oi]|(?:もっと見る|さらに表示|もっと読み込む)|(?:показать|загрузить) (?:ещё|еще|больше)|(?:加载|查看|显示)更多|और (?:देखें|लोड करें))[\s.…]*$/iu

const moreButton = (pressed: WeakSet<Element>): HTMLElement | undefined => {
  const buttons = document.querySelectorAll<HTMLElement>(
    'button,[role="button"]:not(a)'
  )
  return Array.from(buttons)
    .reverse()
    .find(
      (button) =>
        !pressed.has(button) &&
        !button.closest(
          "a[href],form,nav,footer,dialog,[role=dialog],[aria-haspopup]"
        ) &&
        /** With a `form` attribute it submits a form it is not inside of. */
        !button.matches(':disabled,[aria-disabled="true"],[form]') &&
        button.offsetHeight > 0 &&
        MORE_LABEL.test((button.textContent ?? "").replace(/\s+/g, " ").trim())
    )
}

/**
 * Whether rows are gone that the reading before still had. Names and prices are
 * as short as a clock or a counter, so for those `readBack` returns to where
 * they were: rows are there again, and a clock has moved on.
 */
const lostRows = async (
  before: string,
  after: string,
  readBack: () => Promise<string>
): Promise<boolean> => {
  const lines = before.split("\n").filter((line) => line.trim())
  const kept = new Set(after.split("\n"))
  const lost = lines.filter((line) => !kept.has(line))
  if (lost.length < 2) return false
  const isLong = (line: string) => textWeight(line) >= MIN_NEW_WEIGHT
  const longLost = lost.filter(isLong).length
  if (longLost >= 2 && longLost > lines.filter(isLong).length * 0.1) return true
  const back = new Set((await readBack()).split("\n"))
  return lost.filter((line) => back.has(line)).length >= 2
}

/**
 * Reads what a page keeps back until it is scrolled to.
 *
 * Most pages hold all their text from the start, so the bottom is looked at
 * once and nothing more happens. A page that grows is followed down. One that
 * drops its upper rows on the way is walked a screen at a time and read at
 * each stop, as no single moment has all of it.
 *
 * `position` is where to go on; the caller keeps it with the page.
 */
export const harvestPage = async ({
  read,
  isArticle,
  signal,
  resume
}: HarvestOptions): Promise<Harvest & { position?: HarvestPosition }> => {
  await pageReady(read, signal)
  const unchanged = { more: false, steps: 0 }
  /** A tab in the background neither draws nor loads what comes into view. */
  if (signal.aborted || document.hidden) return unchanged
  let text = read()
  if (!resume && isArticle(text)) return unchanged
  const pressed = new WeakSet<Element>()
  const scroller = findScroller()
  if (!scroller && !moreButton(pressed)) return unchanged

  const box = scroller ?? document.documentElement
  const { scrollTop: startTop, scrollLeft: left } = box
  const goTo = (top: number) => box.scrollTo({ top, left, behavior: "instant" })
  const readAt = async (top: number) => {
    goTo(top)
    await pause(DRAW_MS, signal)
    return read()
  }
  const isAtEnd = () => box.scrollTop + box.clientHeight >= box.scrollHeight - 5
  /** A button that brought more once is pressed again without a wait. */
  let buttonWorks = false
  /** The page did something at its end, so more may be on its way. */
  let stirred = false
  /** Waits for more below, then presses the page's own button for it. */
  const nextPart = async (limit: number): Promise<boolean> => {
    const height = box.scrollHeight
    let came = false
    const wait = (ms: number) =>
      watchPage(ms, signal, (change, finish) => {
        stirred = true
        if (change !== "text" && box.scrollHeight <= height) return
        came = true
        finish()
      })
    await wait(buttonWorks ? DRAW_MS : limit)
    if (came || signal.aborted) return came
    const button = moreButton(pressed)
    if (!button) return false
    pressed.add(button)
    button.click()
    /** Rows the page already had are shown at once, before a watch can start. */
    came = box.scrollHeight > height
    if (!came) await wait(NEXT_PART_MS)
    buttonWorks = came
    if (came) pressed.delete(button)
    return came
  }

  let steps = 0
  const merged = resume?.merged ?? new MergedText()
  /** Going on allows as much again as the first time. */
  const room = merged.length + MAX_HARVEST_CHARS
  let more = false
  let changed = resume !== undefined
  try {
    if (resume) goTo(resume.top)
    else {
      const height = box.scrollHeight
      goTo(height)
      steps++
      const came =
        box.scrollHeight > height ||
        (await nextPart(PROBE_MS)) ||
        (stirred && (await nextPart(PROBE_MS)))
      if (!came) {
        /** Text that is swapped in place adds no height. */
        if (!(await lostRows(text, read(), () => readAt(startTop))))
          return { ...unchanged, steps }
      }
      changed = true
      goTo(0)
    }
    await pause(DRAW_MS, signal)
    text = read()
    merged.add(text)

    /** Rows seen to go are read a screen at a time; others wait in the page. */
    let walking = resume !== undefined
    /** Where the last visit to the end stood, to tell a feed from a ticker. */
    let reached = { length: 0, height: 0 }
    let idle = 0
    while (true) {
      if (signal.aborted || merged.length > room) {
        more = true
        break
      }
      const top = box.scrollTop
      steps++
      const next = await readAt(
        walking ? top + box.clientHeight * STEP : box.scrollHeight
      )
      if (!walking) {
        const bottom = box.scrollTop
        if (await lostRows(text, next, () => readAt(top))) {
          walking = true
          text = await readAt(top)
          merged.add(text)
          continue
        }
        if (box.scrollTop !== bottom) goTo(bottom)
      }
      text = next
      merged.add(text)
      if (!isAtEnd()) continue
      const grew =
        box.scrollHeight > reached.height ||
        merged.length - reached.length >= MIN_PART_CHARS
      reached = { length: merged.length, height: box.scrollHeight }
      idle = grew ? 0 : idle + 1
      if (idle > 1 || !(await nextPart(NEXT_PART_MS))) {
        more = signal.aborted
        break
      }
    }
    return {
      shown: merged.toString(),
      more,
      steps,
      position: { merged, top: box.scrollTop }
    }
  } finally {
    if (changed || box.scrollTop !== startTop) goTo(startTop)
  }
}
