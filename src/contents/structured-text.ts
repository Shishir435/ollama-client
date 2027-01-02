import type { PageLinks } from "./page-links"

/** Elements whose text is not shown on the page. */
const SKIPPED = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "SVG"])
/** Elements set apart by a blank line, which is where long text is split. */
const PARAGRAPHS = new Set([
  "P",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "UL",
  "OL",
  "DL",
  "TABLE",
  "PRE",
  "BLOCKQUOTE",
  "FIGURE",
  "SECTION",
  "ARTICLE",
  "DETAILS",
  "HR"
])
/** Elements that start on a new line. */
const LINES = new Set([
  "DIV",
  "LI",
  "DT",
  "DD",
  "TR",
  "CAPTION",
  "FIGCAPTION",
  "SUMMARY",
  "HEADER",
  "FOOTER",
  "MAIN",
  "NAV",
  "ASIDE",
  "FORM",
  "FIELDSET",
  "ADDRESS",
  "OPTION"
])

const LIST_INDENT = "  "

/**
 * Keeps the text in pieces. Looking at the end of one growing string made the
 * browser copy all of it for each word, which froze long pages for seconds.
 */
class TextWriter {
  /** Never holds an empty piece, so the last one tells how the text ends. */
  private parts: string[] = []
  private breaks = 0
  /** A bullet or heading mark, held until there is text to put it before. */
  private mark = ""

  separate(lines: 1 | 2) {
    this.breaks = Math.max(this.breaks, lines)
  }

  markNext(mark: string) {
    this.mark = mark
  }

  clearMark() {
    this.mark = ""
  }

  inline(value: string) {
    const words = value.replace(/\s+/g, " ")
    if (!words.trim()) {
      if (words && !this.breaks) this.space()
      return
    }
    if (this.breaks || !this.parts.length) this.write(words.trimStart())
    else this.add(this.endsInSpace() ? words.trimStart() : words)
  }

  verbatim(value: string) {
    this.write(value)
  }

  private endsInSpace() {
    return /\s$/.test(this.parts.at(-1) ?? "")
  }

  private add(value: string) {
    if (value) this.parts.push(value)
  }

  private space() {
    if (this.parts.length && !this.endsInSpace()) this.add(" ")
  }

  private trimEnd() {
    while (this.parts.length) {
      const last = this.parts.pop()?.trimEnd()
      if (!last) continue
      this.parts.push(last)
      return
    }
  }

  private write(value: string) {
    this.trimEnd()
    if (this.parts.length) this.add("\n".repeat(this.breaks))
    this.add(this.mark + value)
    this.mark = ""
    this.breaks = 0
  }

  toString() {
    return this.parts.join("").trim()
  }
}

const isElement = (node: Node): node is Element => node.nodeType === 1

const nameOf = (node: Node): string => node.nodeName.toUpperCase()

const listMark = (item: Element, depth: number): string => {
  const list = item.parentElement
  const indent = LIST_INDENT.repeat(Math.max(depth - 1, 0))
  if (list?.nodeName.toUpperCase() !== "OL") return `${indent}- `
  const items = Array.from(list.children).filter(
    (child) => nameOf(child) === "LI"
  )
  const start = Number(list.getAttribute("start") ?? 1) || 1
  return `${indent}${start + items.indexOf(item)}. `
}

/** One line per row, so a value stays beside the name of what it measures. */
const writeRow = (row: Element, writer: TextWriter, links?: PageLinks) => {
  const cells = Array.from(row.children).filter((cell) =>
    ["TD", "TH"].includes(nameOf(cell))
  )
  const values = cells.map((cell) =>
    structuredText(cell, links).replace(/\s+/g, " ").trim()
  )
  if (!values.some(Boolean)) return
  writer.separate(1)
  writer.verbatim(
    values.length > 1 ? `| ${values.join(" | ")} |` : (values[0] ?? "")
  )
  if (
    values.length > 1 &&
    cells.every((cell) => nameOf(cell) === "TH") &&
    !row.previousElementSibling
  ) {
    writer.separate(1)
    writer.verbatim(`|${" --- |".repeat(values.length)}`)
  }
  writer.separate(1)
}

const writeChildren = (
  node: Node,
  writer: TextWriter,
  depth: number,
  links?: PageLinks
) => {
  for (const child of Array.from(node.childNodes))
    write(child, writer, depth, links)
}

const writeCode = (element: Element, writer: TextWriter) => {
  const code = (element.textContent ?? "").replace(/^\n+|\s+$/g, "")
  if (!code) return
  writer.separate(2)
  writer.verbatim(code.includes("\n") ? `\`\`\`\n${code}\n\`\`\`` : code)
  writer.separate(2)
}

const write = (
  node: Node,
  writer: TextWriter,
  depth: number,
  links?: PageLinks
): void => {
  if (node.nodeType === 3) return writer.inline(node.textContent ?? "")
  if (!isElement(node)) return
  const name = nameOf(node)
  if (SKIPPED.has(name)) return
  if (name === "BR") return writer.separate(1)
  if (name === "PRE") return writeCode(node, writer)
  /** A table holding tables lays out the page; its cells are not values. */
  if (name === "TR" && !node.querySelector("table"))
    return writeRow(node, writer, links)

  const gap = PARAGRAPHS.has(name) ? 2 : LINES.has(name) ? 1 : undefined
  const isList = name === "UL" || name === "OL"
  /** A paragraph inside a list item stays on the item's line. */
  const lines = gap && depth > 0 ? 1 : gap
  if (lines) writer.separate(lines)
  if (name === "LI") writer.markNext(listMark(node, depth))
  const heading = /^H([1-6])$/.exec(name)
  if (heading) writer.markNext(`${"#".repeat(Number(heading[1]))} `)
  writeChildren(node, writer, isList ? depth + 1 : depth, links)
  if (name === "A" && links) {
    const addresses = links.after(node)
    if (addresses) writer.inline(addresses)
  }
  if (heading || name === "LI") writer.clearMark()
  if (lines) writer.separate(lines)
}

/**
 * A page's text with its headings, paragraphs, lists and tables kept.
 *
 * `textContent` runs them together: a table's values lose their columns, and
 * long pages lose the headings and paragraphs they are split at for search.
 * With `links`, a link's address follows its words where they do not give it.
 */
export function structuredText(root: Node, links?: PageLinks): string {
  const writer = new TextWriter()
  writeChildren(root, writer, 0, links)
  return writer.toString()
}
