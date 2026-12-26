import { browser } from "@/lib/browser-api"
import { isSidePanelOpen, openChatTab } from "@/lib/chat-tab"
import { getErrorMessage } from "@/lib/error-utils"
import { logger } from "@/lib/logger"
import type { ChromeSidePanel } from "@/types"

interface FirefoxSidebar {
  open: () => Promise<void>
  toggle?: () => Promise<void>
}

type SourceTab = { id?: number; windowId?: number }

const getSidePanel = (): ChromeSidePanel | undefined => {
  const native = globalThis.chrome?.sidePanel
  if (typeof native?.open === "function") return native as ChromeSidePanel
  const { sidePanel } = browser as unknown as { sidePanel?: ChromeSidePanel }
  return typeof sidePanel?.open === "function" ? sidePanel : undefined
}

const getSidebar = (): FirefoxSidebar | undefined =>
  (browser as unknown as { sidebarAction?: FirefoxSidebar }).sidebarAction

/** Without a panel beside the page there is nowhere to search it from. */
export const hasChatPanel = (): boolean => !!(getSidePanel() ?? getSidebar())

export const openChatTabFromBackground = (): Promise<void> =>
  openChatTab().catch((error) => {
    logger.warn("Failed to open the chat tab", "ChatSurface", {
      error: getErrorMessage(error)
    })
  })

/**
 * A refused request does not mean the panel is closed: without a user gesture
 * the browser refuses even for a window whose panel is already open.
 */
const fallBackToTab = async (
  windowId: number | undefined,
  error?: unknown
): Promise<void> => {
  if (await isSidePanelOpen(windowId)) return
  logger.info("No side panel opened; using a tab", "ChatSurface", {
    error: error === undefined ? undefined : getErrorMessage(error)
  })
  await openChatTabFromBackground()
}

/**
 * Open the chat for a tab: the side panel, the Firefox sidebar, or a full tab
 * when the browser has neither or refuses.
 *
 * Must be called before anything is awaited. Both browsers accept the request
 * only inside the click or key press that asked for it.
 */
export const openChatSurface = (tab?: SourceTab): void => {
  const windowId = tab?.windowId
  const sidePanel = getSidePanel()
  if (sidePanel && windowId) {
    sidePanel
      .open(tab?.id ? { windowId, tabId: tab.id } : { windowId })
      .catch((error: unknown) => fallBackToTab(windowId, error))
    return
  }
  const sidebar = sidePanel ? undefined : getSidebar()
  if (sidebar) {
    sidebar.open().catch((error: unknown) => fallBackToTab(windowId, error))
    return
  }
  void fallBackToTab(windowId)
}

/** The Firefox toolbar button. Chromium toggles its panel natively. */
export const toggleChatSurface = (tab?: SourceTab): void => {
  const sidebar = getSidePanel() ? undefined : getSidebar()
  if (!sidebar?.toggle) {
    openChatSurface(tab)
    return
  }
  sidebar
    .toggle()
    .catch((error: unknown) => fallBackToTab(tab?.windowId, error))
}
