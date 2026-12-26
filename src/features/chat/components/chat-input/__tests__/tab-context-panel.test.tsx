import { fireEvent, render, screen } from "@testing-library/react"
import type { ComponentProps } from "react"
import { describe, expect, it, vi } from "vitest"
import { TabContextPanel } from "../tab-context-panel"

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (
      key: string,
      values?: { count?: number; ready?: number; selected?: number }
    ) => {
      if (key === "tabs.select.ready") {
        return `${values?.ready}/${values?.selected} selected tabs ready`
      }
      return values?.count === undefined ? key : `${key}:${values.count}`
    }
  })
}))

const options = [
  { value: "1", label: "One" },
  { value: "2", label: "Two" },
  { value: "3", label: "Three" }
]

const renderPanel = (
  props: Partial<ComponentProps<typeof TabContextPanel>>
) => {
  const toggleAllVisible = vi.fn()
  render(
    <TabContextPanel
      filteredTabOptions={options}
      allVisibleSelected={false}
      toggleAllVisible={toggleAllVisible}
      tabContents={{}}
      getTabStatus={() => ({ loading: false })}
      selectedTabIds={[]}
      tabSearch=""
      setTabSearch={vi.fn()}
      refreshTabs={vi.fn()}
      toggleTab={vi.fn()}
      openPreview={vi.fn()}
      {...props}
    />
  )
  return toggleAllVisible
}

describe("TabContextPanel select all", () => {
  it("applies in one click for a local provider", () => {
    const toggleAllVisible = renderPanel({ remoteProvider: false })
    fireEvent.click(screen.getByLabelText("tabs.select.select_all"))
    expect(toggleAllVisible).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole("alert")).toBeNull()
  })

  it("asks first when many tabs would go to a remote provider", () => {
    const toggleAllVisible = renderPanel({ remoteProvider: true })
    fireEvent.click(screen.getByLabelText("tabs.select.select_all"))
    expect(toggleAllVisible).not.toHaveBeenCalled()
    expect(screen.getByRole("alert").textContent).toContain(
      "tabs.select.remote_confirm:3"
    )
    fireEvent.click(screen.getByText("tabs.select.remote_confirm_apply:3"))
    expect(toggleAllVisible).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole("alert")).toBeNull()
  })

  it("cancel leaves the selection alone", () => {
    const toggleAllVisible = renderPanel({ remoteProvider: true })
    fireEvent.click(screen.getByLabelText("tabs.select.select_all"))
    fireEvent.click(screen.getByText("tabs.select.remote_confirm_cancel"))
    expect(toggleAllVisible).not.toHaveBeenCalled()
    expect(screen.queryByRole("alert")).toBeNull()
  })

  it("does not ask when only one tab would be added", () => {
    const toggleAllVisible = renderPanel({
      remoteProvider: true,
      selectedTabIds: ["1", "2"]
    })
    fireEvent.click(screen.getByLabelText("tabs.select.select_all"))
    expect(toggleAllVisible).toHaveBeenCalledTimes(1)
  })
})

describe("TabContextPanel readiness", () => {
  it("counts usable reads, including partial ones, and excludes loading, failed and empty reads", () => {
    renderPanel({
      filteredTabOptions: [...options, { value: "4", label: "Four" }],
      selectedTabIds: ["1", "2", "3", "4"],
      tabContents: {
        1: { html: "Video page text" },
        2: { html: "Reading a newer copy" },
        3: { html: "Stale text after an error" },
        4: { html: " " }
      },
      getTabStatus: (id) => ({
        loading: id === "2",
        error: id === "3" ? "Read failed" : null,
        issue: id === "1" ? "transcript_no_captions" : null
      })
    })

    expect(screen.getByText("1/4 selected tabs ready")).toHaveTextContent(
      "tabs.select.unreadable:1"
    )
    expect(screen.getByRole("button", { name: "Three" })).toHaveAttribute(
      "aria-pressed",
      "true"
    )
  })
})

describe("TabContextPanel read issues", () => {
  const renderWithIssues = (
    issues: Record<string, import("@/lib/tab-read-issue").TabReadIssue>,
    contents: Record<number, { html: string }> = {},
    selected: string[] = []
  ) =>
    render(
      <TabContextPanel
        filteredTabOptions={options}
        allVisibleSelected={false}
        toggleAllVisible={vi.fn()}
        tabContents={contents}
        getTabStatus={(id) => ({ loading: false, issue: issues[id] ?? null })}
        selectedTabIds={selected}
        tabSearch=""
        setTabSearch={vi.fn()}
        refreshTabs={vi.fn()}
        toggleTab={vi.fn()}
        openPreview={vi.fn()}
      />
    )

  it("tells the user why a tab did not read, in place of an empty preview", () => {
    renderWithIssues({ "1": "pdf_file_access", "2": "pdf_no_text" }, {}, [
      "1",
      "2",
      "3"
    ])

    expect(
      screen.getByText("tabs.read_issue.pdf_file_access")
    ).toBeInTheDocument()
    /** Shared PDF reasons reuse the upload sentence, so it is translated once. */
    expect(
      screen.getByText("file_upload.errors.pdf_no_text")
    ).toBeInTheDocument()
    expect(screen.getAllByText("tabs.inspector.no_content")).toHaveLength(1)
  })

  it("keeps the content preview beside an issue about part of it", () => {
    renderWithIssues(
      { "1": "transcript_no_captions" },
      { 1: { html: "Video page text" } }
    )

    expect(
      screen.getByText("tabs.read_issue.transcript_no_captions")
    ).toBeInTheDocument()
    expect(screen.getByText("Video page text")).toBeInTheDocument()
  })

  it("says a tab has no content only once it is chosen", () => {
    renderWithIssues({}, {}, ["1"])
    expect(screen.queryByText(/tabs\.read_issue\./)).toBeNull()
    expect(screen.getAllByText("tabs.inspector.no_content")).toHaveLength(1)
  })
})

describe("TabContextPanel page share", () => {
  it("says so only where a real part of the page was left out", () => {
    const html = "text"
    renderPanel({
      selectedTabIds: ["1", "2", "3"],
      tabContents: {
        1: { html, read: { percent: 62, whole: false } },
        2: { html, read: { percent: 100, whole: true } },
        3: { html, read: { percent: 97, whole: false } }
      }
    })
    expect(screen.getAllByText("tabs.read.main")).toHaveLength(1)
  })

  it("calls an article an article", () => {
    const read = { percent: 23, whole: false, article: true }
    renderPanel({
      selectedTabIds: ["1"],
      tabContents: { 1: { html: "text", read } }
    })
    expect(screen.getByText("tabs.read.article")).toBeInTheDocument()
    expect(screen.queryByText("tabs.read.main")).toBeNull()
  })
})

describe("TabContextPanel compare", () => {
  const ready = { html: "text" }
  const status = (id: string) =>
    id === "3" ? { loading: false, error: "failed" } : { loading: false }

  it("compares the readable tabs when one selected tab failed", () => {
    const onCompare = vi.fn()
    renderPanel({
      onCompare,
      selectedTabIds: ["1", "2", "3"],
      tabContents: { 1: ready, 2: ready, 3: ready },
      getTabStatus: status
    })
    fireEvent.click(screen.getByRole("button", { name: "smart.compare" }))
    expect(onCompare).toHaveBeenCalledWith(["1", "2"])
  })

  it("explains why compare is disabled with fewer than two readable tabs", () => {
    const onCompare = vi.fn()
    renderPanel({
      onCompare,
      selectedTabIds: ["1", "3"],
      tabContents: { 1: ready, 3: ready },
      getTabStatus: status
    })
    const button = screen.getByRole("button", { name: "smart.compare" })
    expect(button).toBeDisabled()
    expect(screen.getByText("smart.compareNeedsTwo")).toBeTruthy()
  })

  it("enables compare with exactly two readable tabs and no hint", () => {
    const onCompare = vi.fn()
    renderPanel({
      onCompare,
      selectedTabIds: ["1", "2"],
      tabContents: { 1: ready, 2: ready },
      getTabStatus: status
    })
    const button = screen.getByRole("button", { name: "smart.compare" })
    expect(button).toBeEnabled()
    expect(button).not.toHaveAttribute("aria-describedby")
    expect(screen.queryByText("smart.compareNeedsTwo")).toBeNull()
  })

  it("links the disabled button to its hint", () => {
    renderPanel({
      onCompare: vi.fn(),
      selectedTabIds: ["1", "3"],
      tabContents: { 1: ready, 3: ready },
      getTabStatus: status
    })
    const hint = screen.getByText("smart.compareNeedsTwo")
    expect(
      screen.getByRole("button", { name: "smart.compare" })
    ).toHaveAttribute("aria-describedby", hint.id)
  })

  it("does not count a tab that is still loading as readable", () => {
    renderPanel({
      onCompare: vi.fn(),
      selectedTabIds: ["1", "2"],
      tabContents: { 1: ready, 2: ready },
      getTabStatus: (id) => ({ loading: id === "2" })
    })
    expect(screen.getByRole("button", { name: "smart.compare" })).toBeDisabled()
    expect(screen.getByText("smart.compareNeedsTwo")).toBeTruthy()
  })

  it("offers no compare for a single selected tab", () => {
    renderPanel({
      onCompare: vi.fn(),
      selectedTabIds: ["1"],
      tabContents: { 1: ready }
    })
    expect(screen.queryByRole("button", { name: "smart.compare" })).toBeNull()
  })
})
