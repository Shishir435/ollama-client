import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { harvestPage, MAX_HARVEST_CHARS } from "../page-harvest"

vi.mock("@/lib/content-extractor", () => ({ isSettledPage: () => true }))

/**
 * A page as tall as its rows, since the test DOM lays nothing out. The real
 * layouts are covered in a browser by `chat-endless-pages.spec.ts`.
 */
const ROW = 100
const SCREEN = 500

const list = () => document.querySelector("main") as HTMLElement
const box = () => document.documentElement
let top = 0
let onScroll = () => {}

const addRows = (from: number, count: number, filler = "") => {
  for (let i = from; i < from + count; i++) {
    const row = document.createElement("p")
    row.textContent = `Row ${i}. The harbour crew mended another boat today. ${filler}`
    list().append(row)
  }
}
const rowCount = () => list().children.length
const read = () =>
  Array.from(list().children, (row) => row.textContent).join("\n")

const harvest = (options: Partial<Parameters<typeof harvestPage>[0]> = {}) =>
  harvestPage({
    read,
    isArticle: () => false,
    signal: new AbortController().signal,
    ...options
  })

beforeEach(() => {
  top = 0
  onScroll = () => {}
  document.body.innerHTML = "<main></main>"
  vi.stubGlobal("innerHeight", SCREEN)
  const sizes = {
    scrollHeight: () => Math.max(SCREEN, rowCount() * ROW),
    clientHeight: () => SCREEN,
    scrollTop: () => top
  }
  for (const [name, get] of Object.entries(sizes))
    Object.defineProperty(box(), name, { configurable: true, get })
  Object.defineProperty(document, "scrollingElement", {
    configurable: true,
    get: box
  })
  box().scrollTo = ((to: ScrollToOptions) => {
    top = Math.min(to.top ?? 0, Math.max(0, rowCount() * ROW - SCREEN))
    onScroll()
  }) as typeof window.scrollTo
})

afterEach(() => {
  vi.unstubAllGlobals()
  for (const name of ["scrollHeight", "clientHeight", "scrollTop", "scrollTo"])
    Reflect.deleteProperty(box(), name)
  Reflect.deleteProperty(document, "scrollingElement")
})

describe("harvestPage", () => {
  it("leaves an article, a short page and a hidden tab where they are", async () => {
    addRows(0, 20)
    const scrolled = vi.fn()
    onScroll = scrolled
    expect(await harvest({ isArticle: () => true })).toEqual({
      more: false,
      steps: 0
    })

    vi.spyOn(document, "hidden", "get").mockReturnValueOnce(true)
    expect(await harvest()).toEqual({ more: false, steps: 0 })

    list().replaceChildren()
    addRows(0, 2)
    expect(await harvest()).toEqual({ more: false, steps: 0 })
    expect(scrolled).not.toHaveBeenCalled()
  })

  it("looks once at the end of a page that has everything", async () => {
    addRows(0, 20)
    const { shown, more, steps } = await harvest()
    expect({ shown, more, steps }).toEqual({
      shown: undefined,
      more: false,
      steps: 1
    })
    expect(top).toBe(0)
  })

  it("follows a list that grows, and returns to where the reader was", async () => {
    addRows(0, 10)
    onScroll = () => {
      if (top >= rowCount() * ROW - SCREEN && rowCount() < 30)
        setTimeout(() => addRows(rowCount(), 10), 20)
    }
    top = 200
    const { shown, more } = await harvest()
    expect(shown?.split("\n")).toHaveLength(30)
    expect(more).toBe(false)
    expect(top).toBe(200)
  })

  /** Rows of which only those on screen are in the page. */
  const swapping = (perScreen: number, row: (i: number) => string) => () => {
    const height = SCREEN / perScreen
    const first = Math.floor(top / height)
    return Array.from({ length: perScreen }, (_, i) => row(first + i)).join(
      "\n"
    )
  }

  it.each([
    ["with a label they share", 5, (i: number) => `Boat ${i}\nIn stock`],
    ["with values that recur", 5, (i: number) => `Boat ${i}\n${i % 7} stars`],
    ["of which two fit the screen", 2, (i: number) => `Boat ${i}`]
  ])("walks a list that swaps short rows %s", async (_, perScreen, row) => {
    addRows(0, 40)
    top = 700
    const { shown } = await harvest({ read: swapping(perScreen, row) })
    const lines = shown?.split("\n")
    const rows = (40 * ROW * perScreen) / SCREEN
    for (let i = 0; i < rows; i++) expect(lines).toContain(`Boat ${i}`)
    expect(top).toBe(700)
  })

  it("walks a list of short rows that also grows", async () => {
    addRows(0, 10)
    onScroll = () => {
      if (top >= rowCount() * ROW - SCREEN && rowCount() < 30)
        setTimeout(() => addRows(rowCount(), 10), 20)
    }
    const { shown } = await harvest({ read: swapping(5, (i) => `Boat ${i}`) })
    const lines = shown?.split("\n")
    for (let i = 0; i < 30; i++) expect(lines).toContain(`Boat ${i}`)
  })

  it("does not take numbers that change in place for a list", async () => {
    addRows(0, 20)
    let tick = 0
    const table = () => {
      tick++
      return Array.from(
        { length: 20 },
        (_, i) => `Share ${i}\n${tick * 1000 + i}`
      ).join("\n")
    }
    const { shown, steps } = await harvest({ read: table })
    expect({ shown, steps }).toEqual({ shown: undefined, steps: 1 })
  })

  it("presses a button only when its whole label asks for more", async () => {
    addRows(0, 10)
    const press = (label: string, inside = "") => {
      const button = document.createElement("button")
      button.textContent = label
      Object.defineProperty(button, "offsetHeight", { value: 30 })
      const clicked = vi.fn()
      button.addEventListener("click", clicked)
      const parent = inside ? document.createElement(inside) : document.body
      if (parent instanceof HTMLAnchorElement) parent.href = "/all"
      if (inside) document.body.append(parent)
      parent.append(button)
      return clicked
    }
    const refused = [
      press("Load more storage for 2 euros"),
      press("Buy more"),
      press("Show more", "form"),
      press("View more products", "a")
    ]
    const more = press("Load more")
    more.mockImplementation(() => {
      if (rowCount() < 20) addRows(rowCount(), 10)
    })
    refused.push(press("Show more"))
    document.body.lastElementChild?.setAttribute("form", "search")
    const { shown } = await harvest()
    expect(shown?.split("\n")).toHaveLength(20)
    expect(more).toHaveBeenCalled()
    for (const clicked of refused) expect(clicked).not.toHaveBeenCalled()
  })

  it("stops an endless feed, and goes on from there when asked", async () => {
    const filler = "x".repeat(20_000)
    addRows(0, 8, filler)
    onScroll = () => {
      if (top >= rowCount() * ROW - SCREEN) addRows(rowCount(), 2, filler)
    }
    const first = await harvest()
    expect(first.more).toBe(true)
    const length = first.shown?.length ?? 0
    expect(length).toBeGreaterThan(MAX_HARVEST_CHARS)
    expect(length).toBeLessThan(MAX_HARVEST_CHARS * 1.5)

    const second = await harvest({ resume: first.position })
    expect(second.more).toBe(true)
    expect(second.shown?.length).toBeGreaterThan(length + MAX_HARVEST_CHARS)
    expect(second.shown).toContain("Row 0.")
  })

  it("says the page goes on when the time runs out", async () => {
    addRows(0, 10)
    onScroll = () => {
      if (top >= rowCount() * ROW - SCREEN)
        setTimeout(() => addRows(rowCount(), 5), 20)
    }
    const { shown, more } = await harvest({ signal: AbortSignal.timeout(500) })
    expect(more).toBe(true)
    expect(shown).toContain("Row 12.")
    expect(top).toBe(0)
  })
})
