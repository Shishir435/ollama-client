import { browser } from "@/lib/browser-api"
import { stripDataUrlPrefix } from "@/lib/image-utils"
import { normalizeGrantOrigin } from "@/lib/tools/approval/approval-policy"
import type {
  ToolContext,
  ToolDefinition,
  ToolResult,
  ToolResultImage
} from "../types"
import {
  accessDeniedMessage,
  classifyTabAccess,
  queryActiveTab
} from "./tab-utils"

/**
 * `capture_screenshot` (0.11.17) — let a vision-capable model look at the user's
 * visible tab when the user asks about its contents.
 *
 * Runs in the background service worker. `tabs.captureVisibleTab` returns a data
 * URL, which we split into the raw base64 the provider message shape wants. Only
 * offered to vision models — the definition's `requires: ["vision"]` makes
 * `resolveModelTools` drop it for text-only models.
 *
 * Privacy: honors the same exclude-list / restricted-scheme rules as the other
 * tab tools via `classifyTabAccess`, so a screenshot can't bypass a site the
 * user excluded from content extraction.
 */

/** Keep the lossless PNG at or under this size; re-capture as JPEG above it so a
 * HiDPI/4K frame stays reasonable. Mirrors the manual-capture heuristic. */
const PNG_KEEP_BYTES = 1_500_000
const SCREENSHOT_JPEG_QUALITY = 80

const base64Length = (dataUrl: string): number =>
  stripDataUrlPrefix(dataUrl).length

const captureVisibleTabImage = async (
  windowId: number
): Promise<ToolResultImage> => {
  const pngUrl = await browser.tabs.captureVisibleTab(windowId, {
    format: "png"
  })
  if (!pngUrl) throw new Error("capture returned no data")

  // base64 is ~4/3 of byte size; compare on the decoded byte estimate.
  if ((base64Length(pngUrl) * 3) / 4 <= PNG_KEEP_BYTES) {
    return { base64: stripDataUrlPrefix(pngUrl), mimeType: "image/png" }
  }

  const jpegUrl = await browser.tabs.captureVisibleTab(windowId, {
    format: "jpeg",
    quality: SCREENSHOT_JPEG_QUALITY
  })
  if (!jpegUrl) throw new Error("capture returned no data")
  return { base64: stripDataUrlPrefix(jpegUrl), mimeType: "image/jpeg" }
}

/**
 * The tab on screen in the window the chat was asked from. The focused window
 * can be another one by the time the model asks for a picture. The approval and
 * the capture both resolve their target here, so they name the same site.
 */
const visibleTab = async ({ browserTabId }: ToolContext) => {
  const asked =
    browserTabId === undefined
      ? undefined
      : await browser.tabs.get(browserTabId).catch(() => undefined)
  if (asked?.windowId === undefined) return queryActiveTab()
  const [shown] = await browser.tabs.query({
    active: true,
    windowId: asked.windowId
  })
  return shown ?? queryActiveTab()
}

export const captureScreenshotDefinition: ToolDefinition = {
  name: "capture_screenshot",
  description:
    "Look at a screenshot of the browser tab on screen. Use when the user asks for one, asks what is on screen or about something visual (a chart, image, diagram, layout), or when the page's text is not enough to answer.",
  displayNameKey: "chat.reasoning.trace.capture_screenshot",
  category: "browser",
  iconKey: "camera",
  risk: "medium",
  repeatable: true,
  resultProvenance: "web-untrusted",
  cacheable: false,
  requires: ["tabs", "vision"],
  runtime: { parallelizable: false, timeoutMs: 15_000 },
  parameters: {
    type: "object",
    properties: {}
  },
  // A screenshot approval binds to the site actually on screen: the origin
  // comes from the resolved active tab, never from anything the model wrote.
  // "Allow for this chat" on github.com therefore doesn't cover a later
  // capture on mail.example.com — the user is re-asked there.
  grantScopeResolver: async (_args, ctx) => {
    const tab = await visibleTab(ctx)
    return normalizeGrantOrigin(tab?.url)
  }
}

export const runCaptureScreenshot = async (
  _args: Record<string, unknown>,
  ctx: ToolContext
): Promise<ToolResult> => {
  if (typeof browser.tabs?.captureVisibleTab !== "function") {
    return {
      content: "Screenshot capture is not supported in this browser.",
      isError: true
    }
  }

  try {
    const tab = await visibleTab(ctx)

    if (!tab?.id || tab.windowId === undefined) {
      return {
        content: "No active tab is available to capture.",
        isError: true
      }
    }

    // The approval named a specific origin, resolved before the prompt. The
    // user can switch tabs while the prompt is open (or between a standing
    // grant's check and now), so re-verify the ACTUAL target: capturing a
    // different site under an approval that displayed another one would make
    // the prompt a lie.
    if (ctx.approvedOrigin) {
      const currentOrigin = normalizeGrantOrigin(tab.url)
      if (currentOrigin !== ctx.approvedOrigin) {
        return {
          content: `The active tab changed after the approval was given (approved ${ctx.approvedOrigin}, now ${currentOrigin ?? "an unsupported page"}). Nothing was captured — ask again to capture the current tab.`,
          isError: true
        }
      }
    }

    const access = await classifyTabAccess(tab.url)
    if (access !== "ok") {
      return {
        content: accessDeniedMessage(access, "the active tab"),
        isError: true
      }
    }

    const image = await captureVisibleTabImage(tab.windowId)
    const title = tab.title || "the active tab"
    return {
      content: `Captured a screenshot of "${title}". The image is attached for you to analyze.`,
      images: [image],
      sources: [{ title, url: tab.url }]
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return {
      content: `Could not capture a screenshot (${message}). Browsers block capture on browser internal pages and extension stores.`,
      isError: true
    }
  }
}
