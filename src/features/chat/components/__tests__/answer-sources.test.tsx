/** @vitest-environment jsdom */
import { fireEvent, render, screen, within } from "@testing-library/react"
import { useState } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { MarkdownRenderer } from "@/components/markdown-renderer"
import { answerSources } from "@/features/chat/lib/answer-sources"
import type { ChatMessage } from "@/types"
import type { SourceTarget } from "../citation-chip"
import { SourcesButton } from "../sources-button"
import { SourcesSheet } from "../sources-sheet"

const strings: Record<string, string> = {
  "chat.sources.citation": "Source: {{title}}",
  "chat.sources.page_number": "Page {{page}}",
  "chat.sources.copy_citation": "Copy {{title}}",
  "chat.sources.unified_aria": "View {{count}} sources",
  "chat.sources.unused_group": "Not used {{count}}"
}
const t = (key: string, values: Record<string, unknown> = {}) =>
  (strings[key] ?? key).replace(/\{\{(\w+)\}\}/g, (_, name) =>
    String(values[name])
  )
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t }) }))
const highlightPassage = vi.hoisted(() => vi.fn())
vi.mock("@/features/chat/lib/citation-passage", async (original) => ({
  ...(await original<object>()),
  highlightPassage
}))

const searchProvider = vi.hoisted(() => ({ current: "tavily" }))
vi.mock("@/features/web-search/stores/web-search-config-store", () => ({
  useWebSearchConfig: () => ({ config: { provider: searchProvider.current } })
}))

const file = (citationId: number, name: string, content: string, page = 1) => ({
  id: citationId,
  citationId,
  fileId: name,
  type: "file",
  title: name,
  content,
  page,
  score: 0.83
})
const web = (index: number, used = true) => ({
  title: `Site ${index}`,
  url: `https://site${index}.test/page`,
  excerpt: `excerpt ${index}`,
  source: "bing",
  used
})

const Answer = ({
  text,
  metrics,
  onePage
}: {
  text: string
  metrics: ChatMessage["metrics"]
  onePage?: boolean
}) => {
  const [target, setTarget] = useState<SourceTarget>()
  const [open, setOpen] = useState(false)
  const sources = answerSources(metrics, text)
  const onOpen = (next?: SourceTarget) => {
    setTarget(next)
    setOpen(true)
  }
  return (
    <>
      <MarkdownRenderer
        content={text}
        citations={{ sources: sources.sources, onOpen, onePage }}
      />
      <SourcesButton sources={sources} onClick={() => onOpen()} />
      <SourcesSheet
        sources={sources}
        open={open}
        onOpenChange={setOpen}
        target={target}
        feedbackQuery="query"
      />
    </>
  )
}
const withSearch = (...sources: object[]) =>
  ({
    toolRuns: [{ toolId: "web_search", category: "web", sources }]
  }) as unknown as ChatMessage["metrics"]

const scrollIntoView = vi.fn()
beforeEach(() => {
  Element.prototype.scrollIntoView = scrollIntoView
})
afterEach(() => vi.unstubAllGlobals())

describe("changing the search provider from the sources", () => {
  afterEach(() => {
    searchProvider.current = "tavily"
  })
  it.each([
    ["bing", [web(1)], 1],
    ["tavily", [web(1)], 0],
    ["bing", [], 0]
  ])("%s with %o", (provider, results, offers) => {
    searchProvider.current = provider
    const metrics = {
      citations: [file(1, "a.pdf", "text")],
      toolRuns: [{ toolId: "web_search", category: "web", sources: results }]
    } as unknown as ChatMessage["metrics"]
    render(
      <SourcesSheet
        sources={answerSources(metrics, "answer")}
        open
        onOpenChange={() => {}}
      />
    )
    expect(screen.queryAllByText("chat.web_search_setup.change")).toHaveLength(
      offers
    )
  })
})

describe("sources of an answer", () => {
  it("opens the cited passage from its name in the answer", async () => {
    render(
      <Answer
        text="Rose by 12% [doc-3]. Made up [doc-9]. Code `[doc-3]`"
        metrics={{
          ragSources: [
            file(1, "other.pdf", "unrelated"),
            file(2, "annual.pdf", "intro"),
            file(3, "annual.pdf", "Revenue rose by 12%.", 7)
          ]
        }}
      />
    )
    const chip = await screen.findByRole("button", {
      name: "Source: annual.pdf"
    })
    expect(chip.closest("p")).toHaveTextContent(
      "Rose by 12%annual.pdf. Made up [doc-9]. Code [doc-3]"
    )

    fireEvent.click(chip)
    const target = document.querySelector("[data-target-passage]")
    expect(target).toHaveTextContent("Revenue rose by 12%.")
    expect(target).toHaveTextContent("chat.match.strong")
    expect(scrollIntoView).toHaveBeenCalled()
    /** Only the source asked for is open. */
    const sheet = within(screen.getByRole("dialog"))
    expect(sheet.getByText("intro")).toBeInTheDocument()
    expect(sheet.getByRole("button", { name: "other.pdf" })).toHaveAttribute(
      "aria-expanded",
      "false"
    )
  })

  it("leads from a point of a page's summary to its place on the page", async () => {
    highlightPassage.mockResolvedValueOnce("ok").mockResolvedValue("closed")
    render(
      <Answer
        text="A point. [doc-1]"
        metrics={{ ragSources: [file(1, "7", "The passage it is from")] }}
        onePage
      />
    )
    const mark = await screen.findByRole("button", { name: "Source: 7" })
    expect(mark).toHaveTextContent(/^$/)
    fireEvent.click(mark)
    await vi.waitFor(() =>
      expect(highlightPassage).toHaveBeenCalledWith({
        tabId: 7,
        title: "7",
        texts: ["The passage it is from"]
      })
    )
    expect(screen.queryByRole("dialog")).toBeNull()
    fireEvent.click(mark)
    expect(await screen.findByRole("dialog")).toBeVisible()
  })

  it("copies a passage with its citation, title and page", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } })
    render(
      <Answer
        text="[doc-1]"
        metrics={{ ragSources: [file(1, "annual.pdf", "Revenue rose.", 7)] }}
      />
    )
    fireEvent.click(await screen.findByRole("button", { name: /^Source:/ }))
    fireEvent.click(screen.getByRole("button", { name: "Copy annual.pdf" }))
    expect(writeText).toHaveBeenLastCalledWith(
      "Revenue rose.\n\n[doc-1] annual.pdf · Page 7"
    )
  })

  it("names a citation of several sources by the first", async () => {
    render(
      <Answer
        text="Both agree [doc-1][doc-2]"
        metrics={{ ragSources: [file(1, "a.pdf", "x"), file(2, "b.pdf", "y")] }}
      />
    )
    expect(
      await screen.findByRole("button", { name: "Source: a.pdf, b.pdf" })
    ).toHaveTextContent("a.pdf+1")
  })

  it("names the site for a link that cites a page, and leaves other links", async () => {
    render(
      <Answer
        text="Early ([survey](https://site1.test/page)). Late [2](https://site2.test/page). See [the survey](https://site1.test/page), not [this](https://elsewhere.test)."
        metrics={withSearch(web(1), web(2))}
      />
    )
    const chip = await screen.findByRole("button", { name: "Source: Site 1" })
    expect(chip).toHaveTextContent("Site1")
    expect(chip.closest("p")).toHaveTextContent(
      "EarlySite1. LateSite2. See the survey, not this."
    )
    expect(screen.getAllByRole("link").map((link) => link.textContent)).toEqual(
      ["the survey", "this"]
    )
  })

  it("lists what was given but not cited, and never loads a remote image", () => {
    render(
      <Answer text="Hi" metrics={withSearch(web(1), web(2), web(3, false))} />
    )
    const summary = screen.getByRole("button", { name: "View 2 sources" })
    fireEvent.click(summary)
    expect(screen.getByRole("link", { name: "Site 1" })).toHaveAttribute(
      "href",
      "https://site1.test/page"
    )
    expect(screen.queryByText("Site 3")).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "Not used 1" }))
    expect(screen.getByRole("link", { name: "Site 3" })).toBeInTheDocument()
    for (const image of document.querySelectorAll("img"))
      expect(image.src).toContain("assets/search-engines/")
  })

  it("opens on the unused results when nothing else was found", () => {
    render(<Answer text="Hi" metrics={withSearch(web(1, false))} />)
    fireEvent.click(screen.getByRole("button", { name: "View 1 sources" }))
    expect(screen.getByRole("link", { name: "Site 1" })).toBeInTheDocument()
  })

  it("shows no button for an answer without sources", () => {
    render(<Answer text="Hi" metrics={{}} />)
    expect(screen.queryByRole("button")).toBeNull()
  })
})
