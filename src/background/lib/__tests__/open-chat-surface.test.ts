import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  browser: {} as Record<string, unknown>,
  openChatTab: vi.fn(),
  isSidePanelOpen: vi.fn()
}))

vi.mock("@/lib/browser-api", () => ({ browser: mocks.browser }))
vi.mock("@/lib/chat-tab", () => ({
  openChatTab: mocks.openChatTab,
  isSidePanelOpen: mocks.isSidePanelOpen
}))
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn() }
}))

import { openChatSurface, toggleChatSurface } from "../open-chat-surface"

const panel = { open: vi.fn() }
const sidebar = { open: vi.fn(), toggle: vi.fn() }
const TAB = { id: 4, windowId: 7 }

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

beforeEach(() => {
  vi.resetAllMocks()
  panel.open.mockResolvedValue(undefined)
  sidebar.open.mockResolvedValue(undefined)
  sidebar.toggle.mockResolvedValue(undefined)
  mocks.openChatTab.mockResolvedValue(undefined)
  mocks.isSidePanelOpen.mockResolvedValue(false)
  vi.stubGlobal("chrome", {})
})

afterEach(() => {
  for (const key of Object.keys(mocks.browser)) delete mocks.browser[key]
  vi.unstubAllGlobals()
})

describe("on Chromium", () => {
  beforeEach(() => {
    mocks.browser.sidePanel = panel
  })

  it("opens the panel before anything is awaited", async () => {
    openChatSurface(TAB)
    expect(panel.open).toHaveBeenCalledWith({ windowId: 7, tabId: 4 })
    await settle()
    expect(mocks.openChatTab).not.toHaveBeenCalled()
  })

  it("opens the tab when the browser refuses the panel", async () => {
    panel.open.mockRejectedValue(new Error("no gesture"))
    openChatSurface(TAB)
    await settle()
    expect(mocks.isSidePanelOpen).toHaveBeenCalledWith(7)
    expect(mocks.openChatTab).toHaveBeenCalledOnce()
  })

  it("opens nothing more when the panel was already showing", async () => {
    panel.open.mockRejectedValue(new Error("no gesture"))
    mocks.isSidePanelOpen.mockResolvedValue(true)
    openChatSurface(TAB)
    await settle()
    expect(mocks.openChatTab).not.toHaveBeenCalled()
  })

  it("opens the tab without a window to put a panel in", async () => {
    openChatSurface(undefined)
    await settle()
    expect(panel.open).not.toHaveBeenCalled()
    expect(mocks.openChatTab).toHaveBeenCalledOnce()
  })
})

describe("on Firefox", () => {
  beforeEach(() => {
    mocks.browser.sidebarAction = sidebar
  })

  it("toggles the sidebar from the toolbar button, inside the click", async () => {
    toggleChatSurface(TAB)
    expect(sidebar.toggle).toHaveBeenCalledOnce()
    await settle()
    expect(sidebar.open).not.toHaveBeenCalled()
    expect(mocks.openChatTab).not.toHaveBeenCalled()
  })

  it("only opens it for text sent from a page", () => {
    openChatSurface(TAB)
    expect(sidebar.open).toHaveBeenCalledOnce()
    expect(sidebar.toggle).not.toHaveBeenCalled()
  })

  it.each([
    ["toggle", toggleChatSurface],
    ["open", openChatSurface]
  ] as const)("opens the tab when %s is refused", async (method, run) => {
    sidebar[method].mockRejectedValue(new Error("no gesture"))
    run(TAB)
    await settle()
    expect(mocks.openChatTab).toHaveBeenCalledOnce()
  })
})

it("opens the tab in a browser with neither", async () => {
  toggleChatSurface(TAB)
  await settle()
  expect(mocks.openChatTab).toHaveBeenCalledOnce()
})
