import { browser } from "@/lib/browser-api"
import { watchTabAccess } from "@/lib/browser-tab-access"
import { queryCurrentPageTab } from "@/lib/current-page"
import {
  type FindProgress,
  FindSession,
  type PageRefusal
} from "./find-session"
import type { PdfCut } from "./page-documents"
import { passageMemory } from "./passage-memory"
import type { FindMatch } from "./rank-passages"

const TYPING_MS = 250

export interface FindState extends FindProgress {
  /** Whether the page beside the panel can be searched, or why not. */
  page: "opening" | "ready" | "empty" | PageRefusal
  query: string
  current: number
  /** Where reading a very long PDF stopped. */
  cutAt?: PdfCut
}

const NOTHING: FindProgress = { matches: [], read: 0, total: 0, done: false }
const START: FindState = {
  ...NOTHING,
  page: "opening",
  query: "",
  current: 0
}

const withoutHash = (url?: string) => url?.split("#")[0]

/** Where a match is now, also after the page was read again and renumbered. */
const indexOf = (matches: FindMatch[], wanted?: FindMatch): number => {
  if (!wanted) return -1
  const same = matches.findIndex(({ item }) => item.key === wanted.item.key)
  return same >= 0
    ? same
    : matches.findIndex(
        ({ item }) =>
          item.frameId === wanted.item.frameId &&
          item.embedText === wanted.item.embedText
      )
}

/** The search in the panel: follows the page on screen and holds the results. */
export class PageFind {
  private state = START
  private readonly listeners = new Set<() => void>()
  private session?: FindSession
  private tabId?: number
  private url?: string
  /** Counts attempts to open a page, so a slow one never replaces a newer one. */
  private opening = 0
  private started = false
  private typing?: ReturnType<typeof setTimeout>
  private unwatch?: () => void
  /** Once the user picks a match, later results stop moving the page. */
  private steered = false
  /** No result of this search was shown yet. */
  private fresh = false
  /** The page moved under a search that was already on screen. */
  private changed = false

  readonly getState = (): FindState => this.state

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private set(patch: Partial<FindState>) {
    this.state = { ...this.state, ...patch }
    for (const listener of this.listeners) listener()
  }

  start(): void {
    this.started = true
    browser.tabs.onActivated.addListener(this.onActivated)
    browser.tabs.onUpdated.addListener(this.onUpdated)
    /** Opening again stops the reader at once, then applies the new rules. */
    this.unwatch = watchTabAccess(() => {
      passageMemory.clear()
      void this.open()
    })
    void this.open()
  }

  stop(): void {
    this.started = false
    this.opening++
    clearTimeout(this.typing)
    browser.tabs.onActivated.removeListener(this.onActivated)
    browser.tabs.onUpdated.removeListener(this.onUpdated)
    this.unwatch?.()
    this.session?.close()
    this.session = undefined
  }

  private readonly onActivated = () => void this.follow()

  private readonly onUpdated = (
    tabId: number,
    change: { status?: string; url?: string }
  ) => {
    if (tabId !== this.tabId) return
    const moved =
      change.url !== undefined &&
      withoutHash(change.url) !== withoutHash(this.url)
    const settled = change.status === "complete" && !this.session?.alive
    if (moved || settled) void this.open()
  }

  /** Another window's tab, or the same one again, changes nothing here. */
  private async follow() {
    const tab = await queryCurrentPageTab().catch(() => undefined)
    if (!this.started || (tab?.id === this.tabId && this.session?.alive)) return
    await this.open()
  }

  private async open() {
    const attempt = ++this.opening
    const isLatest = () => attempt === this.opening
    this.session?.close()
    this.session = undefined
    this.steered = false
    this.set({ ...NOTHING, page: "opening", current: 0, wordsOnly: undefined })
    const tab = await queryCurrentPageTab().catch(() => undefined)
    if (!isLatest()) return
    this.tabId = tab?.id
    this.url = tab?.url
    if (tab?.id === undefined) return this.set({ page: "restricted" })
    const opened = await FindSession.open(tab.id, {
      onProgress: (progress) => {
        if (isLatest()) this.show(progress)
      },
      onPageChange: () => {
        this.changed = true
        if (isLatest()) this.setPage()
      },
      onLost: () => {
        if (isLatest() && this.session)
          this.set({ ...NOTHING, page: "opening", current: 0 })
      }
    }).catch((): PageRefusal => "failed")
    if (!isLatest()) {
      if (typeof opened !== "string") opened.close()
      return
    }
    if (typeof opened === "string") return this.set({ page: opened })
    this.session = opened
    this.setPage()
    this.search()
  }

  private setPage() {
    if (this.session)
      this.set({
        page: this.session.hasText ? "ready" : "empty",
        cutAt: this.session.cutAt
      })
  }

  setQuery(query: string): void {
    this.set({ query })
    clearTimeout(this.typing)
    this.typing = setTimeout(() => this.search(), TYPING_MS)
  }

  private search() {
    this.steered = false
    this.fresh = true
    this.changed = false
    const query = this.state.query.trim()
    if (!query) {
      this.set({ ...NOTHING, current: 0, wordsOnly: undefined })
      this.session?.paint([])
    }
    void this.session?.search(query)
  }

  private show(progress: FindProgress) {
    const { matches } = progress
    const kept = indexOf(matches, this.state.matches[this.state.current])
    const current = this.steered || this.changed ? Math.max(0, kept) : 0
    const lead = matches[current]
    const newLead = current !== kept
    this.set({ ...progress, wordsOnly: progress.wordsOnly, current })
    this.session?.paint(
      matches,
      lead,
      this.fresh && lead
        ? "asked"
        : newLead && !this.changed && !this.steered
          ? "auto"
          : undefined
    )
    if (lead) this.fresh = false
    if (progress.done) this.changed = false
  }

  /** Goes to a match and shows it in the page. */
  choose(index: number): void {
    const { matches } = this.state
    if (!matches.length) return
    this.steered = true
    const current = (index + matches.length) % matches.length
    this.set({ current })
    this.session?.paint(matches, matches[current], "asked")
    this.session?.goTo(matches[current].item)
  }

  step(by: 1 | -1): void {
    this.choose(this.state.current + by)
  }
}
