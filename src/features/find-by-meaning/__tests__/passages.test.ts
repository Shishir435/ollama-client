import { beforeEach, describe, expect, it } from "vitest"
import { collectPassages, passageRange, passageRanges } from "../passages"

/** happy-dom knows only some default styles, so tests that need one set it. */
const collect = (html: string) => {
  document.body.innerHTML = html
  return collectPassages(document.body).passages
}
const texts = (html: string) => collect(html).map((passage) => passage.text)
const LONG = "This sentence is here to make the paragraph long enough. "

beforeEach(() => {
  document.body.innerHTML = ""
})

describe("collectPassages", () => {
  it("joins a heading with the text below it and names it for the rest", () => {
    const [first, second] = collect(
      `<h2>Shaping</h2><p>${LONG.repeat(5)}</p><p>${LONG.repeat(5)}</p>`
    )
    expect(first.text).toMatch(/^Shaping This sentence/)
    expect(first.heading).toBe("Shaping")
    expect(second.heading).toBe("Shaping")
    expect(second.text).not.toContain("Shaping")
  })

  it("keeps headings that a site draws inline, without its edit links", () => {
    const [first] = collect(
      `<div><h2 style="display:inline">Origins</h2><span class="mw-editsection">[edit]</span></div>
      <p>${LONG.repeat(5)}</p>`
    )
    expect(first.heading).toBe("Origins")
    expect(first.text).toMatch(/^Origins This sentence/)
  })

  it("leaves out what the page does not show", () => {
    const found = texts(`
      <p>Shown text.</p>
      <p style="display:none">Hidden block.</p>
      <p style="visibility:hidden">Invisible block.</p>
      <p style="opacity:0">See-through block.</p>
      <script>secretScript()</script>
      <textarea>Typed text</textarea>
      <details><summary>More</summary><p>Folded text.</p></details>
      <provider-selection-actions>Toolbar</provider-selection-actions>
    `).join(" ")
    expect(found).toContain("Shown text.")
    expect(found).toContain("More")
    expect(found).not.toMatch(
      /Hidden|Invisible|See-through|secret|Typed|Folded|Toolbar/
    )
  })

  it("reads into shadow roots", () => {
    document.body.innerHTML = "<x-card></x-card>"
    const root = document
      .querySelector("x-card")
      ?.attachShadow({ mode: "open" })
    if (root) root.innerHTML = "<p>Inside the card.</p>"
    const found = collectPassages(document.body)
    expect(found.passages[0].text).toBe("Inside the card.")
    expect(found.shadowRoots).toEqual([root])
  })

  it("marks menus as minor", () => {
    const found = collect(
      `<nav><a>Home</a></nav><main><p>${LONG.repeat(5)}</p></main>`
    )
    expect(found.map((passage) => passage.minor)).toEqual([true, false])
  })

  it("cuts long text between sentences and loses none of it", () => {
    const whole = Array.from(
      { length: 60 },
      (_, index) => `Sentence number ${index} says something new.`
    ).join(" ")
    const found = texts(`<p>${whole}</p>`)
    expect(found.length).toBeGreaterThan(2)
    expect(found.join(" ")).toBe(whole)
    for (const text of found) expect(text).toMatch(/\.$/)
  })
})

describe("passage ranges", () => {
  it("covers exactly the passage, across elements", () => {
    const [passage] = collect(
      '<p>Keep it <b style="display:inline">very</b> cold.</p>'
    )
    expect(passageRanges(passage).map(String).join("")).toBe(
      "Keep it very cold."
    )
    const at = passage.raw.indexOf("very")
    expect(String(passageRange(passage, at, at + 4))).toBe("very")
  })

  it("gives nothing for text that has left the page", () => {
    const [passage] = collect("<p>Soon gone.</p>")
    document.body.innerHTML = ""
    expect(passageRanges(passage)).toEqual([])
    expect(passageRange(passage)).toBeUndefined()
  })
})
