import { beforeEach, describe, expect, it } from "vitest"
import { structuredText } from "../structured-text"
import { isArticle, shareOf, shownCopy } from "../whole-page"

const shown = (html: string): string => {
  document.body.innerHTML = html
  return structuredText(shownCopy(document))
}

beforeEach(() => {
  document.head.innerHTML = ""
  document.body.innerHTML = ""
  window.history.replaceState({}, "", "/story")
})

describe("shownCopy", () => {
  it("leaves out what the page does not show", () => {
    const text = shown(`
      <p>Shown text.</p>
      <p style="display:none">Hidden block.</p>
      <p style="visibility:hidden">Invisible block. <b style="visibility:visible">Shown word.</b></p>
      <p hidden>Unrevealed block.</p>
      <dialog>Closed dialog.</dialog>
      <span style="position:absolute;overflow:hidden;width:1px">Reader only.</span>`)
    expect(text).toContain("Shown text.")
    expect(text).toContain("Shown word.")
    expect(text).not.toMatch(/Hidden|Invisible|Unrevealed|Closed|Reader only/)
  })

  it("leaves out menus, the footer and open dialogs", () => {
    expect(
      shown(`<nav>Menu</nav><div role="navigation">Tabs</div><header>Top</header>
        <main>Body</main><div role="dialog">Cookies</div><footer>Legal</footer>`)
    ).toBe("Top\nBody")
  })

  it("keeps text that is still to fade in, not a closed menu floating above", () => {
    const text = shown(`<h2 style="opacity:0">Built to go places.</h2>
      <div style="opacity:0;position:absolute">Closed menu</div>`)
    expect(text).toContain("Built to go places.")
    expect(text).not.toContain("Closed menu")
  })

  it("keeps folded answers, as the article readers do", () => {
    expect(
      shown(
        "<details><summary>Dogs?</summary><p>They travel free.</p></details>"
      )
    ).toContain("They travel free.")
  })

  it("reads text inside components", () => {
    document.body.innerHTML = "<story-card>Fallback</story-card>"
    const card = document.querySelector("story-card") as HTMLElement
    card.attachShadow({ mode: "open" }).innerHTML = "<p>Drawn by the card</p>"
    expect(structuredText(shownCopy(document))).toBe("Drawn by the card")
  })

  it("changes nothing on the page", () => {
    document.body.innerHTML = "<nav>Menu</nav><p hidden>Later</p><p>Now</p>"
    const before = document.body.innerHTML
    shownCopy(document)
    expect(document.body.innerHTML).toBe(before)
  })
})

describe("shareOf", () => {
  it("is the part of the page's words found in the text", () => {
    const page =
      "one two three four five six seven eight nine ten eleven twelve"
    expect(shareOf(page, page)).toBe(1)
    expect(shareOf(page, "nothing alike here")).toBe(0)
    expect(shareOf(page, "one two three four five six")).toBeCloseTo(0.4)
  })

  it("ignores marks and added link addresses", () => {
    expect(
      shareOf(
        "| Price | 20 euros |\n- Read more now",
        "price 20 euros read more <https://site.example/a> now"
      )
    ).toBe(1)
  })

  it("compares text written without spaces", () => {
    const share = shareOf(
      "エスプレッソは濃いコーヒーである。圧力をかけて抽出する。",
      "エスプレッソは濃いコーヒーである。"
    )
    expect(share).toBeGreaterThan(0.4)
    expect(share).toBeLessThan(0.8)
  })
})

describe("isArticle", () => {
  const PARAGRAPH = "The ferry crossed the strait in calm water. ".repeat(6)
  const declare = () => {
    document.head.innerHTML = '<meta property="og:type" content="article">'
  }

  it("needs the page to say so and the text to be paragraphs", () => {
    expect(isArticle(document, PARAGRAPH)).toBe(false)
    declare()
    expect(isArticle(document, PARAGRAPH)).toBe(true)
    expect(isArticle(document, "Short headline\n".repeat(60))).toBe(false)
  })

  it("does not believe a site's front page", () => {
    declare()
    window.history.replaceState({}, "", "/")
    expect(isArticle(document, PARAGRAPH)).toBe(false)
  })

  it("knows paragraphs in Japanese, which has fewer letters in them", () => {
    declare()
    expect(
      isArticle(
        document,
        "渡し船は穏やかな海を二十三分で渡り、強い風の日には休む。".repeat(3)
      )
    ).toBe(true)
  })
})
