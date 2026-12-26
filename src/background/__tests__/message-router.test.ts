import { beforeEach, describe, expect, it, vi } from "vitest"
import type { Runtime } from "webextension-polyfill"
import {
  handleLoadSelectionOverlay,
  handleSetSelectionActionsOff
} from "@/background/handlers/handle-selection-messages"
import { browser } from "@/lib/browser-api"
import {
  CONTENT_MESSAGE_PROTOCOL_VERSION,
  SELECTION_OVERLAY_REQUEST_ID_GLOBAL,
  type SelectionOverlayLoadRequest
} from "@/protocol/content-messages"
import type { SendResponseFunction } from "@/types/messaging"

const settings = vi.hoisted(() => ({
  read: vi.fn(async (): Promise<Record<string, unknown>> => ({
    selectionActionsEnabled: true,
    siteOverrides: {}
  })),
  write: vi.fn(async () => undefined),
  excluded: vi.fn(async () => false)
}))
vi.mock("@/lib/storage/setting-access", () => ({
  readSetting: settings.read,
  writeSetting: settings.write
}))
vi.mock("@/contents/url-filter", () => ({
  isExcludedUrl: settings.excluded
}))

describe("handleLoadSelectionOverlay", () => {
  const executeScript = vi.fn()
  const request: SelectionOverlayLoadRequest = {
    version: CONTENT_MESSAGE_PROTOCOL_VERSION,
    requestId: "request-1",
    document: {
      url: "https://example.com/frame",
      isTopFrame: false
    }
  }

  beforeEach(() => {
    vi.resetAllMocks()
    ;(
      browser as unknown as {
        scripting: { executeScript: typeof executeScript }
      }
    ).scripting = { executeScript }
  })

  it("reports success after injecting into the source frame", async () => {
    executeScript.mockResolvedValue([])
    const sendResponse = vi.fn<SendResponseFunction>()

    expect(
      handleLoadSelectionOverlay(
        request,
        {
          tab: { id: 17 },
          frameId: 4,
          documentId: "document-1"
        } as unknown as Runtime.MessageSender,
        sendResponse
      )
    ).toBe(true)

    await vi.waitFor(() => {
      expect(sendResponse).toHaveBeenCalledWith({
        success: true,
        data: {
          requestId: "request-1",
          tabId: 17,
          frameId: 4,
          documentId: "document-1"
        }
      })
    })
    expect(executeScript).toHaveBeenNthCalledWith(1, {
      target: { tabId: 17, frameIds: [4] },
      func: expect.any(Function),
      args: [SELECTION_OVERLAY_REQUEST_ID_GLOBAL, "request-1"]
    })
    expect(executeScript).toHaveBeenNthCalledWith(2, {
      target: { tabId: 17, frameIds: [4] },
      files: ["content-scripts/selection-overlay.js"]
    })
  })

  it("injects nothing while selection actions are turned off", async () => {
    settings.read.mockResolvedValueOnce({ selectionActionsEnabled: false })
    const sendResponse = vi.fn<SendResponseFunction>()

    handleLoadSelectionOverlay(
      request,
      { tab: { id: 17 }, frameId: 4 } as unknown as Runtime.MessageSender,
      sendResponse
    )

    await vi.waitFor(() => {
      expect(sendResponse).toHaveBeenCalledWith({
        success: false,
        error: { status: 403, message: "Selection actions are turned off" }
      })
    })
    expect(executeScript).not.toHaveBeenCalled()
  })

  it.each([
    ["an excluded site", { excluded: true, config: {} }],
    [
      "a site turned off in its override",
      {
        excluded: false,
        config: {
          siteOverrides: { "example.com": { selectionActionsEnabled: false } }
        }
      }
    ]
  ])("injects nothing on %s", async (_name, { excluded, config }) => {
    settings.excluded.mockResolvedValueOnce(excluded)
    settings.read.mockResolvedValueOnce({
      selectionActionsEnabled: true,
      siteOverrides: {},
      ...config
    })
    const sendResponse = vi.fn<SendResponseFunction>()

    handleLoadSelectionOverlay(
      request,
      {
        tab: { id: 17 },
        frameId: 4,
        url: "https://example.com/frame"
      } as unknown as Runtime.MessageSender,
      sendResponse
    )

    await vi.waitFor(() => {
      expect(sendResponse).toHaveBeenCalledWith({
        success: false,
        error: { status: 403, message: "Selection actions are turned off" }
      })
    })
    expect(executeScript).not.toHaveBeenCalled()
  })

  it("reports injection failures so the sentinel can retry", async () => {
    executeScript.mockRejectedValue(new Error("Frame navigated"))
    const sendResponse = vi.fn<SendResponseFunction>()

    handleLoadSelectionOverlay(
      request,
      { tab: { id: 17 }, frameId: 4 } as unknown as Runtime.MessageSender,
      sendResponse
    )

    await vi.waitFor(() => {
      expect(sendResponse).toHaveBeenCalledWith({
        success: false,
        error: { status: 0, message: "Frame navigated" }
      })
    })
  })

  it("rejects requests without a source tab", () => {
    const sendResponse = vi.fn<SendResponseFunction>()

    expect(
      handleLoadSelectionOverlay(
        request,
        {} as Runtime.MessageSender,
        sendResponse
      )
    ).toBe(true)
    expect(sendResponse).toHaveBeenCalledWith({
      success: false,
      error: {
        status: 400,
        message: "Selection overlay requires a source tab"
      }
    })
    expect(executeScript).not.toHaveBeenCalled()
  })

  it("rejects unversioned requests", () => {
    const sendResponse = vi.fn<SendResponseFunction>()

    expect(
      handleLoadSelectionOverlay(
        { requestId: "request-1" },
        { tab: { id: 17 } } as Runtime.MessageSender,
        sendResponse
      )
    ).toBe(true)
    expect(sendResponse).toHaveBeenCalledWith({
      success: false,
      error: {
        status: 400,
        message: "Invalid selection overlay request"
      }
    })
    expect(executeScript).not.toHaveBeenCalled()
  })
})

describe("handleSetSelectionActionsOff", () => {
  const sender = {
    tab: { id: 1 },
    url: "https://www.example.com/a?x=1"
  } as unknown as Runtime.MessageSender

  const run = async (payload: unknown, from = sender) => {
    const sendResponse = vi.fn<SendResponseFunction>()
    handleSetSelectionActionsOff(payload, from, sendResponse)
    await vi.waitFor(() => expect(sendResponse).toHaveBeenCalled())
    return sendResponse.mock.calls[0][0]
  }

  beforeEach(() => {
    settings.write.mockClear()
    settings.read.mockResolvedValue({
      selectionActionsEnabled: true,
      siteOverrides: { "keep.test": { scrollDepth: 0.5 } }
    })
  })

  it("writes the sender's host into the site overrides", async () => {
    expect(await run({ scope: "site" })).toEqual({ success: true })
    expect(settings.write).toHaveBeenCalledWith(expect.anything(), {
      selectionActionsEnabled: true,
      siteOverrides: {
        "keep.test": { scrollDepth: 0.5 },
        "example.com": { selectionActionsEnabled: false }
      }
    })
  })

  it("flips the global switch for everywhere", async () => {
    await run({ scope: "everywhere" })
    expect(settings.write).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ selectionActionsEnabled: false })
    )
  })

  it("refuses an unknown scope or a sender without a site", async () => {
    expect(await run({ scope: "other" })).toMatchObject({ success: false })
    expect(
      await run({ scope: "site" }, {} as Runtime.MessageSender)
    ).toMatchObject({ success: false })
    expect(settings.write).not.toHaveBeenCalled()
  })
})
