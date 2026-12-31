import type { Tabs } from "webextension-polyfill"
import { browser, isFirefox } from "@/lib/browser-api"
import { classifyTabAccess } from "@/lib/browser-tab-access"
import {
  rankByKeyword,
  tokenizeForSearch
} from "@/lib/embeddings/keyword-index"
import { logger } from "@/lib/logger"
import { isPdfTabUrl } from "@/lib/pdf-tab/pdf-tab-url"
import { TAB_ACCESS_SETTING } from "@/lib/storage/content-policy-settings"
import { readSetting } from "@/lib/storage/setting-access"
import type { TabReadIssue } from "@/lib/tab-read-issue"
import {
  type DocumentPassage,
  goToPlace,
  type PdfCut,
  readPdfPassages,
  readVideoPassages
} from "./page-documents"
import {
  type AccessReply,
  describeFrame,
  type PageMessage,
  type PageReading,
  type PaintRequest,
  PORT_NAME
} from "./page-script"
import { passageMemory } from "./passage-memory"
import {
  bundledReader,
  multilingualReader,
  type PassageReader
} from "./passage-reader"
import { type FindItem, type FindMatch, passageRanker } from "./rank-passages"
import { type WordsOnly, wordsOnlyReason } from "./search-language"

const SCRIPT = "content-scripts/find-by-meaning.js"
const RERANK_MS = 150
/** Passages with the search's words are read before the ones on screen. */
const LIKELY = 12
const TOP_FRAME = 0
/** Stands for the PDF or the video's captions, listed after the page itself. */
const DOCUMENT = Number.MAX_SAFE_INTEGER

const HIGHLIGHT_CSS = `
::highlight(olc-find) { background-color: #fff3a3 !important; color: #1a1a1a !important; }
::highlight(olc-find-current) { background-color: #ffb347 !important; color: #1a1a1a !important; text-decoration: underline 2px #7a3e00 !important; }
::highlight(olc-find-word) { text-decoration: underline 2px #7a3e00 !important; }
@media (forced-colors: active) {
  ::highlight(olc-find), ::highlight(olc-find-current) { background-color: Highlight !important; color: HighlightText !important; }
}`

/** Why a page cannot be searched. */
export type PageRefusal =
  | "off"
  | "private"
  | "excluded"
  | "restricted"
  | "failed"
  | TabReadIssue

export interface FindProgress {
  matches: FindMatch[]
  /** Passages read for meaning so far, of all there are. */
  read: number
  total: number
  done: boolean
  wordsOnly?: WordsOnly
}

interface SessionEvents {
  onProgress: (progress: FindProgress) => void
  /** The page's text changed. A search under way is then run again. */
  onPageChange: () => void
  /** The page was left, reloaded or closed. */
  onLost: () => void
}

/** The same rules as reading a page for a chat. */
const refusalFor = async (tab: Tabs.Tab): Promise<PageRefusal | undefined> => {
  if (!(await readSetting(TAB_ACCESS_SETTING))) return "off"
  if (tab.incognito) return "private"
  const access = await classifyTabAccess(tab.url)
  return access === "ok" ? undefined : access
}

/** Frames whose address may be read. One bad frame never blocks the page. */
const readableFrames = async (
  tabId: number
): Promise<Map<number, string> | PageRefusal | "pdf"> => {
  const located = await browser.scripting.executeScript({
    target: { tabId, allFrames: true },
    func: describeFrame
  })
  const frames = new Map<number, string>()
  for (const { frameId = TOP_FRAME, result } of located) {
    const { url, type } = (result ?? {}) as { url?: string; type?: string }
    const access = await classifyTabAccess(url)
    if (frameId === TOP_FRAME) {
      if (type === "application/pdf") return "pdf"
      if (access !== "ok") return access
    }
    if (url && access === "ok") frames.set(frameId, url)
  }
  return frames.has(TOP_FRAME) ? frames : "failed"
}

const inject = async (tabId: number, frameIds: number[]): Promise<void> => {
  const target = { tabId, frameIds }
  await Promise.all([
    browser.scripting.executeScript({ target, files: [SCRIPT] }),
    /** Each browser paints highlights in every shadow root from one origin only. */
    browser.scripting.insertCSS({
      target,
      css: HIGHLIGHT_CSS,
      origin: isFirefox() ? "USER" : "AUTHOR"
    })
  ])
}

const withoutHeading = (text: string, heading: string): string =>
  (heading && text.startsWith(heading) && text.slice(heading.length).trim()) ||
  text

const toItems = (
  frameId: number,
  { version, passages }: PageReading
): FindItem[] =>
  passages.map((passage) => ({
    ...passage,
    frameId,
    key: `${frameId}:${version}:${passage.id}`,
    embedText: withoutHeading(passage.text, passage.heading)
  }))

/**
 * What to read first: passages with the search's words, then the ones nearest
 * the reader. Each heading goes just before its first passage.
 */
const readingOrder = (
  query: string,
  pool: FindItem[],
  texts: string[]
): string[] => {
  const likely = new Set(
    rankByKeyword(query, texts)
      .slice(0, LIKELY)
      .map((index) => texts[index])
  )
  const order = new Map<string, number>()
  const put = (text: string, place: number) =>
    order.set(
      text,
      Math.min(place, order.get(text) ?? Number.POSITIVE_INFINITY)
    )
  for (const { embedText, heading, away } of pool) {
    const place = likely.has(embedText) ? -1 : away
    if (heading) put(heading, place - 0.5)
    put(embedText, place)
  }
  return [...order].sort((a, b) => a[1] - b[1]).map(([text]) => text)
}

/** Words worth marking: short Latin ones are mostly "the" and "of". */
const markedWords = (query: string): string[] =>
  tokenizeForSearch(query).filter(
    (word) => word.length > 3 || /[^\p{Script=Latin}\d]/u.test(word)
  )

/** One page, open for searching until it is left or the panel closes. */
export class FindSession {
  private readonly ports = new Map<number, chrome.runtime.Port>()
  private readonly readings = new Map<number, PageReading>()
  private readonly vectors = new Map<string, Map<string, Float32Array>>()
  private items: FindItem[] = []
  private run?: AbortController
  private query = ""
  private lastPaint = ""
  private closed = false
  /** Rounds of looking for new frames run one after another. */
  private joining = Promise.resolve()

  private readonly videoRead = new AbortController()
  private videoAsked = false

  private constructor(
    private readonly tabId: number,
    private readonly url: string,
    private readonly events: SessionEvents
  ) {}

  static async open(
    tabId: number,
    events: SessionEvents
  ): Promise<FindSession | PageRefusal> {
    const tab = await browser.tabs.get(tabId)
    const refusal = await refusalFor(tab)
    if (refusal) return refusal
    const url = tab.url ?? ""
    const session = new FindSession(tabId, url, events)
    try {
      /**
       * What is shown decides: a site can show a page about a file at an
       * address that ends in ".pdf". Only a viewer no script reaches is known
       * by its address.
       */
      const frames = await readableFrames(tabId).catch((error: unknown) => {
        if (isPdfTabUrl(url)) return "pdf" as const
        /** Firefox lets no script into its viewer, so the file must tell. */
        if (isFirefox()) return "maybe-pdf" as const
        throw error
      })
      if (frames === "pdf" || frames === "maybe-pdf") {
        const opened = await session.openPdf({ ...tab, url })
        return frames === "maybe-pdf" &&
          typeof opened === "string" &&
          opened !== "pdf_no_text" &&
          opened !== "pdf_password"
          ? "restricted"
          : opened
      }
      if (typeof frames === "string") return frames
      try {
        await inject(tabId, [...frames.keys()])
      } catch {
        /** An embedded frame can be gone by now, which fails the whole call. */
        for (const frameId of frames.keys())
          if (frameId !== TOP_FRAME) frames.delete(frameId)
        await inject(tabId, [TOP_FRAME])
      }
      await session.connect([...frames.keys()])
      /** For frames that loaded before the page could tell of them. */
      session.joinFrames()
      return session.alive ? session : "failed"
    } catch (error) {
      session.close()
      logger.warn("Could not open the page for searching", "FindOnPage", {
        error
      })
      return "restricted"
    }
  }

  get alive(): boolean {
    return !this.closed && (this.ports.has(TOP_FRAME) || this.isPdf)
  }

  private isPdf = false
  /** Set for a PDF too long to read whole. */
  cutAt?: PdfCut

  private async openPdf(tab: {
    url: string
    title?: string
    incognito?: boolean
  }): Promise<FindSession | PageRefusal> {
    const read = await readPdfPassages(tab)
    if (typeof read === "string") return read
    this.isPdf = true
    this.cutAt = read.cutAt
    this.addDocument(read.passages)
    return this
  }

  private addDocument(passages: DocumentPassage[]) {
    this.readings.set(DOCUMENT, {
      type: "reading",
      version: 1,
      lang: "",
      passages
    })
    this.refresh()
  }

  /**
   * Reading captions can open the transcript in the page, so it waits until
   * something is searched for.
   */
  private async addVideo(): Promise<void> {
    if (this.videoAsked || this.isPdf) return
    this.videoAsked = true
    try {
      const passages = await readVideoPassages(
        this.tabId,
        this.url,
        this.videoRead.signal
      )
      if (!this.closed && passages.length) this.addDocument(passages)
    } catch (error) {
      logger.debug("The video's captions could not be read", "FindOnPage", {
        error
      })
    }
  }

  /** Plays the video from a match, or turns the PDF to its page. */
  goTo({ place }: FindItem): void {
    if (!place || this.closed) return
    goToPlace(this.tabId, this.url, place).catch((error) =>
      logger.warn("Could not go to the match", "FindOnPage", { error })
    )
  }

  get hasText(): boolean {
    return this.items.length > 0
  }

  /** Waits for the page itself. Its frames join when they answer. */
  private connect(frameIds: number[]): Promise<void> {
    return new Promise((ready) => {
      for (const frameId of frameIds) {
        const port = browser.tabs.connect(this.tabId, {
          frameId,
          name: PORT_NAME
        }) as unknown as chrome.runtime.Port
        this.ports.set(frameId, port)
        port.onMessage.addListener((message: PageMessage) => {
          if (message.type === "frames") return this.joinFrames()
          if (message.type === "address")
            return void this.permit(frameId, port, message.url).then(
              (allowed) => {
                if (allowed || frameId !== TOP_FRAME) return
                port.disconnect()
                lose()
              }
            )
          this.readings.set(frameId, message)
          this.refresh()
          if (frameId === TOP_FRAME) ready()
        })
        const lose = () => {
          if (this.ports.get(frameId) !== port) return
          this.ports.delete(frameId)
          if (this.closed) return
          if (frameId === TOP_FRAME) {
            this.close()
            ready()
            this.events.onLost()
          } else this.forget(frameId)
        }
        port.onDisconnect.addListener(lose)
      }
    })
  }

  /**
   * Lets the page at the other end of this port be read. A frame can load
   * another page after its address was checked and keep its id, but a port ends
   * with the page it was opened to. A refused frame keeps its port, since it
   * can move on to an allowed address without loading.
   */
  private async permit(
    frameId: number,
    port: chrome.runtime.Port,
    url: string
  ): Promise<boolean> {
    const access = await classifyTabAccess(url).catch(() => "restricted")
    const allowed = access === "ok"
    if (this.ports.get(frameId) !== port) return allowed
    if (!allowed) this.forget(frameId)
    port.postMessage({ type: "access", url, allowed } satisfies AccessReply)
    return allowed
  }

  private forget(frameId: number) {
    if (this.readings.delete(frameId)) this.refresh()
  }

  /** Adds frames that appeared or loaded another page, under the same rules. */
  private joinFrames() {
    this.joining = this.joining
      .then(async () => {
        if (this.closed) return
        const frames = await readableFrames(this.tabId)
        if (typeof frames === "string") return
        for (const frameId of frames.keys()) {
          if (this.closed) return
          if (this.ports.has(frameId)) continue
          /** Gone again already. */
          const injected = await inject(this.tabId, [frameId]).then(
            () => true,
            () => false
          )
          if (injected && !this.closed) void this.connect([frameId])
        }
      })
      .catch((error) =>
        logger.debug("Could not look for new frames", "FindOnPage", { error })
      )
  }

  private refresh() {
    /**
     * The page, then its frames, whichever was read first. Browsers do not
     * tell where in the page a frame stands.
     */
    this.items = [...this.readings]
      .sort(([a], [b]) => a - b)
      .flatMap(([frameId, reading]) => toItems(frameId, reading))
    this.lastPaint = ""
    this.events.onPageChange()
    if (this.query) void this.search(this.query)
  }

  private vectorsOf(route: string): Map<string, Float32Array> {
    const known = this.vectors.get(route) ?? new Map<string, Float32Array>()
    this.vectors.set(route, known)
    return known
  }

  /** Words first, at once; then meaning, starting with likely and nearby text. */
  async search(query: string): Promise<void> {
    this.run?.abort()
    const run = new AbortController()
    this.run = run
    this.query = query
    if (!query || this.closed) return
    void this.addVideo()
    const { signal } = run
    const { items } = this
    const pool = items.filter((item) => !item.minor)
    const texts = [...new Set(pool.map((item) => item.embedText))]
    const rank = passageRanker(query, items)
    let reader: PassageReader | undefined
    let vectors = new Map<string, Float32Array>()
    let shown = 0
    const show = (done: boolean, wordsOnly?: WordsOnly) => {
      if (signal.aborted) return
      shown = performance.now()
      this.events.onProgress({
        matches: rank(vectors, reader?.query, reader?.limits),
        read: texts.filter((text) => vectors.has(text)).length,
        total: texts.length,
        done,
        ...(wordsOnly && { wordsOnly })
      })
    }
    const wordsOnly = await wordsOnlyReason(
      query,
      this.readings.get(TOP_FRAME)?.lang,
      () => pool.map((item) => item.text).join(" ")
    )
    if (signal.aborted) return
    show(false)
    try {
      reader = wordsOnly
        ? await multilingualReader(query, signal)
        : await bundledReader(query, signal)
      if (!reader) return show(true, wordsOnly)
      const { route, lanes, texts: atOnce, read } = reader
      vectors = this.vectorsOf(route)
      const memoryKey = (text: string) => (route ? `${route}\n${text}` : text)
      for (const text of [...texts, ...pool.map((item) => item.heading)]) {
        const known = vectors.has(text)
          ? undefined
          : passageMemory.get(memoryKey(text))
        if (known) vectors.set(text, known)
      }
      show(false)
      const queue = readingOrder(query, pool, texts).filter(
        (text) => !vectors.has(text)
      )
      await Promise.all(
        Array.from({ length: lanes }, async () => {
          while (queue.length) {
            const batch = queue.splice(0, atOnce)
            const meanings = await read(batch, signal)
            batch.forEach((text, index) => {
              const vector = Float32Array.from(meanings[index])
              vectors.set(text, vector)
              passageMemory.set(memoryKey(text), vector)
            })
            if (performance.now() - shown > RERANK_MS) show(false)
          }
        })
      )
      show(true)
    } catch (error) {
      if (signal.aborted) return
      /** Stops the other passages in flight, and keeps what the words found. */
      logger.warn("Could not read the page for meaning", "FindOnPage", {
        error
      })
      reader = undefined
      show(true, wordsOnly ?? "model")
      run.abort()
    }
  }

  paint(
    matches: FindMatch[],
    current?: FindMatch,
    reveal?: PaintRequest["reveal"]
  ): void {
    const key = [
      this.query,
      current?.item.key,
      ...matches.map((match) => match.item.key)
    ].join("|")
    if (key === this.lastPaint && !reveal) return
    this.lastPaint = key
    const words = markedWords(this.query)
    for (const [frameId, port] of this.ports) {
      const version = this.readings.get(frameId)?.version
      if (version === undefined) continue
      port.postMessage({
        type: "paint",
        version,
        words,
        ids: matches
          .filter(({ item }) => item.frameId === frameId)
          .map(({ item }) => item.id),
        ...(current?.item.frameId === frameId && {
          current: current.item.id,
          reveal
        })
      } satisfies PaintRequest)
    }
  }

  close(): void {
    this.closed = true
    this.videoRead.abort()
    this.run?.abort()
    for (const port of this.ports.values()) port.disconnect()
    this.ports.clear()
  }
}
