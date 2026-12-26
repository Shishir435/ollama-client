import { webAddress } from "@/lib/link-addresses"

/**
 * Elements the page has not rendered: a closed `<dialog>` and anything under
 * `hidden`, `until-found` included — the browser removes the attribute when
 * it reveals the section, so while it is present the text is not on screen.
 */
export const UNRENDERED_SELECTOR = "dialog:not([open]), [hidden]"

/** Which links get their address written after their words. */
export type LinkMode = "shortened" | "all"

/**
 * Words that are themselves an address, cut short or not: "example.com/a…". A
 * name with a dot in it is not enough, or every "README.md" in a file list
 * would bring its address along.
 */
const ADDRESS_WORDS =
  /^(?:https?:\/\/\S+|(?:[\p{L}\p{N}-]+\.)+\p{L}[\p{L}\p{N}-]*(?::\d+)?(?:\/\S*|…|\.\.\.))$/iu

const hasShownBox = (element: Element): boolean =>
  !element.closest(UNRENDERED_SELECTOR) &&
  (element.checkVisibility?.({
    visibilityProperty: true,
    checkVisibilityCSS: true
  }) ??
    true)

/**
 * Whether text directly inside an element is on screen. An element with
 * `display: contents` has no box of its own, so the nearest one around it that
 * has a box answers for it.
 */
export const showsText = (element: Element): boolean => {
  const { display, visibility } = getComputedStyle(element)
  if (display !== "contents") return hasShownBox(element)
  if (visibility === "hidden" || visibility === "collapse") return false
  if (element.closest(UNRENDERED_SELECTOR)) return false
  return !element.parentElement || showsText(element.parentElement)
}

const tidy = (text: string): string => text.replace(/\s+/g, " ").trim()

const wordsOf = (element: Element): string => tidy(element.textContent ?? "")

/** An element's words on the live page, without those of hidden parts. */
const shownWordsOf = (element: Element): string => {
  const texts = element.ownerDocument.createTreeWalker(
    element,
    NodeFilter.SHOW_TEXT
  )
  let words = ""
  while (texts.nextNode()) {
    const { data, parentElement } = texts.currentNode as Text
    if (data.trim() && !(parentElement && showsText(parentElement))) continue
    words += data
  }
  return tidy(words)
}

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

  /**
   * Links the text leaves out: menus, side columns, and links on pictures.
   * They are read off the live page, whose styles say which are on screen.
   */
  missingFrom(text: string, root: ParentNode = this.doc): string {
    const lines = new Set<string>()
    for (const link of root.querySelectorAll("a[href]")) {
      const shownWords = shownWordsOf(link)
      const parts = [link, ...link.querySelectorAll("*")].filter(hasShownBox)
      /** Nothing of it is on screen, as in a closed menu. */
      if (!shownWords && parts.length === 0) continue
      const addresses = this.addressesOf(link).filter(
        (address) => !text.includes(`<${address}>`)
      )
      const words =
        shownWords ||
        link.getAttribute("aria-label")?.trim() ||
        parts
          .find((part) => part.matches("img[alt]"))
          ?.getAttribute("alt")
          ?.trim() ||
        "(no text)"
      if (
        addresses.every((address) => comparable(address) === comparable(words))
      ) {
        if (addresses.length > 0 && !text.includes(words))
          lines.add(`- ${words}`)
        continue
      }
      lines.add(
        `- ${words}${addresses.map((address) => ` <${address}>`).join("")}`
      )
    }
    return lines.size > 0
      ? `Other links on this page:\n${[...lines].join("\n")}`
      : ""
  }
}
