import { browser } from "@/lib/browser-api"
import type { ToolContext, ToolDefinition, ToolResult } from "../types"
import { browserReadResult } from "./browser-read-provenance"
import {
  accessDeniedMessage,
  classifyTabAccess,
  readTabContent
} from "./tab-utils"

/**
 * `current_tab` — read the readable text of the user's *active* tab (including
 * the transcript for YouTube videos). For reading a different open tab, see
 * `read_tab` / `list_tabs`.
 */
export const currentTabDefinition: ToolDefinition = {
  name: "current_tab",
  description:
    "Read the main readable text of the user's currently active browser tab (including the transcript when it is a YouTube video). It returns only what the page shows now, button and link labels included, and it clicks, opens and reveals nothing: a label such as 'Open dialog' is a control on the page, not something that happened. Use when the user refers to 'this page', 'the current tab', or 'this video'. Set force=true when the user asks to refresh, refetch, rescrape, reload, or get the latest tab content.",
  displayNameKey: "chat.reasoning.trace.tab",
  category: "browser",
  iconKey: "panels-top-left",
  risk: "low",
  resultProvenance: "web-untrusted",
  cacheable: true,
  requires: ["tabs"],
  runtime: { parallelizable: false },
  parameters: {
    type: "object",
    properties: {
      force: {
        type: "boolean",
        description:
          "Bypass cached tab content and scrape the active tab again. Use when the user asks to refresh, refetch, rescrape, reload, or get latest content."
      },
      includeLinks: {
        type: "boolean",
        description:
          "Add the full address of every link to the page text. Set it when the user asks for a link, a URL, or where something on the page leads."
      },
      excludeEmbeddedFrames: {
        type: "boolean",
        description:
          "Leave out the text of frames embedded in the page, such as an artifact or a widget; they are listed by origin instead. Set it only when the user asks you not to read, open or use embedded, third-party or external content."
      }
    }
  }
}

/**
 * The tab the side panel showed when the message was sent, when the turn
 * carried one.
 *
 * "Active" was answered from `lastFocusedWindow`, which is whichever window
 * the user touched last: with two windows open, a question typed in one
 * window's panel read the other window's page. The panel's own tab is the
 * one the user means; the window query remains for a turn without it.
 */
const panelTab = async (tabId: number | undefined) => {
  if (tabId === undefined) return undefined
  try {
    return await browser.tabs.get(tabId)
  } catch {
    return undefined
  }
}

export const runCurrentTab = async (
  args: Record<string, unknown>,
  ctx: ToolContext
): Promise<ToolResult> => {
  try {
    // From a background service worker / side panel there is no "current
    // window", so `currentWindow` can come back empty. `lastFocusedWindow`
    // resolves to the user's focused browser window (where the active tab the
    // user is looking at lives); fall back through currentWindow then any
    // active tab.
    const tab =
      (await panelTab(ctx.browserTabId)) ??
      (
        await browser.tabs.query({ active: true, lastFocusedWindow: true })
      )[0] ??
      (await browser.tabs.query({ active: true, currentWindow: true }))[0] ??
      (await browser.tabs.query({ active: true }))[0]
    if (!tab?.id) {
      return { content: "No active tab is available.", isError: true }
    }

    const access = await classifyTabAccess(tab.url)
    if (access !== "ok") {
      return {
        content: accessDeniedMessage(access, "the active tab"),
        isError: true
      }
    }

    const response = await readTabContent(tab.id, {
      force: args.force === true,
      embeddedFrames: args.excludeEmbeddedFrames === true ? "name" : "read",
      allLinks: args.includeLinks === true,
      signal: ctx.signal,
      turn: ctx
    })
    // The content script flags disabled/excluded/parse-failure with
    // success:false and an explanatory `html`; surface it as an error rather
    // than handing the placeholder sentence to the model as page content.
    if (response?.success === false) {
      return {
        content: response.html || "The active tab could not be read.",
        isError: true
      }
    }
    const text = response?.html?.trim()
    if (!text) {
      return {
        content:
          "The active tab returned no readable content. Tab access may be disabled in settings, or this page is excluded."
      }
    }

    const title = response?.title || tab.title || "Untitled"
    return browserReadResult("current_tab", tab.id, text, {
      title,
      url: tab.url
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return {
      content: `Could not read the active tab (${message}). Browsers block extensions on browser internal pages and extension stores.`,
      isError: true
    }
  }
}
