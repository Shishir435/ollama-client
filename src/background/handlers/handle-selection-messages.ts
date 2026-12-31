import type { Runtime } from "webextension-polyfill"
import { worksOnSelection } from "@/application/selection-actions/saved-prompts"
import { selectionActionsEnabledForUrl } from "@/application/selection-actions/site-policy"
import { openChatSurface } from "@/background/lib/open-chat-surface"
import { safeSendResponse } from "@/background/lib/runtime-delivery"
import { postSelectionToSidePanels } from "@/background/lib/selection-bridge"
import { stageSelectionContext } from "@/background/lib/selection-context-handoff"
import { isExcludedUrl } from "@/contents/url-filter"
import { browser } from "@/lib/browser-api"
import { STORAGE_KEYS } from "@/lib/constants"
import {
  findMatchingSiteOverride,
  extractDomain
} from "@/lib/content-extractor"
import { getErrorMessage } from "@/lib/error-utils"
import { logger } from "@/lib/logger"
import { getActivePerSiteProfile } from "@/lib/per-site-profiles"
import { setPlasmoStoredValue } from "@/lib/plasmo-global-storage"
import { addSession, deleteSessionRow } from "@/lib/repositories/chat-history"
import { listPromptTexts } from "@/lib/repositories/selection-prompts"
import { CONTENT_SETTINGS } from "@/lib/storage/content-settings"
import { readSetting, writeSetting } from "@/lib/storage/setting-access"
import {
  isSelectionOverlayLoadRequest,
  SELECTION_ACTIONS_OFF_STATUS,
  SELECTION_OVERLAY_REQUEST_ID_GLOBAL,
  type SelectionOverlayLoadResult
} from "@/protocol/content-messages"
import {
  SelectionChatRequestSchema,
  type SelectionChatHandoff
} from "@/protocol/selection-handoff"
import type { ChromeMessage, SendResponseFunction } from "@/types"

const SELECTION_OVERLAY_FILE = "content-scripts/selection-overlay.js"

const setSelectionOverlayRequestId = (key: string, requestId: string) => {
  Reflect.set(globalThis, key, requestId)
}

class SelectionActionsDisabledError extends Error {
  constructor() {
    super("Selection actions are turned off")
  }
}

export const handleLoadSelectionOverlay = (
  payload: unknown,
  sender: Runtime.MessageSender,
  sendResponse: SendResponseFunction
): true => {
  if (!isSelectionOverlayLoadRequest(payload)) {
    safeSendResponse(sendResponse, {
      success: false,
      error: {
        status: 400,
        message: "Invalid selection overlay request"
      }
    })
    return true
  }

  const tabId = sender.tab?.id
  if (typeof tabId !== "number") {
    safeSendResponse(sendResponse, {
      success: false,
      error: {
        status: 400,
        message: "Selection overlay requires a source tab"
      }
    })
    return true
  }

  const frameId = sender.frameId
  const target = {
    tabId,
    ...(typeof frameId === "number" ? { frameIds: [frameId] } : {})
  }
  /*
   * The page-side script asks on every selection, and the overlay it would
   * inject is 743 KB with its own listeners and heap in every tab. The setting
   * has to be read here, where the cost is still avoidable.
   */
  const pageUrl = sender.url ?? sender.tab?.url ?? payload.document.url
  readSetting(CONTENT_SETTINGS.CONTENT_EXTRACTION_CONFIG)
    .then(async (config) => {
      if (config?.selectionActionsEnabled === false)
        throw new SelectionActionsDisabledError()
      /*
       * The excluded-site list and a per-site "off" apply here as well as to
       * page reading: a site the user keeps out of the extension must not get
       * a toolbar that reads the selection on it.
       */
      if (pageUrl) {
        if (config && !selectionActionsEnabledForUrl(config, pageUrl))
          throw new SelectionActionsDisabledError()
        if (await isExcludedUrl(pageUrl))
          throw new SelectionActionsDisabledError()
      }
      return browser.scripting.executeScript({
        target,
        func: setSelectionOverlayRequestId,
        args: [SELECTION_OVERLAY_REQUEST_ID_GLOBAL, payload.requestId]
      })
    })
    .then(() =>
      browser.scripting.executeScript({
        target,
        files: [SELECTION_OVERLAY_FILE]
      })
    )
    .then(() => {
      const senderWithDocument = sender as Runtime.MessageSender & {
        documentId?: string
      }
      const result: SelectionOverlayLoadResult = {
        requestId: payload.requestId,
        tabId,
        frameId: sender.frameId ?? 0,
        ...(senderWithDocument.documentId
          ? { documentId: senderWithDocument.documentId }
          : {})
      }
      safeSendResponse(sendResponse, { success: true, data: result })
    })
    .catch((error: unknown) => {
      logger.debug("Could not inject selection overlay", "SelectionOverlay", {
        error
      })
      safeSendResponse(sendResponse, {
        success: false,
        error: {
          status:
            error instanceof SelectionActionsDisabledError
              ? SELECTION_ACTIONS_OFF_STATUS
              : 0,
          message: error instanceof Error ? error.message : String(error)
        }
      })
    })

  return true
}

/** Names of the saved prompts that take selected text, for the toolbar's menu. */
export const handleListSelectionPrompts = (
  sendResponse: SendResponseFunction
): true => {
  listPromptTexts()
    .then((templates) =>
      safeSendResponse(sendResponse, {
        success: true,
        data: {
          prompts: templates
            .filter(worksOnSelection)
            .map(({ id, title }) => ({ id, title }))
        }
      })
    )
    .catch((error: unknown) => {
      logger.warn("Could not list saved prompts", "SelectionOverlay", {
        error: getErrorMessage(error)
      })
      safeSendResponse(sendResponse, {
        success: false,
        error: { status: 0, message: "Could not list saved prompts" }
      })
    })
  return true
}

export type SelectionActionsOffScope = "site" | "everywhere"

const isOffScope = (value: unknown): value is SelectionActionsOffScope =>
  value === "site" || value === "everywhere"

/**
 * Turn selection actions off from the toolbar. "everywhere" flips the same
 * switch Settings shows. "site" writes the sender's own host into the per-site
 * overrides Settings already lists; the host comes from the sender, never from
 * the message, so a page cannot switch off a site it is not on. An existing
 * override that already matches the page is copied into the new host entry so
 * its extraction tuning (YouTube's scroll settings) is not lost to the match.
 */
export const handleSetSelectionActionsOff = (
  payload: unknown,
  sender: Runtime.MessageSender,
  sendResponse: SendResponseFunction
): true => {
  const scope = (payload as { scope?: unknown } | null)?.scope
  const url = sender.url ?? sender.tab?.url
  const host = url ? extractDomain(url) : ""
  if (!isOffScope(scope) || (scope === "site" && !host)) {
    safeSendResponse(sendResponse, {
      success: false,
      error: { status: 400, message: "Invalid selection actions request" }
    })
    return true
  }

  const save = async () => {
    const config = await readSetting(CONTENT_SETTINGS.CONTENT_EXTRACTION_CONFIG)
    if (scope === "everywhere") {
      await writeSetting(CONTENT_SETTINGS.CONTENT_EXTRACTION_CONFIG, {
        ...config,
        selectionActionsEnabled: false
      })
      return
    }
    const existing = url
      ? findMatchingSiteOverride(url, config.siteOverrides)
      : null
    await writeSetting(CONTENT_SETTINGS.CONTENT_EXTRACTION_CONFIG, {
      ...config,
      siteOverrides: {
        ...config.siteOverrides,
        [host]: { ...existing, selectionActionsEnabled: false }
      }
    })
  }

  save()
    .then(() => safeSendResponse(sendResponse, { success: true }))
    .catch((error: unknown) => {
      logger.warn("Could not turn off selection actions", "SelectionOverlay", {
        error: getErrorMessage(error)
      })
      safeSendResponse(sendResponse, {
        success: false,
        error: { status: 0, message: getErrorMessage(error) }
      })
    })
  return true
}

/** Stage a selection during the opening gesture, rolling back an unpublished new chat on failure. */
export const handleSelectionMessage = (
  message: ChromeMessage,
  tab:
    | { windowId?: number; id?: number; title?: string; url?: string }
    | undefined,
  sendResponse: SendResponseFunction,
  frameUrl?: string
): true => {
  if (message.fromBackground) {
    safeSendResponse(sendResponse, { success: true })
    return true
  }

  const parsed = SelectionChatRequestSchema.safeParse(message.payload)

  if (!parsed.success) {
    safeSendResponse(sendResponse, {
      success: false,
      error: {
        status: 400,
        message: "Selection text is required"
      }
    })
    return true
  }

  const request = parsed.data
  const checkSite = async () => {
    for (const url of new Set([tab?.url, frameUrl]))
      if (url && (await getActivePerSiteProfile(url))?.localOnly)
        throw new Error("This site is set to local only.")
  }

  /**
   * Added as context to the chat that is already open: no session is created,
   * so there is nothing to roll back, and the panel decides what to do with it.
   */
  if (typeof request !== "string" && request.destination === "context") {
    openChatSurface(tab)
    checkSite()
      .then(() => stageSelectionContext(request.text, tab))
      .then((handoff) => {
        safeSendResponse(sendResponse, { success: true })
        postSelectionToSidePanels(handoff)
      })
      .catch((error) => {
        safeSendResponse(sendResponse, {
          success: false,
          error: { status: 0, message: getErrorMessage(error) }
        })
      })
    return true
  }

  /** A pending handoff must never point at a session that failed to persist. */
  const stageSelection = async (): Promise<SelectionChatHandoff> => {
    await checkSite()
    const handoff: SelectionChatHandoff =
      typeof request === "string"
        ? request
        : {
            text: request.text,
            sessionId: crypto.randomUUID(),
            ...(typeof tab?.windowId === "number" && { windowId: tab.windowId })
          }
    if (typeof handoff !== "string") {
      const now = Date.now()
      await addSession({
        id: handoff.sessionId,
        title: "New Chat",
        createdAt: now,
        updatedAt: now,
        messages: []
      })
    }
    try {
      await setPlasmoStoredValue(
        STORAGE_KEYS.BROWSER.PENDING_SELECTION_TEXT,
        handoff
      )
    } catch (error) {
      if (typeof handoff !== "string") {
        await deleteSessionRow(handoff.sessionId).catch(
          (cleanupError: unknown) => {
            logger.warn(
              "Could not remove unstaged selection chat",
              "SelectionHandoff",
              { error: getErrorMessage(cleanupError) }
            )
          }
        )
      }
      throw error
    }
    return handoff
  }

  openChatSurface(tab)

  stageSelection()
    .then((selectionText) => {
      safeSendResponse(sendResponse, { success: true })
      postSelectionToSidePanels(selectionText)
    })
    .catch((error) => {
      safeSendResponse(sendResponse, {
        success: false,
        error: {
          status: 0,
          message: getErrorMessage(error)
        }
      })
    })

  return true
}
