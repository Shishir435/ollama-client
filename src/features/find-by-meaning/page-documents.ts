import { isVideoPage } from "@/contents/page-platforms"
import { seekInTab } from "@/features/chat/lib/seek-video"
import { browser } from "@/lib/browser-api"
import { readPdfTab } from "@/lib/pdf-tab/pdf-tab-client"
import type { TabReadIssue } from "@/lib/tab-read-issue"
import { requestPageContentWithRecovery } from "@/lib/tools/internal/tab-utils"
import {
  joinCaptions,
  parseCaptionLine
} from "@/lib/transcripts/caption-blocks"
import type { PagePassage } from "./page-script"
import { splitText } from "./passages"

/** Where in a document a passage is, when the page cannot be painted. */
export type PassagePlace = { page: number } | { seconds: number }

export type PdfCut = { page: number; pages: number }

export type DocumentPassage = PagePassage & { place: PassagePlace }

const toPassages = (
  parts: Array<{ text: string; place: PassagePlace }>
): DocumentPassage[] =>
  parts
    .flatMap(({ text, place }) =>
      splitText(text).map((passage) => ({ text: passage, place }))
    )
    .map((part, id) => ({ ...part, id, heading: "", minor: false, away: id }))

/** A PDF shown by the browser's viewer, which no script can reach into. */
export const readPdfPassages = async (tab: {
  url: string
  title?: string
  incognito?: boolean
}): Promise<{ passages: DocumentPassage[]; cutAt?: PdfCut } | TabReadIssue> => {
  const read = await readPdfTab(tab)
  if (!read.ok) return read.issue
  return {
    passages: toPassages(
      read.pages.map(({ pageNumber, text }) => ({
        text,
        place: { page: pageNumber }
      }))
    ),
    cutAt: read.cutAt
  }
}

/** What is said in the video on the page; nothing when it has no captions. */
export const readVideoPassages = async (
  tabId: number,
  url: string,
  signal: AbortSignal
): Promise<DocumentPassage[]> => {
  if (!isVideoPage(url)) return []
  const { transcript } = await requestPageContentWithRecovery(tabId, "name", {
    transcriptOnly: true,
    expectedUrl: url,
    signal
  })
  const captions = (transcript ?? "")
    .split("\n")
    .flatMap((line) => parseCaptionLine(line) ?? [])
  return toPassages(
    joinCaptions(captions).map(({ seconds, text }) => ({
      text,
      place: { seconds }
    }))
  )
}

/** Runs in the page. Reloading apart from this can come before the address. */
const reloadAt = (address: string): void => {
  location.replace(address)
  location.reload()
}

/**
 * Chrome's viewer reads the page number in the address only while it loads.
 * Firefox's follows it at any time, and lets no script in.
 */
const openPdfPage = async (tabId: number, page: number): Promise<void> => {
  const { url } = await browser.tabs.get(tabId)
  if (!url) return
  const address = `${url.split("#")[0]}#page=${page}`
  try {
    await browser.scripting.executeScript({
      target: { tabId },
      func: reloadAt,
      args: [address]
    })
  } catch {
    await browser.tabs.update(tabId, { url: address })
  }
}

export const goToPlace = (
  tabId: number,
  url: string,
  place: PassagePlace
): Promise<void> =>
  "page" in place
    ? openPdfPage(tabId, place.page)
    : seekInTab(tabId, url, place.seconds)
