/**
 * Splits what a page shows into passages that remember their text
 * nodes, so a match can be painted without searching for its words again.
 */

/** A stretch of a passage. `node` is empty where a cell or line break was. */
interface Piece {
  node?: Text
  /** Where the piece starts in its text node, and in the passage's raw text. */
  offset: number
  at: number
  length: number
}

export interface Passage {
  /** Words as laid out in the page's source, used to find positions. */
  raw: string
  pieces: Piece[]
  text: string
  /** The heading it stands under, which the passage itself may start with. */
  heading: string
  /** Menus, footers and footnotes: found by their words, not worth embedding. */
  minor: boolean
}

const SKIPPED = new Set([
  "SCRIPT",
  "STYLE",
  "NOSCRIPT",
  "TEMPLATE",
  "SVG",
  "MATH",
  "IFRAME",
  "OBJECT",
  "CANVAS",
  "VIDEO",
  "AUDIO",
  "SELECT",
  "TEXTAREA",
  "INPUT",
  /** This extension's own selection toolbar. */
  "PROVIDER-SELECTION-ACTIONS"
])
/** Wikipedia's "edit" link beside every heading. */
const NOISE = ".mw-editsection"
const MINOR =
  "nav,footer,[role=navigation],[role=contentinfo],[role=menu],[role=doc-endnotes],[role=doc-bibliography],ol.references"
const SMALL_WEIGHT = 200
/** Below the model's 254-token window, about 4 Latin letters to a token. */
const MAX_WEIGHT = 700

const tidy = (text: string) => text.replace(/\s+/g, " ").trim()

/** Length in Latin letters: other scripts take more tokens for each character. */
const weigh = (text: string) =>
  text.length +
  (text.match(/[\u0370-\u2fff]/g)?.length ?? 0) +
  3 * (text.match(/[\u3000-\u9fff\uac00-\ud7af]/g)?.length ?? 0)

type Shadowed = Element & { openOrClosedShadowRoot?: ShadowRoot | null }

const shadowOf = (element: Element): ShadowRoot | null => {
  if (element.shadowRoot) return element.shadowRoot
  if (!element.localName.includes("-") && element.localName !== "div")
    return null
  const dom = globalThis.chrome?.dom
  return (
    dom?.openOrClosedShadowRoot?.(element as HTMLElement) ??
    (element as Shadowed).openOrClosedShadowRoot ??
    null
  )
}

class Collector {
  readonly passages: Passage[] = []
  readonly shadowRoots: ShadowRoot[] = []
  private raw = ""
  private pieces: Piece[] = []
  private heading = ""
  private group:
    | { raw: string; pieces: Piece[]; minor: boolean; parent?: Node | null }
    | undefined
  private groupIsHeading = false

  text(node: Text) {
    this.pieces.push({
      node,
      offset: 0,
      at: this.raw.length,
      length: node.data.length
    })
    this.raw += node.data
  }

  gap(text: string) {
    if (this.raw) {
      this.pieces.push({ offset: 0, at: this.raw.length, length: text.length })
      this.raw += text
    }
  }

  /** Ends the current block of text. Short neighbours share one passage. */
  endBlock(minor: boolean, parent?: Node | null, isHeading = false) {
    const { raw, pieces } = this
    this.raw = ""
    this.pieces = []
    if (!/[\p{L}\p{N}]/u.test(raw)) return
    if (isHeading) {
      this.endGroup()
      this.heading = tidy(raw)
      this.group = { raw, pieces, minor, parent }
      this.groupIsHeading = true
      return
    }
    const group = this.group
    const size = weigh(tidy(raw))
    const joins =
      group &&
      group.minor === minor &&
      (this.groupIsHeading ||
        (group.parent === parent &&
          weigh(tidy(group.raw)) + size <= SMALL_WEIGHT * 1.5))
    if (group && joins) {
      const at = group.raw.length + 1
      group.raw += `\n${raw}`
      for (const piece of pieces)
        group.pieces.push({ ...piece, at: piece.at + at })
      group.parent = parent
      this.groupIsHeading = false
    } else {
      this.endGroup()
      this.group = { raw, pieces, minor, parent }
    }
    if (size > SMALL_WEIGHT) this.endGroup()
  }

  endGroup() {
    const { group } = this
    this.group = undefined
    this.groupIsHeading = false
    if (!group) return
    for (const [start, end] of split(group.raw)) {
      const raw = group.raw.slice(start, end)
      const text = tidy(raw)
      if (!text) continue
      this.passages.push({
        raw,
        text,
        minor: group.minor,
        heading: this.heading,
        pieces: group.pieces.flatMap((piece) => {
          const from = Math.max(piece.at, start)
          const to = Math.min(piece.at + piece.length, end)
          return from < to
            ? [
                {
                  node: piece.node,
                  offset: piece.offset + from - piece.at,
                  at: from - start,
                  length: to - from
                }
              ]
            : []
        })
      })
    }
  }
}

const sentences = (raw: string): number[] => {
  if (typeof Intl.Segmenter === "function")
    return Array.from(
      new Intl.Segmenter(undefined, { granularity: "sentence" }).segment(raw),
      (part) => part.index
    )
  return [0, ...Array.from(raw.matchAll(/[.!?。！？]\s+|\n/g), endOf)]
}
const endOf = (match: RegExpMatchArray) => (match.index ?? 0) + match[0].length

/** Cuts long text between sentences, and one endless sentence at a space. */
const split = (raw: string): Array<[number, number]> => {
  if (weigh(tidy(raw)) <= MAX_WEIGHT) return [[0, raw.length]]
  const cuts: Array<[number, number]> = []
  let start = 0
  let end = 0
  for (const next of [...sentences(raw).slice(1), raw.length]) {
    if (end > start && weigh(tidy(raw.slice(start, next))) > MAX_WEIGHT) {
      cuts.push([start, end])
      start = end
    }
    while (weigh(tidy(raw.slice(start, next))) > MAX_WEIGHT * 1.5) {
      const space = raw.lastIndexOf(" ", start + MAX_WEIGHT / 2)
      const cut = space > start ? space + 1 : start + MAX_WEIGHT / 2
      cuts.push([start, cut])
      start = cut
    }
    end = next
  }
  if (start < raw.length) cuts.push([start, raw.length])
  return cuts
}

interface Place {
  shown: boolean
  minor: boolean
  /** Inside a table row, so blocks stay on the row's line. */
  row: boolean
}

const isHidden = (element: Element, style: CSSStyleDeclaration): boolean =>
  style.display === "none" ||
  style.opacity === "0" ||
  style.contentVisibility === "hidden" ||
  /** Text kept for screen readers only: one clipped pixel. */
  (style.position === "absolute" &&
    style.overflow === "hidden" &&
    (element as HTMLElement).offsetWidth <= 1)

const walk = (node: Node, out: Collector, place: Place) => {
  if (node.nodeType === Node.TEXT_NODE) {
    if (place.shown && (node as Text).data) out.text(node as Text)
    return
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return
  const element = node as Element
  const name = element.nodeName.toUpperCase()
  if (SKIPPED.has(name) || element.matches(NOISE)) return
  if (name === "BR") return out.gap("\n")
  const style = getComputedStyle(element)
  if (isHidden(element, style)) return
  const inner: Place = {
    shown: !/^(hidden|collapse)$/.test(style.visibility),
    minor: place.minor || element.matches(MINOR),
    row:
      place.row ||
      (style.display === "table-row" && !element.querySelector("table"))
  }
  const isHeading = /^H[1-6]$/.test(name)
  /** Some sites, Wikipedia among them, draw headings inline. */
  const isBlock =
    isHeading || !/^(inline|contents|ruby|none)/.test(style.display)
  if (isBlock && !place.row) out.endBlock(place.minor, element.parentNode)
  else if (isBlock) out.gap(style.display === "table-cell" ? " | " : "\n")
  const closedDetails =
    name === "DETAILS" && !(element as HTMLDetailsElement).open
  const root = shadowOf(element)
  if (root) out.shadowRoots.push(root)
  const children =
    root?.childNodes ??
    (name === "SLOT" && (element as HTMLSlotElement).assignedNodes().length
      ? (element as HTMLSlotElement).assignedNodes()
      : element.childNodes)
  for (const child of Array.from(children))
    if (!closedDetails || child.nodeName === "SUMMARY") walk(child, out, inner)
  if (isBlock && !place.row)
    out.endBlock(inner.minor, element.parentNode, isHeading)
}

/** The shadow roots are for watching: changes inside them stay inside. */
export const collectPassages = (
  body: Element
): { passages: Passage[]; shadowRoots: ShadowRoot[] } => {
  const out = new Collector()
  walk(body, out, { shown: true, minor: false, row: false })
  out.endBlock(false)
  out.endGroup()
  return out
}

/**
 * Positions are made only when painting. Thousands of live ranges would slow
 * every change the page makes. Text that has since changed gives nothing.
 */
export const passageRange = (
  passage: Passage,
  from = 0,
  to = passage.raw.length
): Range | undefined => {
  const inside = passage.pieces.filter(
    (piece) => piece.node && piece.at < to && piece.at + piece.length > from
  )
  const first = inside[0]
  const last = inside.at(-1)
  if (!first?.node?.isConnected || !last?.node?.isConnected) return
  const start = first.offset + Math.max(0, from - first.at)
  const end = last.offset + Math.min(last.length, to - last.at)
  if (end > last.node.data.length || start > first.node.data.length) return
  const range = document.createRange()
  range.setStart(first.node, start)
  range.setEnd(last.node, end)
  return range
}

/** One range for each run of text, so blank space between blocks stays clean. */
export const passageRanges = (passage: Passage): Range[] => {
  const lead = passage.raw.length - passage.raw.trimStart().length
  const tail = passage.raw.trimEnd().length
  return passage.pieces.flatMap((piece) => {
    if (
      !piece.node?.data.slice(piece.offset, piece.offset + piece.length).trim()
    )
      return []
    const range = passageRange(
      passage,
      Math.max(lead, piece.at),
      Math.min(tail, piece.at + piece.length)
    )
    return range ? [range] : []
  })
}
