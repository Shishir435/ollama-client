import { render, screen, waitFor } from "@testing-library/react"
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
  useChatContextSwitch: () => [mocks.pageAccess]
}))

import { CurrentPageNote } from "../current-page-note"

const showAt = (path: string) => window.history.replaceState(null, "", path)

beforeEach(() => {
  mocks.pageAccess = true
  mocks.classify.mockResolvedValue("ok")
  mocks.queryCurrentPageTab.mockResolvedValue({
    url: "https://a.example/",
    title: "Quarterly report"
  })
  showAt("/sidepanel.html?view=tab")
})
afterEach(() => showAt("/"))

it("names the page the chat tab would read, and follows it", async () => {
  render(<CurrentPageNote />)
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
    const { container } = render(<CurrentPageNote />)
    await waitFor(() => expect(mocks.classify).toHaveBeenCalled())
    expect(container).toBeEmptyDOMElement()
  }
)

it("says nothing in the side panel, or while page access is off", () => {
  mocks.queryCurrentPageTab.mockClear()
  mocks.pageAccess = false
  const off = render(<CurrentPageNote />)
  expect(off.container).toBeEmptyDOMElement()
  off.unmount()

  mocks.pageAccess = true
  showAt("/sidepanel.html")
  const panel = render(<CurrentPageNote />)
  expect(panel.container).toBeEmptyDOMElement()
  expect(mocks.queryCurrentPageTab).not.toHaveBeenCalled()
})
