import type { Tabs } from "webextension-polyfill"
import { browser } from "@/lib/browser-api"

/** Only `openChatTab` adds the marker, so the side panel never sees itself as a tab. */
const CHAT_TAB_PATH = "sidepanel.html?view=tab"

const chatTabUrl = (sessionId?: string | null): string =>
  browser.runtime.getURL(CHAT_TAB_PATH) + chatTabHash(sessionId)

/** The chat a tab shows lives in its address, so a reload keeps it. */
export const chatTabHash = (sessionId?: string | null): string =>
  sessionId ? `#chat=${encodeURIComponent(sessionId)}` : ""

export const isChatTabUrl = (url?: string): boolean =>
  !!url?.startsWith(browser.runtime.getURL(CHAT_TAB_PATH))

/** Whether this page is the chat in a full browser tab. */
export const isChatTab = (): boolean =>
  `${globalThis.location?.pathname}${globalThis.location?.search}` ===
  `/${CHAT_TAB_PATH}`

export const addressedChat = (): string | null =>
  isChatTab()
    ? new URLSearchParams(globalThis.location.hash.slice(1)).get("chat")
    : null

/** Chrome reports a tab that is still loading only through `pendingUrl`. */
const tabUrl = (tab: Tabs.Tab): string | undefined =>
  tab.url || (tab as { pendingUrl?: string }).pendingUrl

const showChatTab = async (sessionId?: string | null): Promise<void> => {
  const existing = (await browser.tabs.query({})).find((tab) =>
    isChatTabUrl(tabUrl(tab))
  )
  if (existing?.id === undefined) {
    await browser.tabs.create({ url: chatTabUrl(sessionId) })
    return
  }
  const url = sessionId ? chatTabUrl(sessionId) : undefined
  /** Only the hash differs, so the open page switches chat without reloading. */
  await browser.tabs.update(existing.id, {
    active: true,
    ...(url && url !== tabUrl(existing) ? { url } : {})
  })
  if (existing.windowId !== undefined)
    await browser.windows.update(existing.windowId, { focused: true })
}

let opening: Promise<void> = Promise.resolve()

/**
 * Show the chat in its browser tab, reusing the one that is open. Calls run in
 * order, so a double click cannot open two.
 */
export const openChatTab = (sessionId?: string | null): Promise<void> => {
  const next = opening.then(() => showChatTab(sessionId))
  opening = next.catch(() => undefined)
  return next
}

/** Bring this chat tab forward, for text sent to it from another page. */
export const focusOwnTab = async (): Promise<void> => {
  const tab = await browser.tabs.getCurrent()
  if (tab?.id === undefined) return
  await browser.tabs.update(tab.id, { active: true })
  if (tab.windowId !== undefined)
    await browser.windows.update(tab.windowId, { focused: true })
}

const UNKNOWN_WINDOW = -1

type SidePanelContexts = {
  getContexts?: (filter: {
    contextTypes: string[]
  }) => Promise<{ windowId?: number }[]>
}

/**
 * Whether a side panel or Firefox sidebar is showing, in one window or in any.
 * Chrome does not always say which window a panel is in (it reports -1); such a
 * panel counts for every window.
 */
export const isSidePanelOpen = async (windowId?: number): Promise<boolean> => {
  try {
    const { getContexts } = browser.runtime as unknown as SidePanelContexts
    if (getContexts) {
      const contexts = await getContexts({ contextTypes: ["SIDE_PANEL"] })
      return contexts.some(
        (context) =>
          windowId === undefined ||
          context.windowId === windowId ||
          context.windowId === UNKNOWN_WINDOW
      )
    }
    return (
      (browser.extension?.getViews?.({
        type: "sidebar",
        ...(windowId === undefined ? {} : { windowId })
      } as never).length ?? 0) > 0
    )
  } catch {
    return false
  }
}

/**
 * Whether the user can see a chat now, in a side panel or in a tab they are on.
 * A minimized window shows neither, though its panel and tab stay open.
 */
export const isChatInView = async (): Promise<boolean> => {
  const windows = await browser.windows.getAll()
  const shown = windows.flatMap(({ id, state }) =>
    id === undefined || state === "minimized" ? [] : [id]
  )
  const panels = await Promise.all(shown.map((id) => isSidePanelOpen(id)))
  if (panels.includes(true)) return true
  const tabs = await browser.tabs.query({ active: true })
  return tabs.some(
    (tab) =>
      tab.windowId !== undefined &&
      shown.includes(tab.windowId) &&
      isChatTabUrl(tabUrl(tab))
  )
}

/** Long enough for an open side panel to have taken the text. */
const SIDE_PANEL_WAIT_MS = 700

/** More for one that opened with the same click and is still loading. */
const SIDE_PANEL_LOAD_MS = 2300

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Text sent from a page, or a question from the address bar, belongs to one
 * chat. The side panel takes it at once and clears it from storage; a chat tab
 * waits and takes only what is left. That also covers browsers that accept the
 * request to open a panel and then show nothing, and a panel in another window,
 * which leaves the text alone.
 */
export const takesHandoff = async (
  isWaiting: () => Promise<boolean>
): Promise<boolean> => {
  if (!isChatTab()) return true
  await wait(SIDE_PANEL_WAIT_MS)
  if ((await isWaiting()) && (await isSidePanelOpen()))
    await wait(SIDE_PANEL_LOAD_MS)
  return isWaiting()
}
