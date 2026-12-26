import { stripLinkAddresses } from "@/lib/link-addresses"
import {
  isHidden,
  isInvisible,
  shadowOf,
  shownChildren
} from "@/lib/shown-elements"
import { textWeight } from "@/lib/text-utils"
import { UNRENDERED_SELECTOR } from "./page-links"

/** What stands around a page rather than on it. */
const AROUND =
  "nav,footer,dialog,[role=navigation],[role=contentinfo],[role=dialog],[role=alertdialog],[role=menu]"
/** Not text, or this extension's own selection toolbar. */
const SKIPPED =
  "script,style,noscript,template,svg,iframe,object,canvas,video,audio,select,textarea,provider-selection-actions"

/**
 * Text that fades in when it is scrolled to already has its place on the page.
 * A closed menu or tooltip floats above it.
 */
const isUnopened = (style: CSSStyleDeclaration): boolean =>
  style.opacity === "0" && /^(absolute|fixed)$/.test(style.position)

const copyInto = (
  target: Node,
  nodes: Node[],
  shown: boolean,
  inert: Document
): void => {
  for (const node of nodes) {
    if (node.nodeType === Node.TEXT_NODE) {
      if (shown) target.appendChild(inert.importNode(node, false))
      continue
    }
    if (node.nodeType !== Node.ELEMENT_NODE) continue
    const element = node as Element
    if (element.matches(`${SKIPPED},${AROUND},${UNRENDERED_SELECTOR}`)) continue
    const style = getComputedStyle(element)
    if (isUnopened(style) || isHidden(element, style)) continue
    const copy = inert.importNode(element, false)
    copyInto(
      copy,
      shownChildren(element, shadowOf(element)),
      !isInvisible(style),
      inert
    )
    target.appendChild(copy)
  }
}

/**
 * A copy of what the page shows, without its menus, footer and dialogs. It is
 * made in a document that runs nothing, so copying a custom element or a
 * picture neither calls the page's code nor loads anything. Folded answers in
 * `<details>` stay in: the article readers keep them too, and a whole page
 * should not hold less than its main text.
 */
export const shownCopy = (doc: Document): HTMLElement => {
  const inert = document.implementation.createHTMLDocument("")
  if (doc.body) copyInto(inert.body, [...doc.body.childNodes], true, inert)
  return inert.body
}

const RUN_WORDS = 3

/** Words, with each sign of a script that puts no spaces between them. */
const wordsIn = (text: string): string[] =>
  stripLinkAddresses(text)
    .toLowerCase()
    .match(
      /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]|[\p{L}\p{N}]+/gu
    ) ?? []

const runsIn = (words: string[]): string[] =>
  words
    .slice(0, Math.max(1, words.length - RUN_WORDS + 1))
    .map((_, start) => words.slice(start, start + RUN_WORDS).join(" "))

/**
 * How much of `shown` is in `text`, from 0 to 1. Runs of words are compared,
 * since single words turn up anywhere.
 */
export const shareOf = (shown: string, text: string): number => {
  const words = wordsIn(shown)
  if (words.length === 0) return 1
  const kept = new Set(runsIn(wordsIn(text)))
  const runs = runsIn(words)
  return runs.filter((run) => kept.has(run)).length / runs.length
}

/** A line this heavy is a paragraph, not a headline, a price or a menu entry. */
const PARAGRAPH_WEIGHT = 150
const MIN_ARTICLE_PROSE = 0.5

/**
 * Whether the text is the article a page is about. What surrounds one is other
 * stories, so a small share of the page is right there and a loss elsewhere.
 * The page's own word is not enough: news sites call their front page an
 * article, and forums call a thread one.
 */
export const isArticle = (doc: Document, text: string): boolean => {
  const declared = doc.querySelector(
    'meta[property="og:type"][content^="article" i],meta[property="article:published_time"]'
  )
  if (!declared || doc.location?.pathname === "/") return false
  const weights = text.split("\n").map((line) => textWeight(line.trim()))
  const sum = (values: number[]) => values.reduce((a, b) => a + b, 0)
  return (
    sum(weights.filter((weight) => weight >= PARAGRAPH_WEIGHT)) >=
    MIN_ARTICLE_PROSE * sum(weights)
  )
}
