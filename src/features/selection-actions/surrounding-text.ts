import { RICH_EDITOR_SELECTOR } from "./dom"

/** A longer selection says enough about itself. */
const MAX_SELECTION_CHARS = 300
const MAX_SIDE_CHARS = 500
/** With less than this around it, a word is on its own in a cell or a title. */
const ENOUGH_CHARS = 80
const MAX_STEPS_OUT = 3

const BLOCK =
  "p,li,td,th,dd,dt,blockquote,pre,h1,h2,h3,h4,h5,h6,figcaption,caption,div,section,article"
const UNREAD = "script,style,noscript,template"
/** Includes the editors whose text cannot be replaced from here. */
const DRAFT = `textarea,[contenteditable]:not([contenteditable="false"]),[role="textbox"],${RICH_EDITOR_SELECTOR}`

/** What someone is writing is sent only as far as they selected it. */
const isDraft = (node: Node): boolean => {
  const element =
    node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement
  return (
    Boolean(element?.closest(DRAFT)) ||
    (element as HTMLElement | null)?.isContentEditable === true
  )
}

const isShown = (node: Text): boolean => {
  const element = node.parentElement
  if (!element || element.closest(UNREAD) || isDraft(node)) return false
  return element.checkVisibility?.() ?? true
}

const blockOf = (node: Node): Element | null =>
  node.parentElement?.closest(BLOCK) ?? null

/** Text beside one end of the selection, nearest first, up to the limit. */
const collect = (
  root: Element,
  edge: Node,
  offset: number,
  backwards: boolean
): string => {
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let text = ""
  let block =
    edge.nodeType === Node.ELEMENT_NODE
      ? (edge as Element).closest(BLOCK)
      : blockOf(edge)
  if (edge.nodeType === Node.TEXT_NODE) {
    const { data } = edge as Text
    text = backwards ? data.slice(0, offset) : data.slice(offset)
    walker.currentNode = edge
  } else {
    /** Between two children, or past the last one: then start at its end. */
    const next = edge.childNodes[offset]
    let at: Node = next ?? edge
    if (!next) while (at.lastChild) at = at.lastChild
    walker.currentNode = at
    /** The walk leaves out the node it starts on, which may be outside. */
    if (
      at.nodeType === Node.TEXT_NODE &&
      backwards === !next &&
      isShown(at as Text)
    )
      text = (at as Text).data
  }
  while (text.length < MAX_SIDE_CHARS) {
    const node = backwards ? walker.previousNode() : walker.nextNode()
    if (!node) break
    if (!isShown(node as Text)) continue
    const nextBlock = blockOf(node)
    const gap = nextBlock === block ? "" : "\n"
    block = nextBlock
    const { data } = node as Text
    text = backwards ? data + gap + text : text + gap + data
  }
  if (text.length <= MAX_SIDE_CHARS) return text
  /** Cut between words. */
  return backwards
    ? text.slice(-MAX_SIDE_CHARS).replace(/^\S*\s/, "")
    : text.slice(0, MAX_SIDE_CHARS).replace(/\s\S*$/, "")
}

const squeeze = (text: string) =>
  text
    .replace(/[^\S\n]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim()

/**
 * The paragraph a short selection stands in, or what is around it when that
 * paragraph is little more than the selection. A word alone gets its
 * dictionary meaning, not the one it has on the page.
 */
export const surroundingTextOf = (
  range: Range,
  selected: string
): string | undefined => {
  if (selected.length > MAX_SELECTION_CHARS) return undefined
  if (isDraft(range.startContainer) || isDraft(range.endContainer))
    return undefined
  const ancestor = range.commonAncestorContainer
  const element =
    ancestor.nodeType === Node.ELEMENT_NODE
      ? (ancestor as Element)
      : ancestor.parentElement
  let root = element?.closest(BLOCK) ?? element
  let around = ""
  for (let step = 0; root && step <= MAX_STEPS_OUT; step += 1) {
    const before = collect(root, range.startContainer, range.startOffset, true)
    const after = collect(root, range.endContainer, range.endOffset, false)
    around = squeeze(`${before}${range.toString()}${after}`)
    if (around.length - selected.length >= ENOUGH_CHARS) break
    root = root.parentElement
  }
  return around.length > selected.length ? around : undefined
}
