import { htmlElements, htmlListResultBlocks, readHtmlAttribute } from "./html"
import { defineHtmlSearch } from "./html-search"
import { parseSearchUrl } from "./shared"

const ENDPOINT = "https://www.bing.com/search"

const resultUrl = (href: string): string | undefined => {
  const url = parseSearchUrl(href, ENDPOINT)
  if (!url || !/^https?:\/\/|^\/\//i.test(href)) return
  if (url.hostname !== "www.bing.com" || url.pathname !== "/ck/a") {
    return url.href
  }

  /** Bing wraps target URLs in base64url, preceded by a wire-format marker. */
  const encoded = url.searchParams.get("u")
  if (!encoded?.startsWith("a1")) return
  try {
    const binary = atob(
      encoded.slice(2).replaceAll("-", "+").replaceAll("_", "/")
    )
    return new TextDecoder().decode(
      Uint8Array.from(binary, (byte) => byte.charCodeAt(0))
    )
  } catch {
    return undefined
  }
}

export const bingBackend = defineHtmlSearch({
  id: "bing",
  noteKey: "settings.web_search.bing_note",
  name: "Bing",
  baseUrl: ENDPOINT,
  queryParam: "q",
  languageParam: "setlang",
  blockedUrl: /bing\.com\/(?:turing\/captcha|challenge)/i,
  *parse(html) {
    for (const block of htmlListResultBlocks(html, "b_algo")) {
      const heading = htmlElements(block, "h2").next().value
      const anchor = heading && htmlElements(heading.content, "a").next().value
      if (!anchor) continue
      yield {
        title: anchor.content,
        url: resultUrl(readHtmlAttribute(anchor.attributes, "href")),
        snippet: htmlElements(block, "p").next().value?.content
      }
    }
  }
})
