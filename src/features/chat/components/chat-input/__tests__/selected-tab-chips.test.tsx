import { fireEvent, render, screen } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { SelectedTabChips } from "../selected-tab-chips"

const { chooseTabs, rereadTab, state } = vi.hoisted(() => ({
  chooseTabs: vi.fn(),
  rereadTab: vi.fn(),
  state: {
    selected: [] as string[],
    status: {} as Record<string, Record<string, unknown>>
  }
}))

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: { title?: string; percent?: number }) =>
      values ? `${key}:${values.title ?? values.percent}` : key
  })
}))
vi.mock("@/features/tabs/hooks/use-open-tab", () => ({
  useOpenTabs: () => ({
    tabs: [
      { id: 1, title: "Herons" },
      { id: 2, title: "", url: "https://pelicans.example/" },
      { id: 3, title: "Tides" }
    ]
  })
}))
vi.mock("@/features/tabs/hooks/use-tab-contents", () => ({ rereadTab }))
vi.mock("@/features/tabs/hooks/use-tab-status-map", () => ({
  useTabStatusMap: () => (id: string) => state.status[id] ?? {}
}))
vi.mock("@/features/tabs/stores/selected-tabs-store", () => ({
  useSelectedTabs: () => ({ selectedTabIds: state.selected })
}))
vi.mock("@/features/chat/hooks/use-tab-choice", () => ({
  useTabChoice: () => chooseTabs
}))

describe("SelectedTabChips", () => {
  beforeEach(() => {
    chooseTabs.mockClear()
    state.selected = []
    state.status = {}
  })

  it("shows nothing while no tab is chosen", () => {
    const { container } = render(<SelectedTabChips />)
    expect(container).toBeEmptyDOMElement()
  })

  it("names each chosen tab that is still open", () => {
    state.selected = ["1", "2", "99"]
    render(<SelectedTabChips />)

    expect(screen.getAllByRole("listitem")).toHaveLength(2)
    expect(screen.getByText("Herons")).toBeInTheDocument()
    expect(screen.getByText("https://pelicans.example/")).toBeInTheDocument()
  })

  it("leaves out the page that already has its own chip", () => {
    state.selected = ["1", "3"]
    render(<SelectedTabChips stagedPageId="1" />)

    expect(screen.queryByText("Herons")).toBeNull()
    expect(screen.getByText("Tides")).toBeInTheDocument()
  })

  it("unchooses one tab and keeps the rest, the staged page included", () => {
    state.selected = ["1", "2", "3"]
    render(<SelectedTabChips stagedPageId="1" />)
    fireEvent.click(
      screen.getByRole("button", {
        name: "welcome.prompts.summarize.remove:Tides"
      })
    )

    expect(chooseTabs).toHaveBeenCalledWith(["1", "2"])
  })

  it("opens what was read, and offers the rest of the page", () => {
    state.selected = ["1", "3"]
    state.status = {
      "1": { data: { html: "Main text", read: { percent: 62, whole: false } } },
      "3": { data: { html: "All of it", read: { percent: 100, whole: true } } }
    }
    render(<SelectedTabChips />)
    expect(screen.getAllByText(/%$/)).toHaveLength(1)

    fireEvent.click(
      screen.getByRole("button", {
        name: "tabs.select.view_content_named:Herons"
      })
    )
    expect(screen.getByText("Main text")).toBeInTheDocument()
    expect(screen.getByText("tabs.read.main:62")).toBeInTheDocument()
    fireEvent.click(
      screen.getByRole("button", { name: "tabs.read.take_whole" })
    )
    expect(rereadTab).toHaveBeenCalledWith("1", "whole")
  })

  it("names an article instead of a share that makes it look cut short", () => {
    state.selected = ["1"]
    state.status = {
      "1": {
        data: {
          html: "The story",
          read: { percent: 23, whole: false, article: true }
        }
      }
    }
    render(<SelectedTabChips />)
    expect(screen.getByText("tabs.read.article_only")).toBeInTheDocument()
    expect(screen.queryByText(/%$/)).toBeNull()

    fireEvent.click(
      screen.getByRole("button", {
        name: "tabs.select.view_content_named:Herons"
      })
    )
    expect(screen.getByText("tabs.read.article:23")).toBeInTheDocument()
    expect(
      screen.getByRole("button", { name: "tabs.read.take_whole" })
    ).toBeInTheDocument()
  })

  it("says why a tab could not be read", () => {
    state.selected = ["1"]
    state.status = { "1": { error: "failed", issue: "pdf_file_access" } }
    render(<SelectedTabChips />)

    expect(screen.getByRole("listitem")).toHaveAttribute(
      "title",
      "tabs.read_issue.pdf_file_access"
    )
  })
})
