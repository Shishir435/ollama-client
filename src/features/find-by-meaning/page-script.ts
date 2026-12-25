import {
  collectPassages,
  type Passage,
  passageRange,
  passageRanges
} from "./passages"

/** The part that runs in the page: reads its passages and paints matches. */

export const PORT_NAME = "find-by-meaning"

export interface PagePassage {
  id: number
  text: string
  /** The heading it stands under, which `text` may start with. */
  heading: string
  /** Menus, footers and footnotes. */
  minor: boolean
  /** Distance from the middle of the window, in pixels. */
  away: number
}

export interface PaintRequest {
  type: "paint"
  /** The reading the ids belong to; an older one is ignored. */
  version: number
  ids: number[]
  words: string[]
  current?: number
  /**
   * `asked` always scrolls to the current match. `auto` follows a better match
   * found while reading, unless the reader has moved the page meanwhile.
   */
  reveal?: "asked" | "auto"
}

export interface PageReading {
  type: "reading"
  version: number
  passages: PagePassage[]
  /** The page's own statement of its language, often missing. */
  lang: string
}

/** An embedded frame has loaded, so there may be more to read. */
interface FramesLoaded {
  type: "frames"
}

/** Asks to be read. Nothing is, until the panel allows this very address. */
interface PageAddress {
  type: "address"
  /** Empty when the page cannot tell. */
  url: string
}

export type PageMessage = PageReading | FramesLoaded | PageAddress

/** The answer. A refused page keeps the port, to ask again elsewhere. */
export interface AccessReply {
  type: "access"
  url: string
  allowed: boolean
}

/**
 * Also sent into frames on its own, so it must not use anything around it. A frame
 * written by its parent page has no address of its own and takes the parent's.
 * It must not be asked for its base address, which its content can set freely.
 */
export const describeFrame = (): { url?: string; type: string } => {
  const type = document.contentType
  let view: Window = window
  try {
    while (/^(about|blob):/.test(view.location.href) && view !== view.parent)
      view = view.parent
    return { url: view.location.href, type }
  } catch {
    /** A sandboxed frame cannot see its parent, so it stays unread. */
    return { type }
  }
}

const FRAMES_MS = 300
const RECHECK_MS = 600
/** A page that never stops changing is still read again this often. */
const RECHECK_LIMIT_MS = 3000
const ALL = "olc-find"
const CURRENT = "olc-find-current"
const WORD = "olc-find-word"
const MOVES = ["wheel", "touchmove", "keydown", "pointerdown"] as const

/** What a script changes to show or hide text that is already there. */
const WATCHED: MutationObserverInit = {
  childList: true,
  characterData: true,
  subtree: true,
  attributeFilter: ["class", "hidden", "open", "style"],
  attributeOldValue: true
}

const hiding = (style: string | null) =>
  (style?.match(/\b(display|visibility)\s*:[^;]*/g) ?? []).join()

/** Moving or fading an element writes its style all the time; that is ignored. */
const canChangeText = (record: MutationRecord): boolean =>
  record.attributeName !== "style" ||
  hiding(record.oldValue) !==
    hiding((record.target as Element).getAttribute("style"))

const sameNodes = (before: Passage[], after: Passage[]): boolean =>
  after.every((passage, index) =>
    passage.pieces.every(
      ({ node }, at) => node === before[index]?.pieces[at]?.node
    )
  )

let selected = false

/** The page's own scripts can list highlights too; only ours are touched. */
const clear = () => {
  if (selected) getSelection()?.removeAllRanges()
  selected = false
  for (const name of [ALL, CURRENT, WORD]) CSS.highlights?.delete(name)
}

const wordRanges = (passage: Passage, words: string[]): Range[] => {
  if (!words.length) return []
  const pattern = words
    .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("|")
  return Array.from(passage.raw.matchAll(new RegExp(pattern, "giu")), (match) =>
    passageRange(passage, match.index, match.index + match[0].length)
  ).filter((range) => range !== undefined)
}

const reveal = (range: Range) => {
  range.startContainer.parentElement?.scrollIntoView({
    block: "center",
    behavior: "instant"
  })
  const { top, bottom } = range.getBoundingClientRect()
  if (top < 0 || bottom > innerHeight)
    scrollBy({ top: top - innerHeight / 3, behavior: "instant" })
}

const paint = (
  passages: Passage[],
  { ids, words, current }: PaintRequest
): Range | undefined => {
  clear()
  const found = ids.flatMap((id) => passages[id] ?? [])
  const now = current === undefined ? undefined : passages[current]
  if (CSS.highlights && typeof Highlight === "function") {
    const show = (name: string, priority: number, ranges: Range[]) => {
      const highlight = new Highlight(...ranges)
      highlight.priority = priority
      CSS.highlights.set(name, highlight)
    }
    const strong = now ? passageRanges(now) : []
    show(ALL, 0, found.flatMap(passageRanges))
    show(CURRENT, 1, strong)
    show(
      WORD,
      2,
      found.flatMap((passage) => wordRanges(passage, words))
    )
    return strong[0]
  }
  /** Firefox before 140 has no highlights: select the current match instead. */
  const range = now && passageRange(now)
  if (range) {
    const selection = getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
    selected = true
  }
  return range
}

const distance = (passage: Passage): number => {
  const box = passage.pieces.find((piece) => piece.node)?.node?.parentElement
  return Math.abs((box?.getBoundingClientRect().top ?? 0) - innerHeight / 2)
}

const serve = (port: chrome.runtime.Port) => {
  let passages: Passage[] = []
  let allowed: string | undefined
  let asked: string | undefined
  let version = 0
  let last: string | undefined
  let painted: PaintRequest | undefined
  let moved = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let changedAt = 0
  let textChanged = false
  let framesTimer: ReturnType<typeof setTimeout> | undefined
  const listening = new AbortController()

  const watch = (root: Document | ShadowRoot) => {
    observer.observe(root, WATCHED)
    /** The event of an embedded frame does not bubble, nor leave its root. */
    root.addEventListener("load", onLoad, {
      capture: true,
      signal: listening.signal
    })
  }
  const onLoad = ({ target }: Event) => {
    if (!/^I?FRAME$/i.test((target as Node).nodeName)) return
    framesTimer ??= setTimeout(() => {
      framesTimer = undefined
      port.postMessage({ type: "frames" } satisfies FramesLoaded)
    }, FRAMES_MS)
  }

  const read = () => {
    timer = undefined
    changedAt = 0
    /** A page can change its address without loading, and has to ask again. */
    const { url = "" } = describeFrame()
    if (url !== allowed) {
      if (url === asked) return
      asked = url
      port.postMessage({ type: "address", url } satisfies PageAddress)
      return
    }
    asked = url
    const before = passages
    const found = collectPassages(document.body ?? document.documentElement)
    passages = found.passages
    for (const root of found.shadowRoots) watch(root)
    const redrawn = textChanged || !sameNodes(before, passages)
    textChanged = false
    const content = passages
      .map(({ heading, text }) => `${heading}\n${text}`)
      .join("\n\n")
    if (content === last) {
      /** The same words in new elements: the ids still fit, the paint is gone. */
      if (painted && redrawn) paint(passages, painted)
      return
    }
    last = content
    version++
    port.postMessage({
      type: "reading",
      version,
      lang: document.documentElement.lang,
      passages: passages.map((passage, id) => ({
        id,
        text: passage.text,
        heading: passage.heading,
        minor: passage.minor,
        away: distance(passage)
      }))
    } satisfies PageReading)
  }

  const observer = new MutationObserver((records) => {
    if (!records.some(canChangeText)) return
    textChanged ||= records.some(({ type }) => type !== "attributes")
    const now = Date.now()
    changedAt ||= now
    clearTimeout(timer)
    timer = setTimeout(
      read,
      Math.max(0, Math.min(RECHECK_MS, changedAt + RECHECK_LIMIT_MS - now))
    )
  })
  const onMove = () => {
    moved = true
  }

  /** Closing the panel leaves nothing behind in the page. */
  const leave = () => {
    clearTimeout(timer)
    clearTimeout(framesTimer)
    observer.disconnect()
    listening.abort()
    clear()
  }

  port.onDisconnect.addListener(leave)
  port.onMessage.addListener((request: AccessReply | PaintRequest) => {
    if (request.type === "access") {
      if (request.allowed) allowed = request.url
      else {
        /** The panel dropped the text, so it has to be sent again if allowed. */
        passages = []
        last = painted = undefined
        clear()
      }
      try {
        watch(document)
        read()
      } catch {
        /** The panel says the page cannot be searched instead of waiting for it. */
        leave()
        port.disconnect()
      }
      return
    }
    if (request.version !== version) return
    painted = request
    const target = paint(passages, request)
    if (request.reveal === "asked") moved = false
    if (target && request.reveal && !moved) reveal(target)
  })
  read()
  for (const name of MOVES)
    addEventListener(name, onMove, {
      capture: true,
      passive: true,
      signal: listening.signal
    })
}

export const startPageScript = () => {
  chrome.runtime.onConnect.addListener((port) => {
    if (port.name === PORT_NAME) serve(port)
  })
}
