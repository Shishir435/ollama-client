import { afterEach, describe, expect, it } from "vitest"
import { surroundingTextOf } from "../surrounding-text"

const select = (html: string, selector: string): [Range, string] => {
  document.body.innerHTML = html
  const range = document.createRange()
  range.selectNodeContents(document.querySelector(selector) as Element)
  return [range, range.toString()]
}

describe("the text around a selection", () => {
  afterEach(() => {
    document.body.innerHTML = ""
  })

  it("is the paragraph a word stands in", () => {
    const text = surroundingTextOf(
      ...select(
        `<p>Another paragraph.</p><p>Shares start vesting after a <b>cliff</b> of one year, and then every month until all of them are yours to keep.</p>`,
        "b"
      )
    )
    expect(text).toBe(
      "Shares start vesting after a cliff of one year, and then every month until all of them are yours to keep."
    )
  })

  it("steps out of a cell that holds little more than the word", () => {
    const text = surroundingTextOf(
      ...select(
        "<table><tr><td><b>Cliff</b></td><td>The time before any shares are yours, usually one year after joining the company.</td></tr></table>",
        "b"
      )
    )
    expect(text).toContain("before any shares are yours")
  })

  it("leaves out scripts and cuts a long paragraph between words", () => {
    const text = surroundingTextOf(
      ...select(
        `<p>${"before ".repeat(200)}<script>secret()</script><b>cliff</b>${" after".repeat(200)}</p>`,
        "b"
      )
    ) as string
    expect(text).not.toContain("secret")
    expect(text.length).toBeLessThan(1010)
    expect(text).toMatch(/^before .*before cliff after.* after$/)
  })

  it("adds nothing to a long selection or one with nothing around it", () => {
    expect(
      surroundingTextOf(
        ...select(`<p>a <b>${"word ".repeat(80)}</b> b</p>`, "b")
      )
    ).toBeUndefined()
    expect(
      surroundingTextOf(...select("<p><b>cliff</b></p>", "b"))
    ).toBeUndefined()
  })

  it.each([
    'contenteditable="true"',
    'contenteditable="true" class="ProseMirror"',
    'contenteditable="true" data-lexical-editor="true"',
    'contenteditable=""',
    'contenteditable="plaintext-only"',
    'role="textbox"'
  ])("never adds the rest of a draft (%s)", (attributes) => {
    const draft = `<div ${attributes}><p>My private plan is to leave after the <b>cliff</b> and tell nobody before that day comes, not even them.</p></div>`
    expect(surroundingTextOf(...select(draft, "b"))).toBeUndefined()
    /** Nor when the selection is on the page beside it. */
    const beside = surroundingTextOf(
      ...select(
        `<div><p><i>Cliff</i> date</p>${draft}<textarea>private too</textarea></div>`,
        "i"
      )
    )
    expect(beside).toBe("Cliff date")
  })
})
