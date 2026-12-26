import { defineContentScript } from "wxt/utils/define-content-script"
import { MESSAGE_KEYS, STORAGE_KEYS } from "@/lib/constants/keys"
import {
  CONTENT_MESSAGE_PROTOCOL_VERSION,
  isSelectionOverlayReadyEvent,
  SELECTION_ACTIONS_OFF_STATUS,
  SELECTION_OVERLAY_READY_EVENT,
  type SelectionOverlayLoadResult
} from "@/protocol/content-messages"
import type { ChromeResponse } from "@/types/messaging"

const MIN_SELECTION_CHARS = 3
const OVERLAY_READY_TIMEOUT_MS = 3_000
/** The stored settings that decide whether the toolbar is on for a page. */
const TOOLBAR_SETTING_KEYS = [
  STORAGE_KEYS.BROWSER.CONTENT_EXTRACTION_CONFIG,
  STORAGE_KEYS.BROWSER.EXCLUDE_URL_PATTERNS,
  STORAGE_KEYS.BROWSER.PER_SITE_PROFILES
]
const createRequestId = () =>
  Array.from(crypto.getRandomValues(new Uint32Array(4)), (value) =>
    value.toString(16).padStart(8, "0")
  ).join("")

export default defineContentScript({
  matches: ["<all_urls>"],
  allFrames: true,
  /**
   * `srcdoc`, `about:blank` and `blob:` frames — in-page editors and embedded
   * previews — carry no address of their own to match. The fallback matches them
   * by the origin that created them (Firefox 128+; older versions ignore the
   * key and keep `match_about_blank` for `about:blank` frames).
   */
  matchAboutBlank: true,
  matchOriginAsFallback: { chrome: true, firefox: true },
  main(ctx) {
    let overlayRequested = false
    let cancelPendingReadiness: (() => void) | undefined
    /** The address the toolbar is off for, until a setting changes. */
    let offForUrl: string | undefined

    /** Large settings are kept under a prefixed key, so match the ending. */
    const handleSettingsChanged = (changes: Record<string, unknown>) => {
      if (
        Object.keys(changes).some((changed) =>
          TOOLBAR_SETTING_KEYS.some((key) => changed.endsWith(key))
        )
      )
        forgetOff()
    }
    const forgetOff = () => {
      offForUrl = undefined
      chrome.storage.onChanged.removeListener(handleSettingsChanged)
    }
    const rememberOff = (url: string) => {
      offForUrl = url
      chrome.storage.onChanged.addListener(handleSettingsChanged)
    }

    const requestOverlay = () => {
      if (overlayRequested || offForUrl === window.location.href) return
      const selection = window.getSelection()?.toString().trim()
      if (!selection || selection.length < MIN_SELECTION_CHARS) return

      overlayRequested = true
      const requestId = createRequestId()
      const requestedUrl = window.location.href
      let injectionAccepted = false
      let overlayReady = false
      let settled = false

      const cleanupReadiness = () => {
        document.removeEventListener(
          SELECTION_OVERLAY_READY_EVENT,
          handleOverlayReady
        )
        window.clearTimeout(readinessTimeout)
        cancelPendingReadiness = undefined
      }
      const failRequest = () => {
        if (settled) return
        settled = true
        overlayRequested = false
        cleanupReadiness()
      }
      const acceptWhenReady = () => {
        if (settled || !injectionAccepted || !overlayReady) return
        settled = true
        cleanupReadiness()
      }
      const handleOverlayReady = (event: Event) => {
        if (!isSelectionOverlayReadyEvent(event, requestId)) return
        overlayReady = true
        acceptWhenReady()
      }
      const readinessTimeout = window.setTimeout(
        failRequest,
        OVERLAY_READY_TIMEOUT_MS
      )
      document.addEventListener(
        SELECTION_OVERLAY_READY_EVENT,
        handleOverlayReady
      )
      cancelPendingReadiness = failRequest

      chrome.runtime.sendMessage(
        {
          type: MESSAGE_KEYS.BROWSER.LOAD_SELECTION_OVERLAY,
          payload: {
            version: CONTENT_MESSAGE_PROTOCOL_VERSION,
            requestId,
            document: {
              url: requestedUrl,
              isTopFrame: window.top === window
            }
          }
        },
        (response?: ChromeResponse) => {
          const runtimeError = chrome.runtime.lastError
          const result = response?.data as
            | SelectionOverlayLoadResult
            | undefined
          if (
            runtimeError ||
            response?.success !== true ||
            result?.requestId !== requestId
          ) {
            if (response?.error?.status === SELECTION_ACTIONS_OFF_STATUS)
              rememberOff(requestedUrl)
            failRequest()
            return
          }
          injectionAccepted = true
          acceptWhenReady()
        }
      )
    }

    const queueOverlayRequest = () => window.setTimeout(requestOverlay, 80)

    document.addEventListener("selectionchange", queueOverlayRequest, true)
    document.addEventListener("pointerup", queueOverlayRequest, true)
    document.addEventListener("mouseup", queueOverlayRequest, true)
    document.addEventListener("keyup", queueOverlayRequest, true)

    ctx.onInvalidated(() => {
      cancelPendingReadiness?.()
      document.removeEventListener("selectionchange", queueOverlayRequest, true)
      document.removeEventListener("pointerup", queueOverlayRequest, true)
      document.removeEventListener("mouseup", queueOverlayRequest, true)
      document.removeEventListener("keyup", queueOverlayRequest, true)
      /** Last, because the extension's own APIs can already be gone here. */
      if (offForUrl !== undefined) forgetOff()
    })
  }
})
