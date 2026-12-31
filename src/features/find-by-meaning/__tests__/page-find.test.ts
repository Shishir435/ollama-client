import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { FindProgress } from "../find-session"
import type { FindMatch } from "../rank-passages"

type SessionEvents = {
  onProgress: (progress: FindProgress) => void
  onPageChange: () => void
  onLost: () => void
}
type FakeSession = {
  alive: boolean
  hasText: boolean
  search: ReturnType<typeof vi.fn>
  paint: ReturnType<typeof vi.fn>
  goTo: ReturnType<typeof vi.fn>
  close: ReturnType<typeof vi.fn>
  events: SessionEvents
}

const mocks = vi.hoisted(() => {
  const event = () => {
    const listeners = new Set<(...args: never[]) => void>()
    return {
      listeners,
      addListener: (listener: (...args: never[]) => void) =>
        listeners.add(listener),
      removeListener: (listener: (...args: never[]) => void) =>
        listeners.delete(listener),
      fire: (...args: unknown[]) => {
        for (const listener of listeners) listener(...(args as never[]))
      }
    }
  }
  return {
    onActivated: event(),
    onUpdated: event(),
    currentTab: vi.fn(),
    accessChange: event(),
    open: vi.fn()
  }
})
vi.mock("@/lib/browser-api", () => ({
  browser: {
    tabs: { onActivated: mocks.onActivated, onUpdated: mocks.onUpdated }
  }
}))
vi.mock("@/lib/browser-tab-access", () => ({
  watchTabAccess: (listener: () => void) => {
    mocks.accessChange.addListener(listener)
    return () => mocks.accessChange.removeListener(listener)
  }
}))
vi.mock("@/lib/current-page", () => ({ queryCurrentPageTab: mocks.currentTab }))
vi.mock("../find-session", () => ({ FindSession: { open: mocks.open } }))

import { PageFind } from "../page-find"

const match = (id: number, text = `passage ${id}`, version = 1): FindMatch => ({
  worded: false,
  similarity: 0.5,
  item: {
    id,
    key: `0:${version}:${id}`,
    frameId: 0,
    text,
    heading: "",
    embedText: text,
    minor: false,
    away: 0
  }
})

let sessions: FakeSession[]
let find: PageFind
const session = () => sessions.at(-1) as FakeSession
const flush = () => vi.advanceTimersByTimeAsync(0)
const show = (matches: FindMatch[], done = true) =>
  session().events.onProgress({ matches, read: 1, total: 1, done })
const search = async (query: string) => {
  find.setQuery(query)
  await vi.advanceTimersByTimeAsync(300)
}
const lastPaint = () => {
  const [, current, reveal] = session().paint.mock.calls.at(-1) ?? []
  return [(current as FindMatch | undefined)?.item.text, reveal]
}

beforeEach(async () => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  sessions = []
  mocks.currentTab.mockResolvedValue({ id: 1, url: "https://a.example/x" })
  mocks.open.mockImplementation(async (_tab: number, events: SessionEvents) => {
    const opened: FakeSession = {
      alive: true,
      hasText: true,
      search: vi.fn(async () => undefined),
      paint: vi.fn(),
      goTo: vi.fn(),
      close: vi.fn(),
      events
    }
    sessions.push(opened)
    return opened
  })
  find = new PageFind()
  find.start()
  await flush()
})
afterEach(() => {
  find.stop()
  vi.useRealTimers()
})

describe("PageFind", () => {
  it("opens the page on screen and searches once typing pauses", async () => {
    expect(find.getState().page).toBe("ready")
    session().search.mockClear()
    find.setQuery("fri")
    find.setQuery("fridge")
    await vi.advanceTimersByTimeAsync(300)
    expect(session().search.mock.calls).toEqual([["fridge"]])
  })

  it("moves the page to the first result and then to better ones", async () => {
    await search("fridge")
    show([match(0)], false)
    expect(lastPaint()).toEqual(["passage 0", "asked"])
    show([match(1), match(0)], false)
    expect(lastPaint()).toEqual(["passage 1", "auto"])
    show([match(1), match(2)])
    expect(lastPaint()).toEqual(["passage 1", undefined])
  })

  it("stays on the match the user picked while more is read", async () => {
    await search("fridge")
    show([match(0), match(1)], false)
    expect(session().goTo).not.toHaveBeenCalled()
    find.step(1)
    expect(lastPaint()).toEqual(["passage 1", "asked"])
    expect(session().goTo.mock.lastCall?.[0]).toMatchObject({
      text: "passage 1"
    })
    show([match(2), match(0), match(1)])
    expect(find.getState().current).toBe(2)
    expect(lastPaint()).toEqual(["passage 1", undefined])
    find.step(1)
    expect(find.getState().current).toBe(0)
    find.step(-1)
    expect(find.getState().current).toBe(2)
  })

  it("keeps its place, and the page still, when the page changes", async () => {
    await search("fridge")
    show([match(0), match(1)])
    session().events.onPageChange()
    show([match(0, "added", 2), match(1, "passage 0", 2)])
    expect(find.getState().current).toBe(1)
    expect(lastPaint()).toEqual(["passage 0", undefined])
  })

  it("shows results for text that arrived after an empty start", async () => {
    session().hasText = false
    session().events.onPageChange()
    expect(find.getState().page).toBe("empty")
    session().hasText = true
    session().events.onPageChange()
    expect(find.getState().page).toBe("ready")
    await search("fridge")
    show([match(0)])
    expect(lastPaint()).toEqual(["passage 0", "asked"])
  })

  it("follows the user to another tab with the same search", async () => {
    await search("fridge")
    show([match(0)])
    const [first] = sessions
    mocks.currentTab.mockResolvedValue({ id: 2, url: "https://b.example/" })
    mocks.onActivated.fire()
    await flush()
    expect(first.close).toHaveBeenCalled()
    expect(mocks.open.mock.calls.at(-1)?.[0]).toBe(2)
    expect(find.getState().matches).toEqual([])
    expect(session().search).toHaveBeenCalledWith("fridge")
  })

  it("opens again after a move, and not for a jump or a tab elsewhere", async () => {
    mocks.onActivated.fire()
    mocks.onUpdated.fire(1, { url: "https://a.example/x#part" })
    mocks.onUpdated.fire(1, { status: "complete" })
    mocks.onUpdated.fire(9, { url: "https://c.example/" })
    await flush()
    expect(sessions).toHaveLength(1)
    mocks.onUpdated.fire(1, { url: "https://a.example/y" })
    await flush()
    expect(sessions).toHaveLength(2)
  })

  it("waits for a reload and then opens the page again", async () => {
    session().alive = false
    session().events.onLost()
    expect(find.getState().page).toBe("opening")
    mocks.onUpdated.fire(1, { status: "complete" })
    await flush()
    expect(sessions).toHaveLength(2)
    expect(find.getState().page).toBe("ready")
  })

  it("says why a page cannot be searched, or that it has no text", async () => {
    mocks.open.mockResolvedValueOnce("pdf")
    mocks.onUpdated.fire(1, { url: "https://a.example/file" })
    await flush()
    expect(find.getState().page).toBe("pdf")
    mocks.currentTab.mockResolvedValue(undefined)
    mocks.onUpdated.fire(1, { url: "https://a.example/z" })
    await flush()
    expect(find.getState().page).toBe("restricted")
  })

  it("stops reading as soon as access is withdrawn, and starts again with it", async () => {
    await search("fridge")
    show([match(0)])
    const [first] = sessions
    mocks.open.mockResolvedValueOnce("off")
    mocks.accessChange.fire()
    expect(first.close).toHaveBeenCalled()
    expect(find.getState().matches).toEqual([])
    await flush()
    expect(find.getState().page).toBe("off")
    mocks.accessChange.fire()
    await flush()
    expect(find.getState().page).toBe("ready")
    expect(session().search).toHaveBeenCalledWith("fridge")
  })

  it("closes a page that opened too late", async () => {
    let finish: (value: unknown) => void = () => undefined
    mocks.open.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      })
    )
    mocks.onUpdated.fire(1, { url: "https://a.example/slow" })
    await flush()
    find.stop()
    const close = vi.fn()
    finish({ close })
    await flush()
    expect(close).toHaveBeenCalled()
    expect(mocks.onActivated.listeners.size).toBe(0)
    expect(mocks.onUpdated.listeners.size).toBe(0)
    expect(mocks.accessChange.listeners.size).toBe(0)
  })

  it("clears the page when the search is emptied", async () => {
    await search("fridge")
    show([match(0)])
    await search(" ")
    expect(find.getState().matches).toEqual([])
    expect(session().paint).toHaveBeenLastCalledWith([])
  })
})
