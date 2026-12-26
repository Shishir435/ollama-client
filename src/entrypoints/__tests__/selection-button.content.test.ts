import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import selectionButton from "@/entrypoints/selection-button.content"
import {
  SELECTION_OVERLAY_READY_EVENT,
  type SelectionOverlayLoadRequest
} from "@/protocol/content-messages"
import type { ChromeResponse } from "@/types/messaging"

describe("selection button bootstrap", () => {
  let invalidate: (() => void) | undefined
  let reply: ((response?: ChromeResponse) => void) | undefined
  const storageListeners = new Set<(changes: object) => void>()
  const sendMessage = vi.fn(
    (
      _message: unknown,
      callback: (response?: ChromeResponse) => void
    ): void => {
      reply = callback
    }
  )

  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(window, "getSelection").mockReturnValue({
      toString: () => "selected text"
    } as Selection)
    Object.assign(chrome.runtime, { sendMessage })
    vi.stubGlobal("chrome", {
      ...chrome,
      storage: {
        onChanged: {
          addListener: (listener: () => void) => storageListeners.add(listener),
          removeListener: (listener: () => void) =>
            storageListeners.delete(listener)
        }
      }
    })

    const definition = selectionButton as unknown as {
      main: (ctx: { onInvalidated: (callback: () => void) => void }) => void
    }
    definition.main({
      onInvalidated: (callback) => {
        invalidate = callback
      }
    })
  })

  afterEach(() => {
    invalidate?.()
    expect(storageListeners.size).toBe(0)
    Reflect.deleteProperty(chrome.runtime, "lastError")
    window.history.replaceState(null, "", "/")
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  const selectText = () => {
    document.dispatchEvent(new Event("selectionchange"))
    vi.advanceTimersByTime(80)
  }

  const currentRequest = (): SelectionOverlayLoadRequest => {
    const message = sendMessage.mock.calls.at(-1)?.[0] as
      | { payload?: SelectionOverlayLoadRequest }
      | undefined
    if (!message?.payload) throw new Error("Expected overlay request payload")
    return message.payload
  }

  const successfulResponse = (): ChromeResponse => {
    const request = currentRequest()
    return {
      success: true,
      data: {
        requestId: request.requestId,
        tabId: 17,
        frameId: 0,
        documentId: "document-1"
      }
    }
  }

  const dispatchReady = (requestId = currentRequest().requestId) => {
    document.dispatchEvent(
      new CustomEvent(SELECTION_OVERLAY_READY_EVENT, {
        detail: { requestId }
      })
    )
  }

  it("retries after the background reports an injection failure", () => {
    selectText()
    expect(sendMessage).toHaveBeenCalledTimes(1)

    reply?.({
      success: false,
      error: { status: 0, message: "Frame navigated" }
    })
    selectText()

    expect(sendMessage).toHaveBeenCalledTimes(2)
  })

  it("stops asking while the toolbar is turned off for the page", () => {
    const turnedOff = {
      success: false,
      error: { status: 403, message: "Selection actions are turned off" }
    }
    selectText()
    reply?.(turnedOff)
    selectText()
    selectText()
    expect(sendMessage).toHaveBeenCalledTimes(1)

    for (const listener of storageListeners) listener({ theme: {} })
    selectText()
    expect(sendMessage).toHaveBeenCalledTimes(1)

    for (const listener of storageListeners)
      listener({ "content-extraction-config": {} })
    selectText()
    expect(sendMessage).toHaveBeenCalledTimes(2)

    /** A page that changes its address without a load gets a fresh answer. */
    reply?.(turnedOff)
    window.history.replaceState(null, "", "/another-page")
    selectText()
    expect(sendMessage).toHaveBeenCalledTimes(3)
  })

  it("retries after a runtime messaging failure", () => {
    selectText()
    Object.defineProperty(chrome.runtime, "lastError", {
      configurable: true,
      value: { message: "Extension context invalidated" }
    })
    reply?.()
    Reflect.deleteProperty(chrome.runtime, "lastError")
    selectText()

    expect(sendMessage).toHaveBeenCalledTimes(2)
  })

  it("keeps the latch after successful injection", () => {
    selectText()
    reply?.(successfulResponse())
    dispatchReady()
    selectText()

    expect(sendMessage).toHaveBeenCalledTimes(1)
  })

  it("retries when injection succeeds but the overlay never becomes ready", () => {
    selectText()
    reply?.(successfulResponse())
    vi.advanceTimersByTime(3_000)
    selectText()

    expect(sendMessage).toHaveBeenCalledTimes(2)
  })

  it("accepts readiness that arrives before the injection response", () => {
    selectText()
    dispatchReady()
    reply?.(successfulResponse())
    vi.advanceTimersByTime(3_000)
    selectText()

    expect(sendMessage).toHaveBeenCalledTimes(1)
  })

  it("ignores page-spoofed readiness without the request identity", () => {
    selectText()
    document.dispatchEvent(new Event(SELECTION_OVERLAY_READY_EVENT))
    reply?.(successfulResponse())
    vi.advanceTimersByTime(3_000)
    selectText()

    expect(sendMessage).toHaveBeenCalledTimes(2)
  })

  it("ignores readiness for a different injection request", () => {
    selectText()
    dispatchReady("stale-request")
    reply?.(successfulResponse())
    vi.advanceTimersByTime(3_000)
    selectText()

    expect(sendMessage).toHaveBeenCalledTimes(2)
  })

  it("retries when a response does not match its request identity", () => {
    selectText()
    reply?.({
      success: true,
      data: {
        requestId: "stale-request",
        tabId: 17,
        frameId: 0
      }
    })
    selectText()

    expect(sendMessage).toHaveBeenCalledTimes(2)
  })
})
