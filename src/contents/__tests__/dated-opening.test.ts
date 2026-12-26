import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { extractReadableContent } from "../content-extraction"

/** Through the real Defuddle, so an update that changes its rule shows here. */
const FILLER = [
  "The crossing takes 23 minutes in calm water and stops when the wind passes 38 knots, which a red lamp on the pier shows.",
  "Fares are collected on the island side only, and children under eleven travel free on every boat of the day.",
  "The company is owned by a trust of 318 households, which voted to replace the engines with batteries."
]
const OPENING =
  "The Harrow Quay ferry began running on 14 March 1987 with a single boat, the Linnet."

const read = (opening: string, rest = FILLER) => {
  document.title = "Harrow Quay ferry"
  document.body.innerHTML = `<main><h1>Harrow Quay ferry</h1>${opening}${rest.map((text) => `<p>${text}</p>`).join("")}</main>`
  const result = extractReadableContent(document, "auto")
  expect(result.selectedExtractor).toBe("defuddle")
  return result.readableText
}

const isDisplayed = (element: Element | null): boolean =>
  !element ||
  (getComputedStyle(element).display !== "none" &&
    isDisplayed(element.parentElement))

beforeEach(() => {
  /** Browsers have this, jsdom does not. */
  Element.prototype.checkVisibility = function (this: Element) {
    return isDisplayed(this)
  }
  /** As news sites do. Defuddle only looks for a byline once it has a date. */
  document.head.innerHTML =
    '<meta property="article:published_time" content="2026-03-24T00:00:00Z">'
})

afterEach(() => {
  Reflect.deleteProperty(Element.prototype, "checkVisibility")
  document.head.innerHTML = ""
  document.body.innerHTML = ""
})

describe("a page that opens with a date", () => {
  it.each([
    ["a long sentence", OPENING],
    ["a short sentence", "She was born on March 14, 1987."],
    ["a numeric date", "The rule has applied since 2011-05-02 on all boats."],
    ["a sentence in Japanese", "この航路は2011-05-02に始まりました。"]
  ])("keeps %s, once and in its place", (_name, opening) => {
    const text = read(`<p>${opening}</p>`)
    expect(text.split(opening)).toHaveLength(2)
    expect(text.indexOf(opening)).toBeLessThan(text.indexOf(FILLER[0]))
  })

  it("keeps the order when the date is in the second paragraph", () => {
    const text = read(`<p>${FILLER[0]}</p><p>${OPENING}</p>`, FILLER.slice(1))
    const places = [FILLER[0], OPENING, FILLER[1]].map((part) =>
      text.indexOf(part)
    )
    expect(places[0]).toBeGreaterThanOrEqual(0)
    expect(places).toEqual([...places].sort((a, b) => a - b))
  })

  it("still leaves a byline out", () => {
    const text = read("<div>By Jane Doe, March 24, 2026 · 5 min read</div>")
    expect(text).not.toContain("Jane Doe")
    expect(text).toContain(FILLER[0])
  })

  it("does not bring back text the page is hiding", () => {
    expect(read(`<p style="display:none">${OPENING}</p>`)).not.toContain(
      "Linnet"
    )
    const partly = read(
      `<p>It opened on 14 March 1987. <span style="display:none">Secret offer.</span></p>`
    )
    expect(partly).toContain("It opened on 14 March 1987.")
    expect(partly).not.toContain("Secret offer")
  })

  it("ignores a dated line under a heading beside the article", () => {
    document.body.innerHTML = `<aside><h1>Shop</h1><p>Our sale ends on 14 March 2027, so do not wait too long.</p></aside><main><article><h2>Ferry</h2>${FILLER.map((text) => `<p>${text}</p>`).join("")}</article></main>`
    const text = extractReadableContent(document, "auto").readableText
    expect(text).toContain(FILLER[0])
    expect(text).not.toContain("sale ends")
  })
})
