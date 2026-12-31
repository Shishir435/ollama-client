import { PageLinks } from "@/contents/page-links"
import { structuredText } from "@/contents/structured-text"
import { isTrustedPersistenceSender } from "@/lib/persistence/host-authorization"
import { isPublicSite } from "./public-address"
import {
  RESULT_PAGE_REQUEST,
  RESULT_PAGE_TIMEOUT_MS,
  type ResultPageResponse
} from "./result-page-protocol"

/** Far more than an article needs; the rest of a huge page is left unread. */
const MAX_PAGE_BYTES = 3_000_000
const MAX_PAGE_CHARS = 200_000

/** What stands around the text of a page, or is not text. */
const AROUND = [
  "script,style,noscript,template,svg,iframe,button,select",
  "nav,footer,aside,dialog,[hidden],[aria-hidden=true]",
  "[role=navigation],[role=contentinfo],[role=banner],[role=dialog]",
  /** Lists of works cited repeat the words of a question and answer nothing. */
  "[role=doc-endnotes],[role=doc-bibliography],.references,.reflist,.navbox,sup.reference"
].join(",")

const readUpTo = async (response: Response): Promise<Uint8Array> => {
  const reader = response.body?.getReader()
  if (!reader) return new Uint8Array(await response.arrayBuffer())
  const chunks: Uint8Array[] = []
  let total = 0
  while (total < MAX_PAGE_BYTES) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
    total += value.byteLength
  }
  void reader.cancel().catch(() => undefined)
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

const CHARSET = /charset=["']?([\w-]+)/i

const decode = (bytes: Uint8Array, contentType: string): string => {
  const declared =
    CHARSET.exec(contentType)?.[1] ??
    CHARSET.exec(new TextDecoder("latin1").decode(bytes.subarray(0, 2048)))?.[1]
  try {
    return new TextDecoder(declared ?? "utf-8").decode(bytes)
  } catch {
    return new TextDecoder().decode(bytes)
  }
}

/** The words of a page as it was sent, without what stands around them. */
export const resultPageText = (html: string, address: string): string => {
  const page = new DOMParser().parseFromString(html, "text/html")
  const base = page.createElement("base")
  base.href = address
  page.head.prepend(base)
  for (const element of page.querySelectorAll(AROUND)) element.remove()
  return structuredText(page.body, new PageLinks(page)).slice(0, MAX_PAGE_CHARS)
}

/**
 * Fetches a search result as a stranger would: no cookies and no word of where
 * the request comes from. Only public sites are asked.
 *
 * A redirect is not followed: it is only known once the other address has been
 * asked, and that could be a device on the local network or a site the user
 * keeps out. The search summary is used then.
 */
export const fetchResultPage = async (
  url: string
): Promise<ResultPageResponse> => {
  if (!isPublicSite(url)) return { ok: false, error: "not a public site" }
  const response = await fetch(url, {
    credentials: "omit",
    referrerPolicy: "no-referrer",
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(RESULT_PAGE_TIMEOUT_MS)
  })
  const type = response.headers.get("content-type") ?? ""
  if (
    !response.ok ||
    !/\b(?:text\/html|application\/xhtml\+xml)\b/i.test(type)
  ) {
    void response.body?.cancel().catch(() => undefined)
    return { ok: false, error: `HTTP ${response.status} ${type}`.trim() }
  }
  const html = decode(await readUpTo(response), type)
  return { ok: true, text: resultPageText(html, url) }
}

let registered = false

export const registerResultPageHost = (): void => {
  if (registered) return
  registered = true
  const extensionUrlPrefix = chrome.runtime.getURL("")
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    const request = message as { type?: string; url?: unknown } | undefined
    if (
      request?.type !== RESULT_PAGE_REQUEST ||
      typeof request.url !== "string" ||
      !isTrustedPersistenceSender(sender, chrome.runtime.id, extensionUrlPrefix)
    )
      return false
    void fetchResultPage(request.url)
      .catch((error): ResultPageResponse => ({
        ok: false,
        error: String(error)
      }))
      .then(sendResponse)
    return true
  })
}
