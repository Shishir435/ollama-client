import { describe, expect, it } from "vitest"
import { passageText } from "@/features/chat/lib/citation-passage"
import { extractReadableContent, otherPageLinks } from "../content-extraction"

const FULL = "https://docs.example.com/guide/2026/setting-up-a-server?step=2"
const FILLER =
  "The guide covers installing the server, choosing a model and opening it to the rest of the network. ".repeat(
    4
  )

const page = (body: string): Document => {
  const doc = document.implementation.createHTMLDocument("Guide")
  const base = doc.createElement("base")
  base.href = "https://site.example/posts/1"
  doc.head.append(base)
  doc.body.innerHTML = body
  return doc
}

const article = (link: string): Document =>
  page(
    `<nav><a href="/pricing">Pricing</a></nav><article><h1>Guide</h1><p>${FILLER}</p><p>Read ${link} before you start.</p><p>${FILLER}</p></article>`
  )

const read = (doc: Document, mode?: "shortened" | "all") =>
  extractReadableContent(doc, "auto", mode).readableText

describe("link addresses in page text", () => {
  it("gives the full address of a link shown cut short", () => {
    expect(
      read(article(`<a href="${FULL}">docs.example.com/guide/20…</a>`))
    ).toContain(`Read docs.example.com/guide/20… <${FULL}> before you start.`)
  })

  it("gives the address a shortened link keeps in another attribute", () => {
    const text = read(
      article(
        `<a href="https://sho.rt/x1" data-expanded="${FULL}" ping="https://count.example/p">sho.rt/x1</a>`
      )
    )
    expect(text).toContain(`Read sho.rt/x1 <${FULL}> before you start.`)
    expect(text).not.toContain("count.example")
  })

  it("adds nothing to a link in words, or one that shows its whole address", () => {
    const words = read(article(`<a href="${FULL}">the server guide</a>`))
    expect(words).toContain("Read the server guide before you start.")
    const file = read(article(`<a href="${FULL}">README.md</a>`))
    expect(file).toContain("Read README.md before you start.")
    const whole = read(
      article('<a href="https://www.example.com/a/">example.com/a</a>')
    )
    expect(whole).toContain("Read example.com/a before you start.")
  })

  it("gives every address when asked, resolved and without sign-in details", () => {
    expect(
      read(article('<a href="/setup">the server guide</a>'), "all")
    ).toContain("Read the server guide <https://site.example/setup> before")
    expect(
      read(article('<a href="https://me:pw@host.example/a">host</a>'), "all")
    ).toContain("Read host <https://host.example/a> before")
  })

  it("leaves out jumps, scripts and embedded data", () => {
    const doc = page(
      '<a href="#top">Top</a><a href="javascript:go()">Run</a><a href="data:text/plain,x">Data</a>'
    )
    expect(otherPageLinks(doc, "")).toBe("")
  })

  it("lists the links the article text leaves out, but no hidden ones", () => {
    const doc = page(
      '<a href="/a">Kept</a><a href="/b">Menu</a><a href="/b">Menu</a><a href="/c"><img alt="Logo"></a><nav hidden><a href="/d">Hidden</a></nav>'
    )
    expect(otherPageLinks(doc, "Kept <https://site.example/a>")).toBe(
      "Other links on this page:\n- Menu <https://site.example/b>\n- Logo <https://site.example/c>"
    )
  })

  it("keeps a link whose words are its address when the text lacks it", () => {
    const doc = page(
      '<a href="https://example.com/download">https://example.com/download</a>'
    )
    expect(otherPageLinks(doc, "Guide")).toBe(
      "Other links on this page:\n- https://example.com/download"
    )
    expect(otherPageLinks(doc, "Get https://example.com/download")).toBe("")
  })

  it("leaves out links a stylesheet hides, but not one laid out by its children", () => {
    const doc = page(
      '<a href="/closed">Closed menu</a><a href="/card"><b>Card</b></a>'
    )
    for (const link of doc.querySelectorAll("a"))
      link.checkVisibility = () => false
    const child = doc.querySelector("b") as Element
    child.checkVisibility = () => true
    expect(otherPageLinks(doc, "")).toBe(
      "Other links on this page:\n- Card <https://site.example/card>"
    )
  })

  it("keeps the words of a link's hidden parts out of its label", () => {
    const doc = page(
      '<a href="/account">Account<span hidden>Inactive</span><i>Closed</i></a>'
    )
    const styled = doc.querySelector("i") as Element
    styled.checkVisibility = () => false
    expect(otherPageLinks(doc, "")).toBe(
      "Other links on this page:\n- Account <https://site.example/account>"
    )
  })

  it("leaves out words a stylesheet hides inside a wrapper with no box", () => {
    for (const visibility of ["hidden", "collapse"]) {
      const doc = page(
        `<a href="/account">Account<span style="display: contents; visibility: ${visibility}">Inactive</span></a>`
      )
      expect(otherPageLinks(doc, "")).toBe(
        "Other links on this page:\n- Account <https://site.example/account>"
      )
    }
  })

  it("lists a picture link whose wrappers have no box", () => {
    const doc = page('<a href="/get"><span><img alt="Download"></span></a>')
    for (const wrapper of doc.querySelectorAll("a, span"))
      wrapper.checkVisibility = () => false
    expect(otherPageLinks(doc, "")).toBe(
      "Other links on this page:\n- Download <https://site.example/get>"
    )
  })

  it("does not take an added address for text of a hidden element", () => {
    const doc = article(
      `<a href="${FULL}">docs.example.com/guide/20…</a><span hidden>${FULL}</span>`
    )
    expect(read(doc)).toContain(`<${FULL}>`)
  })

  it("finds a passage by the words the page shows, not the added address", () => {
    expect(
      passageText(
        `- Read docs.example.com/guide/20… <${FULL}> before you start.`
      )
    ).toBe("Read docs.example.com/guide/20… before you start.")
  })

  it("finds a passage cut inside an added address", () => {
    const text = `Read the server guide first <${FULL}>`
    const start = text.indexOf("<") + 1
    for (let end = start; end < text.length; end++) {
      expect(passageText(text.slice(0, end))).toBe(
        "Read the server guide first"
      )
      expect(passageText(`${text.slice(0, end)}…`)).toBe(
        "Read the server guide first"
      )
    }
  })
})
