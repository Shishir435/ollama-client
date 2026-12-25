import { showsText } from "./page-links"

/**
 * Once Defuddle believes it found a publish date or an author, it deletes a
 * short block with a full date in it from the first three after the main
 * heading. That is right for "By Jane Doe, March 24, 2026" and wrong for "The
 * ferry began running on 14 March 1987.", and it has no switch for it. Only
 * blocks its rule can delete are looked at here, so nothing else it left out
 * comes back.
 */
const BLOCKS_AFTER_HEADING = 3
const SHORTER_THAN = 300
const MONTH = "(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*"
const FULL_DATE = new RegExp(
  `\\b(?:${MONTH}\\s+\\d{1,2}[\\s,]+\\d{4}|\\d{1,2}(?:st|nd|rd|th)?\\s+${MONTH}\\s+\\d{4}|\\d{4}[-/]\\d{1,2}[-/]\\d{1,2})\\b`,
  "i"
)

/** A byline is a few words and no full stop. */
const BYLINE_WORDS = 10
const SENTENCE_END = /[.!?。！？]["'”’»)\]]*$/

/** A heading in one of these is not the article's. */
const BESIDE_ARTICLE = "aside, nav, footer"

const tidy = (text: string | null | undefined): string =>
  (text ?? "").replace(/\s+/g, " ").trim()

/** Letters and digits only, since the result is formatted differently. */
const letters = (element: Element): string =>
  (element.textContent ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "")

const readsAsText = (text: string): boolean =>
  text.length < SHORTER_THAN &&
  FULL_DATE.test(text) &&
  (SENTENCE_END.test(text) || text.split(" ").length > BYLINE_WORDS)

/** A copy without the parts the page is not showing. */
const shownCopy = (block: Element): Element => {
  const copy = block.cloneNode(true) as Element
  const live = block.querySelectorAll("*")
  const hidden = [...copy.querySelectorAll("*")].filter(
    (_, index) => !showsText(live[index])
  )
  for (const element of hidden) element.remove()
  return copy
}

const following = (element: Element): Element | null => {
  let from: Element | null = element
  while (from && !from.nextElementSibling) from = from.parentElement
  return from?.nextElementSibling ?? null
}

/** Enough to tell one block from another, whatever was cut from its end. */
const START_LETTERS = 40
const LOOK_AHEAD = 5

/**
 * What followed the block on the page and is still in the result. Without it
 * the heading is not the article's, and the block has no place to go.
 */
const nextKept = (block: Element, kept: Element[]): Element | undefined => {
  let next = following(block)
  for (let i = 0; i < LOOK_AHEAD && next; i++) {
    const start = letters(next).slice(0, START_LETTERS)
    const match = start && kept.find((item) => letters(item).startsWith(start))
    if (match) return match
    next = following(next)
  }
  return undefined
}

/** Puts back the opening sentences Defuddle took for a byline. */
export const restoreDatedOpening = (doc: Document, html: string): string => {
  /** Template contents are inert: parsing cannot load or run anything. */
  const template = doc.createElement("template")
  template.innerHTML = html
  const { content } = template
  let restored = false
  for (const heading of doc.querySelectorAll("h1")) {
    if (heading.closest(BESIDE_ARTICLE)) continue
    let block = heading.nextElementSibling
    for (let i = 0; i < BLOCKS_AFTER_HEADING && block; i++) {
      const current = block
      block = block.nextElementSibling
      if (!readsAsText(tidy(current.textContent)) || !showsText(current))
        continue
      const kept = [...content.querySelectorAll("*")]
      const text = letters(current)
      if (kept.some((item) => letters(item).includes(text))) continue
      const next = nextKept(current, kept)
      if (!next) continue
      next.before(shownCopy(current))
      restored = true
    }
  }
  return restored ? template.innerHTML : html
}
