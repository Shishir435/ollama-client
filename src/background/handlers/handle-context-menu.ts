import {
  hasChatPanel,
  openChatSurface,
  openChatTabFromBackground
} from "@/background/lib/open-chat-surface"
import { postSelectionToSidePanels } from "@/background/lib/selection-bridge"
import { stageSelectionContext } from "@/background/lib/selection-context-handoff"
import { browser } from "@/lib/browser-api"
import { isChatTabUrl } from "@/lib/chat-tab"
import {
  ADD_SELECTION_CONTEXT_MENU_ID,
  DEFAULT_CONTEXT_MENU_ID,
  FIND_PAGE_MENU_ID,
  LEGACY_CONTEXT_MENU_ID,
  MESSAGE_KEYS,
  OPEN_IN_TAB_MENU_ID,
  STORAGE_KEYS
} from "@/lib/constants"
import { getErrorMessage } from "@/lib/error-utils"
import { logger } from "@/lib/logger"
import { getActivePerSiteProfile } from "@/lib/per-site-profiles"
import { setPlasmoStoredValue } from "@/lib/plasmo-global-storage"
import type { SelectionChatHandoff } from "@/protocol/selection-handoff"
import type { PendingFindPage } from "@/types/messaging"

let isContextMenuListenerRegistered = false

/**
 * English copy for the default locale, kept here only for contexts without
 * the extension i18n API (unit tests, a missing catalog entry). The shipped
 * text is the `askSelectionMenu` message. `contextMenus.create` rejects an
 * empty title, so the menu must never be created with one.
 */
const DEFAULT_LOCALE_MENU_TITLE = "Ask Ollama Client about this"

const DEFAULT_LOCALE_CONTEXT_MENU_TITLE = "Add selection to chat as context"

const DEFAULT_LOCALE_OPEN_IN_TAB_TITLE = "Open chat in tab"

const DEFAULT_LOCALE_FIND_PAGE_TITLE = "Find on this page"

const selectionContextMenuTitle = (): string => {
  try {
    return (
      browser.i18n?.getMessage?.("addSelectionContextMenu") ||
      DEFAULT_LOCALE_CONTEXT_MENU_TITLE
    )
  } catch {
    return DEFAULT_LOCALE_CONTEXT_MENU_TITLE
  }
}

const selectionMenuTitle = (): string => {
  try {
    return (
      browser.i18n?.getMessage?.("askSelectionMenu") ||
      DEFAULT_LOCALE_MENU_TITLE
    )
  } catch {
    return DEFAULT_LOCALE_MENU_TITLE
  }
}

const openInTabMenuTitle = (): string => {
  try {
    return (
      browser.i18n?.getMessage?.("openInTabMenu") ||
      DEFAULT_LOCALE_OPEN_IN_TAB_TITLE
    )
  } catch {
    return DEFAULT_LOCALE_OPEN_IN_TAB_TITLE
  }
}

const findPageMenuTitle = (): string => {
  try {
    return (
      browser.i18n?.getMessage?.("findPageMenu") ||
      DEFAULT_LOCALE_FIND_PAGE_TITLE
    )
  } catch {
    return DEFAULT_LOCALE_FIND_PAGE_TITLE
  }
}

/** Manifest V2 calls the toolbar button's own menu by its older name. */
const toolbarMenuContext = () =>
  browser.runtime.getManifest?.().manifest_version === 2
    ? "browser_action"
    : "action"

const removeContextMenu = (id: string) => {
  try {
    const removal = browser.contextMenus.remove(id)
    if (removal && typeof removal.catch === "function") {
      return removal.catch((error) => {
        logger.debug("Context menu cleanup skipped", "initializeContextMenu", {
          error: getErrorMessage(error)
        })
      })
    }

    return Promise.resolve()
  } catch (error) {
    logger.debug("Context menu cleanup skipped", "initializeContextMenu", {
      error: getErrorMessage(error)
    })
    return Promise.resolve()
  }
}

export const initializeContextMenu = () => {
  Promise.all([
    removeContextMenu(DEFAULT_CONTEXT_MENU_ID),
    removeContextMenu(LEGACY_CONTEXT_MENU_ID),
    removeContextMenu(ADD_SELECTION_CONTEXT_MENU_ID),
    removeContextMenu(OPEN_IN_TAB_MENU_ID),
    removeContextMenu(FIND_PAGE_MENU_ID)
  ]).finally(() => {
    browser.contextMenus.create({
      id: DEFAULT_CONTEXT_MENU_ID,
      title: selectionMenuTitle(),
      contexts: ["selection"]
    })
    browser.contextMenus.create({
      id: ADD_SELECTION_CONTEXT_MENU_ID,
      title: selectionContextMenuTitle(),
      contexts: ["selection"]
    })
    browser.contextMenus.create({
      id: OPEN_IN_TAB_MENU_ID,
      title: openInTabMenuTitle(),
      contexts: [toolbarMenuContext()]
    })
    if (hasChatPanel()) {
      browser.contextMenus.create({
        id: FIND_PAGE_MENU_ID,
        title: findPageMenuTitle(),
        contexts: ["page"],
        documentUrlPatterns: ["http://*/*", "https://*/*"]
      })
    }
  })

  if (isContextMenuListenerRegistered) {
    return
  }

  isContextMenuListenerRegistered = true

  // NOTE: the listener is intentionally NOT `async`. The panel must be opened
  // synchronously inside the click's user activation; any `await` before
  // it (e.g. persisting the selection) drops the gesture and the browser rejects
  // the open. So we open first, then return the async delivery work as a promise.
  browser.contextMenus.onClicked.addListener((info, tab) => {
    if (info.menuItemId === OPEN_IN_TAB_MENU_ID) {
      return openChatTabFromBackground()
    }
    if (info.menuItemId === FIND_PAGE_MENU_ID) {
      openChatSurface(tab)
      return requestFindPage(tab?.windowId)
    }
    /** Text selected in the chat tab goes back to that chat, not to a panel. */
    const fromChatTab = isChatTabUrl(tab?.url)
    const open = () => {
      if (!fromChatTab) openChatSurface(tab)
    }
    const deliver = async (send: () => Promise<void>) => {
      for (const url of new Set([tab?.url, info.frameUrl, info.pageUrl])) {
        if (url && (await getActivePerSiteProfile(url))?.localOnly) return
      }
      await send()
    }
    if (
      info.menuItemId === ADD_SELECTION_CONTEXT_MENU_ID &&
      info.selectionText
    ) {
      open()
      return deliver(() =>
        deliverSelectionContext(
          info.selectionText!,
          fromChatTab ? { windowId: tab?.windowId } : tab
        )
      )
    }
    if (
      (info.menuItemId === DEFAULT_CONTEXT_MENU_ID ||
        info.menuItemId === LEGACY_CONTEXT_MENU_ID) &&
      info.selectionText
    ) {
      const selectionText = info.selectionText
      open()
      return deliver(() => deliverSelection(selectionText, tab?.windowId))
    }
  })
}

/** Left in storage, where both an open panel and one still loading see it. */
const requestFindPage = async (windowId?: number) => {
  const request: PendingFindPage = {
    at: Date.now(),
    ...(windowId !== undefined && { windowId })
  }
  try {
    await setPlasmoStoredValue(STORAGE_KEYS.BROWSER.PENDING_FIND_PAGE, request)
  } catch (err) {
    logger.warn("Could not ask for the page search", "initializeContextMenu", {
      error: getErrorMessage(err)
    })
  }
}

/**
 * Stage the selection as chat context and tell the open panels. The tab comes
 * from the click, so the source is the page the text was selected on.
 */
const deliverSelectionContext = async (
  selectionText: string,
  tab: Parameters<typeof stageSelectionContext>[1]
) => {
  try {
    postSelectionToSidePanels(await stageSelectionContext(selectionText, tab))
  } catch (err) {
    logger.warn("Could not stage selection context", "initializeContextMenu", {
      error: getErrorMessage(err)
    })
  }
}

/** Persist + broadcast the selection. Runs after the panel is already opening. */
const deliverSelection = async (selectionText: string, windowId?: number) => {
  let handoff: SelectionChatHandoff = {
    kind: "quote",
    id: crypto.randomUUID(),
    text: selectionText,
    ...(windowId !== undefined && { windowId })
  }
  // Persist so a freshly-mounted sidepanel can pick it up on first render. A
  // storage failure (e.g. quota) shouldn't reject and surface as an unhandled
  // rejection — Chrome ignores this listener's return value — and the live
  // broadcast below still reaches an already-open panel regardless.
  try {
    await setPlasmoStoredValue(
      STORAGE_KEYS.BROWSER.PENDING_SELECTION_TEXT,
      handoff
    )
  } catch (err) {
    handoff = selectionText
    logger.warn(
      "Could not persist pending selection",
      "initializeContextMenu",
      {
        error: getErrorMessage(err)
      }
    )
  }

  postSelectionToSidePanels(handoff)
  setTimeout(() => {
    postSelectionToSidePanels(handoff)
  }, 500)

  await browser.runtime
    .sendMessage({
      type: MESSAGE_KEYS.BROWSER.ADD_SELECTION_TO_CHAT,
      payload: handoff,
      fromBackground: true
    })
    .catch((err) => {
      logger.warn("Could not send selection to chat", "initializeContextMenu", {
        error: err
      })
    })
}
