import { fireEvent, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { UnifiedSourcesButton } from "../unified-sources-button"

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: { page?: number; title?: string }) => {
      if (key === "chat.sources.page_number") return `Page ${values?.page}`
      if (key === "chat.sources.copy_citation") {
        return `Copy citation for ${values?.title}`
      }
      return key
    }
  })
}))

describe("UnifiedSourcesSheet", () => {
  afterEach(() => vi.restoreAllMocks())

  it("shows provider citations without loading remote images, including expanded rows", () => {
    render(
      <UnifiedSourcesButton
        webCitations={Array.from({ length: 5 }, (_, index) => ({
          url: `https://source-${index}.test/page`,
          title: `Source ${index}`
        }))}
      />
    )

    fireEvent.click(
      screen.getByRole("button", { name: "chat.sources.unified_aria" })
    )
    expect(screen.getAllByRole("link")).toHaveLength(4)
    expect(document.querySelector("img")).toBeNull()

    fireEvent.click(
      screen.getByRole("button", { name: /chat.sources.show_more/ })
    )
    fireEvent.click(screen.getByRole("button", { name: "Source 4" }))
    expect(screen.getAllByRole("link")).toHaveLength(5)
    expect(screen.getByRole("link", { name: "source-4.test" })).toHaveAttribute(
      "href",
      "https://source-4.test/page"
    )
    expect(document.querySelector("img")).toBeNull()
  })

  it("copies a saved excerpt with its citation ID, title and page while keeping section copy unchanged", () => {
    const writeText = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockResolvedValue(undefined)
    render(
      <UnifiedSourcesButton
        showRetrievedChunks={false}
        usedContextChunks={[
          {
            id: 0,
            source: "rag",
            citationId: 2,
            title: "Annual report.pdf",
            excerpt: "Revenue rose by 12%.",
            page: 7,
            score: 0.8
          }
        ]}
      />
    )

    fireEvent.click(
      screen.getByRole("button", { name: "chat.sources.unified_aria" })
    )
    fireEvent.click(
      screen.getByRole("button", { name: /Annual report.pdf.*Page 7/ })
    )
    fireEvent.click(
      screen.getByRole("button", {
        name: "Copy citation for Annual report.pdf"
      })
    )
    expect(writeText).toHaveBeenLastCalledWith(
      "Revenue rose by 12%.\n\n[doc-2] Annual report.pdf · Page 7"
    )
    fireEvent.click(screen.getByRole("button", { name: "chat.actions.copy" }))
    expect(writeText).toHaveBeenLastCalledWith("Revenue rose by 12%.")
  })

  it("copies attribution for provider citations that have no excerpt", () => {
    const writeText = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockResolvedValue(undefined)
    render(
      <UnifiedSourcesButton
        webCitations={[
          { url: "https://guide.test/page", title: "Provider guide" },
          { url: "https://other.test/page" }
        ]}
      />
    )

    fireEvent.click(
      screen.getByRole("button", { name: "chat.sources.unified_aria" })
    )
    fireEvent.click(screen.getByRole("button", { name: "Provider guide" }))
    fireEvent.click(
      screen.getByRole("button", { name: "Copy citation for Provider guide" })
    )
    expect(writeText).toHaveBeenLastCalledWith(
      "Provider guide\nhttps://guide.test/page"
    )
    fireEvent.click(
      screen.getByRole("button", { name: "https://other.test/page" })
    )
    fireEvent.click(
      screen.getByRole("button", {
        name: "Copy citation for https://other.test/page"
      })
    )
    expect(writeText).toHaveBeenLastCalledWith("https://other.test/page")
  })

  it("buckets a score into a named match and reads chat sources by role", () => {
    render(
      <UnifiedSourcesButton
        ragSources={[
          {
            id: 1,
            source: "chat",
            role: "assistant",
            title: "Previous conversation (assistant; unverified)",
            content: "we agreed on Tuesday",
            score: 0.83
          }
        ]}
      />
    )

    fireEvent.click(
      screen.getByRole("button", { name: "chat.sources.unified_aria" })
    )
    expect(screen.getByText("chat.match.strong")).toBeInTheDocument()
    expect(screen.queryByText("0.83")).toBeNull()
    expect(document.querySelector(".lucide-bot")).not.toBeNull()
  })
})
