import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => {
  const event = () => {
    const listeners = new Set<() => void>()
    return {
      addListener: (listener: () => void) => listeners.add(listener),
      removeListener: (listener: () => void) => listeners.delete(listener),
      fire: () => {
        for (const listener of listeners) listener()
      }
    }
  }
  return {
    queryCurrentPageTab: vi.fn(),
    classify: vi.fn(),
    pageAccess: true,
    setPageAccess: vi.fn(async () => undefined),
    reads: false,
    ownSources: false as boolean | undefined,
    selectedTabIds: [] as string[],
    onActivated: event(),
    onUpdated: event(),
    onRemoved: event()
  }
})

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { title?: string }) => `${key}:${options?.title}`
  })
}))
vi.mock("@/lib/browser-api", () => ({
  browser: {
    tabs: {
      onActivated: mocks.onActivated,
      onUpdated: mocks.onUpdated,
      onRemoved: mocks.onRemoved
    }
  }
}))
vi.mock("@/lib/current-page", () => ({
  queryCurrentPageTab: mocks.queryCurrentPageTab
}))
vi.mock("@/lib/browser-tab-access", () => ({
  classifyTabAccess: mocks.classify
}))
vi.mock("@/features/chat/hooks/use-chat-context-switch", () => ({
  useChatContextSwitch: () => [mocks.pageAccess, mocks.setPageAccess]
}))
vi.mock("@/features/chat/hooks/use-reads-open-page", () => ({
  useReadsOpenPage: () => mocks.reads
}))
vi.mock("@/features/chat/hooks/use-has-own-sources", () => ({
  useHasOwnSources: () => mocks.ownSources
}))
vi.mock("@/features/tabs/stores/selected-tabs-store", () => ({
  useSelectedTabs: () => ({ selectedTabIds: mocks.selectedTabIds })
}))

import { CurrentPageNote } from "../current-page-note"

const showAt = (path: string) => window.history.replaceState(null, "", path)

beforeEach(() => {
  mocks.pageAccess = true
  mocks.reads = false
  mocks.ownSources = false
  mocks.selectedTabIds = []
  mocks.classify.mockResolvedValue("ok")
  mocks.queryCurrentPageTab.mockResolvedValue({
    url: "https://a.example/",
    title: "Quarterly report"
  })
  showAt("/sidepanel.html?view=tab")
})
afterEach(() => showAt("/"))

it("names the page the chat tab would read, and follows it", async () => {
  render(<CurrentPageNote messages={[]} />)
  expect(
    await screen.findByText("chat.current_page:Quarterly report")
  ).toBeInTheDocument()

  mocks.queryCurrentPageTab.mockResolvedValue({
    url: "https://b.example/",
    title: "Another page"
  })
  mocks.onActivated.fire()
  expect(
    await screen.findByText("chat.current_page:Another page")
  ).toBeInTheDocument()
})

it.each(["restricted", "excluded"])(
  "names no page it would not read (%s)",
  async (access) => {
    mocks.classify.mockResolvedValue(access)
    const { container } = render(<CurrentPageNote messages={[]} />)
    await waitFor(() => expect(mocks.classify).toHaveBeenCalled())
    expect(container).toBeEmptyDOMElement()
  }
)

it("says nothing beside a page the model can read by itself, or while page access is off", () => {
  mocks.queryCurrentPageTab.mockClear()
  mocks.pageAccess = false
  const off = render(<CurrentPageNote messages={[]} />)
  expect(off.container).toBeEmptyDOMElement()
  off.unmount()

  mocks.pageAccess = true
  showAt("/sidepanel.html")
  const panel = render(<CurrentPageNote messages={[]} />)
  expect(panel.container).toBeEmptyDOMElement()
  expect(mocks.queryCurrentPageTab).not.toHaveBeenCalled()
})

it("names the page sent to a model that cannot ask for it, and lets it go", async () => {
  mocks.reads = true
  showAt("/sidepanel.html")
  const { container, rerender } = render(<CurrentPageNote messages={[]} />)
  expect(
    await screen.findByText("chat.current_page:Quarterly report")
  ).toBeInTheDocument()
  fireEvent.click(screen.getByRole("button"))
  expect(mocks.setPageAccess).toHaveBeenCalledExactlyOnceWith(false)

  mocks.selectedTabIds = ["7"]
  rerender(<CurrentPageNote messages={[]} />)
  expect(container).toBeEmptyDOMElement()

  /** Files or a knowledge set take the page's place in the question. */
  mocks.selectedTabIds = []
  for (const own of [true, undefined]) {
    mocks.ownSources = own
    rerender(<CurrentPageNote messages={[]} />)
    expect(container).toBeEmptyDOMElement()
  }
})
