import { render, screen, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { SiteIconRequest } from "@/lib/site-icon"
import { SourceMark } from "../source-mark"

const findSiteIcon = vi.hoisted(() =>
  vi.fn<(request: SiteIconRequest) => Promise<string | undefined>>()
)
vi.mock("@/lib/site-icon", () => ({ findSiteIcon }))

beforeEach(() => {
  findSiteIcon.mockReset().mockResolvedValue(undefined)
})

describe("SourceMark", () => {
  it("shows the icon the browser has for the tab a page was read from", async () => {
    findSiteIcon.mockResolvedValue("data:image/png;base64,AA")
    const { container } = render(
      <SourceMark source={{ kind: "tab", title: "Herons", fileId: "12" }} />
    )
    await waitFor(() =>
      expect(container.querySelector("img")).toHaveAttribute(
        "src",
        "data:image/png;base64,AA"
      )
    )
    expect(findSiteIcon).toHaveBeenCalledWith({
      title: "Herons",
      url: undefined,
      tabId: 12
    })
  })

  it("keeps the letter when there is no icon or the search fails", async () => {
    findSiteIcon.mockRejectedValue(new Error("No tabs here"))
    render(
      <SourceMark
        source={{ kind: "web", title: "x", url: "https://bbc.com" }}
      />
    )
    await waitFor(() => expect(findSiteIcon).toHaveBeenCalled())
    expect(screen.getByText("B")).toBeInTheDocument()
  })

  it("gives a tab one letter, with its address or without", () => {
    render(
      <>
        <SourceMark source={{ kind: "tab", title: "Pelicans" }} />
        <SourceMark
          source={{ kind: "tab", title: "Pelicans", url: "https://a.test/" }}
        />
      </>
    )
    expect(screen.getAllByText("P")).toHaveLength(2)
  })

  it("looks for no icon for a file", () => {
    render(
      <SourceMark source={{ kind: "file", title: "a.pdf", fileId: "9" }} />
    )
    expect(findSiteIcon).not.toHaveBeenCalled()
  })
})
