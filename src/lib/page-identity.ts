import type { PageIdentity } from "@ollama-client/contracts/context"
import { savedChatId } from "@/lib/temporary-chat"

/** Tab titles gain unread-count prefixes like "(3) Inbox" while the page stays the same. */
export const stableTitle = (title: string | undefined) =>
  (title ?? "").replace(/^(?:\(\d+\)|\[\d+\]|•)\s*/, "").trim()

/** `#/inbox`, `#!about` and `#tab=2` choose what an app shows; `#pricing` scrolls. */
const SCROLL_POSITION = /^#[\p{L}\p{M}\p{N}_.:%-]*$/u

export const withoutScrollPosition = (address: string): string | undefined => {
  const at = address.indexOf("#")
  if (at < 0) return address
  return SCROLL_POSITION.test(address.slice(at))
    ? address.slice(0, at)
    : undefined
}

const sha256 = async (parts: string[]): Promise<string> =>
  Array.from(
    new Uint8Array(
      await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(JSON.stringify(parts))
      )
    ),
    (byte) => byte.toString(16).padStart(2, "0")
  ).join("")

/**
 * Identify the page a tab shows, for one chat.
 *
 * Without a title only the exact address can match: a plain `#sent` may be a
 * heading or another folder of a mail app, and the title is what tells.
 */
export const identifyPage = async (
  sessionId: string,
  { url, title }: { url: string; title?: string }
): Promise<PageIdentity> => {
  const base = withoutScrollPosition(url)
  const name = stableTitle(title)
  const chat = savedChatId(sessionId)
  return {
    address: await sha256([chat, url]),
    ...(base !== undefined && name
      ? { view: await sha256([chat, base, name]) }
      : {})
  }
}

/** The same address, or the same titled page scrolled to another heading. */
export const isSamePage = (a: PageIdentity, b: PageIdentity): boolean =>
  a.address === b.address || (a.view !== undefined && a.view === b.view)
