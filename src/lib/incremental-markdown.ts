import type MarkdownIt from "markdown-it"

/**
 * Blocks at the end of a growing message that later text can still change.
 *
 * One is not enough: a definition list takes in the paragraph before a `: `
 * line, and joins the list before that. So the last three stay open.
 */
const OPEN_BLOCKS = 3

/** Tags with no end, so nothing after them is inside them. A checkbox is one. */
const VOID_TAG = /^<(?:br|img|input|wbr)\b/i

type Tokens = ReturnType<MarkdownIt["parse"]>

/**
 * Whether one block can change how another is drawn. Footnotes and link
 * references resolve across the whole message, and an HTML tag left open in
 * one block applies to the ones after it.
 */
const reachesAcrossBlocks = (
  tokens: Tokens,
  env: { footnotes?: unknown; references?: unknown }
): boolean =>
  Boolean(env.footnotes || env.references) ||
  tokens.some(
    ({ type, children }) =>
      type === "html_block" ||
      children?.some(
        (child) => child.type === "html_inline" && !VOID_TAG.test(child.content)
      )
  )

const lineOffset = (text: string, line: number): number => {
  let offset = 0
  for (let index = 0; index < line; index += 1)
    offset = text.indexOf("\n", offset) + 1
  return offset
}

/**
 * Renders a message that is still being written without parsing the finished
 * part again.
 *
 * `render` returns the message as HTML pieces that join to exactly what one
 * full render gives. Finished pieces keep their place and their text from one
 * call to the next, so whoever draws them can keep what it built.
 */
export const createIncrementalMarkdown = (
  parser: MarkdownIt,
  finish: (html: string) => string
) => {
  let source = ""
  let settled: string[] = []
  let settledEnd = 0
  let whole = false

  const reset = (): void => {
    source = ""
    settled = []
    settledEnd = 0
    whole = false
  }

  const render = (markdown: string): string[] => {
    if (!markdown.startsWith(source)) reset()
    source = markdown
    /** The parser rewrites `\r`, so its line numbers would not match the text. */
    whole ||= markdown.includes("\r")
    if (whole) return [finish(parser.render(markdown))]

    const tail = markdown.slice(settledEnd)
    const env = {}
    const tokens = parser.parse(tail, env)
    if (reachesAcrossBlocks(tokens, env)) {
      whole = true
      return [finish(parser.render(markdown))]
    }

    const html = (from: number, to?: number) =>
      finish(
        parser.renderer.render(tokens.slice(from, to), parser.options, env)
      )
    const starts = tokens.flatMap(({ level, nesting }, index) =>
      level === 0 && nesting >= 0 && tokens[index].map ? [index] : []
    )
    const open = starts.at(-OPEN_BLOCKS) ?? 0
    if (open === 0) return [...settled, html(0)]

    settled = [...settled, html(0, open)]
    settledEnd += lineOffset(tail, tokens[open].map?.[0] ?? 0)
    return [...settled, html(open)]
  }

  return {
    render,
    reset,
    /** Length of what the next call has to parse again. */
    openLength: (): number => source.length - (whole ? 0 : settledEnd)
  }
}
