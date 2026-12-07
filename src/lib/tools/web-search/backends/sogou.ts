import { htmlElements, readHtmlAttribute } from "./html"
import { defineHtmlSearch } from "./html-search"
import { parseSearchUrl } from "./shared"

const ORIGIN = "https://m.sogou.com"
const ENDPOINT = `${ORIGIN}/web/searchList.jsp`

function* parseLinks(html: string) {
  for (const { attributes, content } of htmlElements(html, "a")) {
    const href = readHtmlAttribute(attributes, "href")
    if (!href) continue
    const link = parseSearchUrl(href, ENDPOINT)
    if (link?.origin !== ORIGIN) continue
    const target = link.searchParams.get("url")
    if (!target) continue
    yield { target, content, role: link.searchParams.get("linkid") }
  }
}

export const sogouBackend = defineHtmlSearch({
  id: "sogou",
  name: "Sogou",
  baseUrl: ENDPOINT,
  queryParam: "keyword",
  blockedUrl: /sogou\.com\/(?:antispider|captcha)/i,
  *parse(html) {
    const titles = new Map<string, string>()
    const snippets = new Map<string, string>()
    for (const { target, content, role } of parseLinks(html)) {
      if (role === "title" && !titles.has(target)) titles.set(target, content)
      if (
        (role === "content" || role === "abstract") &&
        !snippets.has(target)
      ) {
        snippets.set(target, content)
      }
    }
    for (const [url, title] of titles)
      yield { url, title, snippet: snippets.get(url) }
  }
})
