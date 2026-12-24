import { webAddress } from "@/lib/link-addresses"

/** Which links get their address written after their words. */
export type LinkMode = "shortened" | "all"

/**
 * Words that are themselves an address, cut short or not: "example.com/a…". A
 * name with a dot in it is not enough, or every "README.md" in a file list
 * would bring its address along.
 */
const ADDRESS_WORDS =
  /^(?:https?:\/\/\S+|(?:[\p{L}\p{N}-]+\.)+\p{L}[\p{L}\p{N}-]*(?::\d+)?(?:\/\S*|…|\.\.\.))$/iu

const wordsOf = (element: Element): string =>
  (element.textContent ?? "").replace(/\s+/g, " ").trim()

const comparable = (address: string): string =>
  address
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/\/$/, "")

/**
 * Addresses a link carries beside its `href`. Sites that shorten links often
 * keep the full one in `title` or a `data-` attribute. `ping` only reports the
 * click.
 */
const otherAddresses = (link: Element, href: string): string[] => {
  const found = new Set<string>()
  for (const { name, value } of Array.from(link.attributes)) {
    if (name === "href" || name === "ping") continue
    if (!/^\s*https?:\/\//i.test(value)) continue
    const address = webAddress(value)
    if (address && address !== href) found.add(address)
  }
  return [...found]
}

/**
 * The addresses behind a page's links. They are collected from the live page,
 * because the article extractors keep `href` and drop most other attributes.
 */
export class PageLinks {
  private readonly page: string
  private readonly others = new Map<string, string[]>()

  constructor(
    private readonly doc: Document,
    readonly mode: LinkMode = "shortened"
  ) {
    this.page = doc.baseURI
    for (const link of doc.querySelectorAll("a[href]")) {
      const href = this.hrefOf(link)
      if (!href) continue
      const others = otherAddresses(link, href)
      if (others.length > 0)
        this.others.set(href, [
          ...new Set([...(this.others.get(href) ?? []), ...others])
        ])
    }
  }

  private hrefOf(link: Element): string | undefined {
    const value = link.getAttribute("href")
    /** A jump within the page leads nowhere the reader is not already. */
    if (!value || value.trim().startsWith("#")) return undefined
    return webAddress(value, this.page)
  }

  private addressesOf(link: Element): string[] {
    const href = this.hrefOf(link)
    return href ? [...(this.others.get(href) ?? []), href] : []
  }

  /** What to write after a link's words, or nothing when they already say it. */
  after(link: Element): string {
    const words = wordsOf(link)
    if (!words) return ""
    if (this.mode === "shortened" && !ADDRESS_WORDS.test(words)) return ""
    return this.addressesOf(link)
      .filter((address) => comparable(address) !== comparable(words))
      .map((address) => ` <${address}>`)
      .join("")
  }

  /** Links the text leaves out: menus, side columns, and links on pictures. */
  missingFrom(text: string, rendered: ParentNode = this.doc): string {
    const lines = new Set<string>()
    for (const link of rendered.querySelectorAll("a[href]")) {
      const addresses = this.addressesOf(link).filter(
        (address) => !text.includes(`<${address}>`)
      )
      const words =
        wordsOf(link) ||
        link.getAttribute("aria-label")?.trim() ||
        link.querySelector("img[alt]")?.getAttribute("alt")?.trim() ||
        "(no text)"
      if (
        addresses.every((address) => comparable(address) === comparable(words))
      )
        continue
      lines.add(
        `- ${words}${addresses.map((address) => ` <${address}>`).join("")}`
      )
    }
    return lines.size > 0
      ? `Other links on this page:\n${[...lines].join("\n")}`
      : ""
  }
}
