import { webSearchHttpError } from "../failure"
import { WebSearchError } from "../types"

const ENTITY_TEXT = new Map([
  ["amp", "&"],
  ["apos", "'"],
  ["quot", '"'],
  ["lt", "<"],
  ["gt", ">"],
  ["nbsp", " "],
  ["ensp", " "],
  ["emsp", " "],
  ["ndash", "–"],
  ["mdash", "—"],
  ["hellip", "…"],
  ["lsquo", "‘"],
  ["rsquo", "’"],
  ["ldquo", "“"],
  ["rdquo", "”"],
  ["middot", "·"]
])

const decodeHtmlEntities = (value: string): string =>
  value.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (encoded, name: string) => {
    if (!name.startsWith("#")) {
      return ENTITY_TEXT.get(name.toLowerCase()) ?? encoded
    }
    const hex = name[1]?.toLowerCase() === "x"
    const point = Number.parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10)
    return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : "�"
  })

/** Strip markup first so encoded tags stay literal text. */
export const stripHtml = (value: unknown): string => {
  if (typeof value !== "string") return ""
  return decodeHtmlEntities(value.replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim()
}

/** Match attributes as name/value pairs so quoted contents cannot masquerade as names. */
export const readHtmlAttribute = (attributes: string, name: string): string => {
  const pairs = /([^\s=/"'<>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g
  for (const [, key, doubleQuoted, singleQuoted, bare] of attributes.matchAll(
    pairs
  )) {
    if (key.toLowerCase() === name) {
      return decodeHtmlEntities(doubleQuoted ?? singleQuoted ?? bare ?? "")
    }
  }
  return ""
}

const attributesPattern = String.raw`((?:[^<>"']|"[^"]*"|'[^']*')*)`

/** Read flat elements such as links and headings from search result markup. */
export function* htmlElements(html: string, tag: "a" | "h2" | "p") {
  const pattern = new RegExp(
    `<${tag}\\b${attributesPattern}>((?:(?!<${tag}\\b)[\\s\\S])*?)</${tag}\\s*>`,
    "gi"
  )
  for (const [, attributes, content] of html.matchAll(pattern)) {
    yield { attributes, content }
  }
}

/** Split on result starts so a broken result cannot swallow the following entry. */
export function* htmlListResultBlocks(html: string, className: string) {
  const pattern = new RegExp(`<li\\b${attributesPattern}>`, "gi")
  let start: number | undefined
  for (const match of html.matchAll(pattern)) {
    const classes = readHtmlAttribute(match[1], "class").split(/\s+/)
    if (!classes.includes(className)) continue
    if (start !== undefined) yield html.slice(start, match.index)
    start = match.index + match[0].length
  }
  if (start !== undefined) yield html.slice(start)
}

/** Match whole challenge titles so a search for "captcha" still works. */
const BLOCKED_TITLE =
  /<title\b[^>]*>\s*(?:captcha|access denied|request blocked|security check(?: - substation)?|verify (?:that )?you are human|验证码|访问过于频繁)\s*<\/title\s*>/i
const BLOCKED_HTML =
  /<(?:form\b[^>]*(?:id|action)=["'][^"']*(?:captcha|antispider|challenge)[^"']*["']|script\b[^>]*id=["']anubis_challenge["']|(?:div|iframe)\b[^>]*id=["'](?:b_captcha|b_copilotCaptcha|challenge-form)["'])/i

export const readSearchHtml = async (
  response: Response,
  provider: string,
  blockedUrl?: RegExp
): Promise<string> => {
  const isHtml = response.headers.get("Content-Type")?.includes("text/html")
  if (!response.ok && !isHtml) {
    throw webSearchHttpError(provider, response.status)
  }
  const html = await response.text()
  if (
    blockedUrl?.test(response.url) ||
    BLOCKED_TITLE.test(html) ||
    BLOCKED_HTML.test(html)
  ) {
    throw new WebSearchError(
      `${provider} refused automated searches. Choose another search provider.`,
      "settings.web_search.failures.blocked"
    )
  }
  if (!response.ok) throw webSearchHttpError(provider, response.status)
  return html.replace(
    /<!--[^]*?-->|<(script|style)\b[^>]*>[^]*?<\/\1\s*>/gi,
    ""
  )
}
