import { beforeEach, describe, expect, it, vi } from "vitest"

// We control extractor behavior per-test via these module-scoped variables.
// The class mocks below read them at construction time.
let defuddleResult: Record<string, unknown> | null = null
let readabilityResult: Record<string, unknown> | null = null
let defuddleConstructorCalls = 0
let readabilityConstructorCalls = 0
let readabilityInput: Document | null = null

vi.mock("defuddle", () => ({
  default: class FakeDefuddle {
    constructor() {
      defuddleConstructorCalls++
    }
    parse() {
      return defuddleResult
    }
  }
}))

vi.mock("@mozilla/readability", () => ({
  Readability: class FakeReadability {
    constructor(doc: Document) {
      readabilityConstructorCalls++
      readabilityInput = doc
    }
    parse() {
      return readabilityResult
    }
  }
}))

// Imports must come AFTER vi.mock so the mocks are in place.
import { extractReadableContent, resolvePageTitle } from "../content-extraction"

const setDefuddle = (result: Record<string, unknown> | null) => {
  defuddleResult = result
}
const setReadability = (result: Record<string, unknown> | null) => {
  readabilityResult = result
}

const makeDoc = (innerHTML: string, title = ""): Document => {
  const doc = document.implementation.createHTMLDocument(title)
  if (title) doc.title = title
  doc.body.innerHTML = innerHTML
  return doc
}

describe("extractReadableContent", () => {
  it("gives Readability no closed dialog or hidden content", () => {
    readabilityInput = null
    const doc = makeDoc(
      '<button>Open dialog</button><dialog><p>Status: Active</p></dialog><nav hidden><a href="/x">Details</a></nav><div hidden="until-found">Unrevealed</div><dialog open><p>Shown</p></dialog>'
    )
    extractReadableContent(doc, "readability")
    /** Assigned inside the mock, which narrowing here cannot see. */
    const input = readabilityInput as Document | null
    const text = input?.body.textContent ?? ""
    expect(text).not.toContain("Status: Active")
    expect(text).not.toContain("Details")
    expect(text).not.toContain("Unrevealed")
    expect(text).toContain("Shown")
    expect(doc.body.textContent).toContain("Status: Active")
  })

  /**
   * Defuddle reads the live document and, on a short page, parses again with
   * hidden-element removal off. Its result is dropped when it carries text
   * only a hidden element holds.
   */
  it("drops a Defuddle result that brought back hidden text", () => {
    const hidden = "Account status: Active since March"
    setDefuddle({ content: `Open dialog ${hidden}`, title: "T" })
    const result = extractReadableContent(
      makeDoc(
        `<button>Open dialog</button><div hidden="until-found">${hidden}</div>`
      ),
      "auto"
    )
    expect(result.selectedExtractor).not.toBe("defuddle")
    expect(result.readableText).not.toContain(hidden)
  })

  /** Formatting splits a hidden element's raw text. */
  it("drops a Defuddle result that formatted hidden text", () => {
    setDefuddle({
      content:
        "<p>Open dialog</p><ul><li><b>Status:</b> Active</li></ul><a href='#'>Close</a>",
      title: "T"
    })
    const result = extractReadableContent(
      makeDoc(
        "<button>Open dialog</button><dialog><p><b>Status:</b> Active</p><button>Close</button></dialog>"
      ),
      "auto"
    )
    expect(result.selectedExtractor).not.toBe("defuddle")
  })

  /** Defuddle may keep part of a hidden sentence, not all of it. */
  it("drops a Defuddle result carrying part of a hidden sentence", () => {
    setDefuddle({
      content: "Open dialog Account status: Active",
      title: "T"
    })
    const result = extractReadableContent(
      makeDoc(
        "<button>Open dialog</button><div hidden>Account status: Active since March</div>"
      ),
      "auto"
    )
    expect(result.selectedExtractor).not.toBe("defuddle")
  })

  it("keeps a Defuddle result whose text the page also shows", () => {
    const text = "word ".repeat(60).trim()
    setDefuddle({ content: text, title: "T" })
    const result = extractReadableContent(
      makeDoc(`<p>${text}</p><dialog><p>word</p></dialog>`),
      "auto"
    )
    expect(result.selectedExtractor).toBe("defuddle")
  })

  it("leaves closed dialog text out of the body-text fallback", () => {
    const filler = "word ".repeat(60).trim()
    const result = extractReadableContent(
      makeDoc(`<p>${filler}</p><dialog><p>Status: Active</p></dialog>`),
      "auto"
    )
    expect(result.selectedExtractor).toBe("basic")
    expect(result.readableText).not.toContain("Status: Active")
  })

  beforeEach(() => {
    defuddleResult = null
    readabilityResult = null
    defuddleConstructorCalls = 0
    readabilityConstructorCalls = 0
  })

  it("uses Defuddle when scraper is 'auto' and it returns enough text", () => {
    setDefuddle({
      content: "word ".repeat(60).trim(),
      title: "Defuddle Title"
    })

    const result = extractReadableContent(makeDoc(""), "auto")
    expect(result.selectedExtractor).toBe("defuddle")
    expect(result.selectedReason).toBe("defuddle-html")
    expect(result.pageTitle).toBe("Defuddle Title")
    expect(result.readableText.length).toBeGreaterThan(50)
  })

  it("falls back to Readability when Defuddle returns short content under 'auto'", () => {
    setDefuddle({ content: "tiny", title: "From Defuddle" })
    setReadability({
      textContent: "word ".repeat(80).trim(),
      title: "From Readability"
    })

    const result = extractReadableContent(makeDoc(""), "auto")
    expect(result.selectedExtractor).toBe("readability")
    expect(result.selectedReason).toBe("auto-readability-better")
    expect(result.pageTitle).toBe("From Readability")
  })

  it("uses Readability exclusively when scraper is 'readability'", () => {
    setReadability({
      textContent: "word ".repeat(60).trim(),
      title: "Read-Only Title"
    })

    const result = extractReadableContent(makeDoc(""), "readability")
    expect(defuddleConstructorCalls).toBe(0)
    expect(result.selectedExtractor).toBe("readability")
    expect(result.selectedReason).toBe("forced-readability")
  })

  it("does not fall back to Readability when scraper is 'defuddle' only", () => {
    setDefuddle(null)

    const result = extractReadableContent(makeDoc(""), "defuddle")
    expect(readabilityConstructorCalls).toBe(0)
    expect(result.readableText).toBe("")
    expect(result.selectedExtractor).toBe("basic")
  })

  it("falls through to body-text basic extraction when both libs fail", () => {
    setDefuddle(null)
    setReadability(null)

    const doc = makeDoc(`<p>${"word ".repeat(80).trim()}</p>`)
    const result = extractReadableContent(doc, "auto")
    expect(result.selectedExtractor).toBe("basic")
    expect(result.selectedReason).toBe("basic-body-fallback")
    expect(result.readableText.length).toBeGreaterThan(50)
  })

  it("returns an empty basic-fallback record if nothing produces meaningful text", () => {
    setDefuddle(null)
    setReadability(null)

    const result = extractReadableContent(makeDoc(""), "auto")
    expect(result.readableText).toBe("")
    expect(result.selectedExtractor).toBe("basic")
    expect(result.selectedReason).toBe("fallback-basic")
  })

  it("preserves Defuddle's title even when Readability replaces the body", () => {
    setDefuddle({ content: "tiny", title: "Original Defuddle" })
    setReadability({
      textContent: "word ".repeat(80).trim(),
      title: ""
    })

    const result = extractReadableContent(makeDoc(""), "auto")
    expect(result.selectedExtractor).toBe("readability")
    expect(result.pageTitle).toBe("Original Defuddle")
  })
})

describe("how much of the page is read", () => {
  const STORIES = Array.from(
    { length: 12 },
    (_, index) =>
      `<article><h3>Headline ${index} about harbour ${index}</h3><p>Summary ${index} of what happened there</p></article>`
  )
  const PARAGRAPH =
    "<p>" + "The ferry crossed the strait today. ".repeat(8) + "</p>"

  beforeEach(() => {
    readabilityResult = null
    document.head.innerHTML = ""
    window.history.replaceState({}, "", "/page")
  })

  const read = (
    body: string,
    kept: string,
    scraper: "auto" | "defuddle" = "auto",
    whole?: boolean
  ) => {
    document.body.innerHTML = body
    setDefuddle({ content: kept, title: "T" })
    return extractReadableContent(document, scraper, "shortened", whole)
  }

  it("sends the whole page when the extractor kept a piece of it", () => {
    const result = read(
      `<nav>Menu</nav>${STORIES.join("")}<p style="display:none">Hidden offer</p>`,
      STORIES.slice(0, 3).join("")
    )
    expect(result.read).toEqual({ percent: 100, whole: true })
    expect(result.selectedReason).toBe("whole-page")
    expect(result.pageTitle).toBe("T")
    expect(result.readableText).toContain("Headline 11 about harbour 11")
    expect(result.readableText).not.toMatch(/Menu|Hidden offer/)
  })

  it("keeps an article apart from the stories around it, and says so", () => {
    document.head.innerHTML = '<meta property="og:type" content="article">'
    const result = read(`${PARAGRAPH}${STORIES.join("")}`, PARAGRAPH)
    expect(result.selectedExtractor).toBe("defuddle")
    expect(result.readableText).not.toContain("Headline")
    expect(result.read).toMatchObject({ whole: false, article: true })
    expect(result.read?.percent).toBeGreaterThan(5)
    expect(result.read?.percent).toBeLessThan(60)
  })

  it("gives no share for an article the page keeps out of sight", () => {
    document.head.innerHTML = '<meta property="og:type" content="article">'
    const body = `<p>You have read your last free story this month</p><div style="display:none">${PARAGRAPH}</div>`
    const result = read(body, PARAGRAPH)
    expect(result.selectedExtractor).toBe("defuddle")
    expect(result.read).toBeUndefined()
  })

  it("keeps text that covers nearly all of the page", () => {
    const result = read(STORIES.join(""), STORIES.slice(0, 11).join(""))
    expect(result.selectedExtractor).toBe("defuddle")
    expect(result.read?.percent).toBeGreaterThan(80)
  })

  it("does not trade a long text for a page that has yet to show itself", () => {
    const result = read(
      "<p>Loading the latest harbour stories for you</p>",
      STORIES.join("")
    )
    expect(result.selectedExtractor).toBe("defuddle")
  })

  it("respects an extractor the user picked", () => {
    const kept = STORIES.slice(0, 3).join("")
    const result = read(STORIES.join(""), kept, "defuddle")
    expect(result.selectedExtractor).toBe("defuddle")
    expect(result.read?.whole).toBe(false)
  })

  it("follows the user's choice either way", () => {
    document.head.innerHTML = '<meta property="og:type" content="article">'
    const article = `${PARAGRAPH}${STORIES.join("")}`
    expect(read(article, PARAGRAPH, "defuddle", true).readableText).toContain(
      "Headline 11"
    )
    document.head.innerHTML = ""
    const part = STORIES.slice(0, 3).join("")
    expect(
      read(STORIES.join(""), part, "auto", false).readableText
    ).not.toContain("Headline 11")
  })
})

describe("resolvePageTitle", () => {
  beforeEach(() => {
    document.head.innerHTML = ""
    document.title = ""
  })

  it("uses the tab's own title, whatever the extractor kept of it", () => {
    const title = "acme/tide-4-tables · Acme Hub"
    expect(resolvePageTitle(makeDoc("", title), "Acme Hub")).toBe(title)
  })

  it("leaves out an unread count", () => {
    expect(resolvePageTitle(makeDoc("", "(3) Inbox"), "")).toBe("Inbox")
  })

  it("uses the extractor's title when the page has none", () => {
    expect(resolvePageTitle(makeDoc(""), "Real Article")).toBe("Real Article")
  })

  it("falls back to og:title when the extractor returned nothing", () => {
    document.head.innerHTML = `<meta property="og:title" content="OG Title" />`
    expect(resolvePageTitle(document, "")).toBe("OG Title")
  })

  it("falls back further to twitter:title when og:title is absent", () => {
    document.head.innerHTML = `<meta name="twitter:title" content="Twitter Title" />`
    expect(resolvePageTitle(document, "")).toBe("Twitter Title")
  })

  it("falls back to meta name='title' when og and twitter are absent", () => {
    document.head.innerHTML = `<meta name="title" content="Plain Meta Title" />`
    expect(resolvePageTitle(document, "")).toBe("Plain Meta Title")
  })

  it("returns 'Untitled' as a final fallback", () => {
    const doc = makeDoc("", "")
    expect(resolvePageTitle(doc, "")).toBe("Untitled")
  })

  it("prefers any real title over an untitled document", () => {
    const doc = makeDoc("", "Untitled document")
    expect(resolvePageTitle(doc, "Budget")).toBe("Budget")
    expect(resolvePageTitle(doc, "")).toBe("Untitled document")
  })
})
