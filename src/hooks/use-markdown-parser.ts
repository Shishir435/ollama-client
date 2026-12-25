import MarkdownIt, { type PluginWithParams } from "markdown-it"
import container from "markdown-it-container"
import deflist from "markdown-it-deflist"
import { full as emoji } from "markdown-it-emoji"
import footnote from "markdown-it-footnote"
import markdownItMark from "markdown-it-mark"
import sub from "markdown-it-sub"
import sup from "markdown-it-sup"
import taskLists from "markdown-it-task-lists"
import { useEffect, useRef, useState } from "react"
import { sanitizeChatMarkdown } from "@/lib/chat-markdown-sanitizer"
import { createIncrementalMarkdown } from "@/lib/incremental-markdown"

/**
 * highlight.js (core + ~20 languages) is heavy; keep it out of the eager
 * side-panel bundle. Load it on demand the first time a code fence appears,
 * then re-render to colorise. Until then code blocks render escaped + plain.
 */
let hljsModule: typeof import("@/lib/hljs") | null = null
let hljsLoading: Promise<void> | null = null
const ensureHljs = (): Promise<void> => {
  if (hljsModule) return Promise.resolve()
  if (!hljsLoading) {
    hljsLoading = import("@/lib/hljs")
      .then((mod) => {
        hljsModule = mod
      })
      .catch((error) => {
        // Let a later code-fence render retry instead of caching the rejection.
        hljsLoading = null
        throw error
      })
  }
  return hljsLoading
}

const CODE_FENCE = /(^|\n)\s*(```|~~~)/

/**
 * Shortest gap between two parses of the same message while its content is
 * still growing. Batching to this interval keeps the text reading as continuous
 * without a parse, a sanitize and a redraw for every token.
 */
const STREAM_RENDER_INTERVAL_MS = 120
/** The wait never grows past this, so a long reply still reads as live. */
const MAX_STREAM_RENDER_INTERVAL_MS = 600
/** Characters to parse again that add one millisecond to the wait. */
const STREAM_RENDER_GROWTH_CHARS = 200

/**
 * The wait grows with what each parse has to read again: one long code block,
 * or a message whose blocks depend on each other. Parsing a 360 KB reply whole
 * at a fixed interval kept the main thread 62% busy.
 */
const renderIntervalFor = (length: number): number =>
  Math.min(
    MAX_STREAM_RENDER_INTERVAL_MS,
    STREAM_RENDER_INTERVAL_MS + Math.floor(length / STREAM_RENDER_GROWTH_CHARS)
  )

const createMarkdownParser = (): MarkdownIt => {
  const instance: MarkdownIt = new MarkdownIt({
    html: true,
    linkify: true,
    typographer: true,
    highlight(str: string, lang: string): string {
      const safeLang: string = instance.utils.escapeHtml(lang || "")
      const langAttrs: string = safeLang
        ? ` data-code-language="${safeLang}"`
        : ""
      const hljs = hljsModule?.hljs
      if (hljs && lang && hljs.getLanguage(lang)) {
        try {
          return `<pre class="hljs"${langAttrs}><code class="language-${safeLang}">${
            hljs.highlight(str, {
              language: lang,
              ignoreIllegals: true
            }).value
          }</code></pre>`
        } catch {}
      }
      return `<pre class="hljs"${langAttrs}><code>${instance.utils.escapeHtml(str)}</code></pre>`
    }
  })

  instance
    .use(taskLists, { enabled: true })
    .use(footnote)
    // markdown-it-container ships @types/markdown-it v13, whose MarkdownIt type
    // is structurally incompatible with our v14; the plugin is valid at runtime,
    // so cast to the v14 params-plugin shape.
    .use(container as unknown as PluginWithParams, "info")
    .use(container as unknown as PluginWithParams, "warning")
    .use(emoji)
    .use(markdownItMark)
    .use(deflist)
    .use(sub)
    .use(sup)

  return instance
}

/**
 * One configured parser for the whole page.
 *
 * `MarkdownIt#render` carries nothing between calls — every rule works off the
 * per-call token stream and a fresh `env`, so footnote numbering still restarts
 * per message — while the nine plugin registrations and the rule-chain rebuild
 * were being paid once per mounted message bubble.
 *
 * The `highlight` callback reads `hljsModule`, which is module state already,
 * so sharing the instance does not change when highlighting turns on.
 */
const markdownParser = createMarkdownParser()

const renderMarkdown = (markdown: string): string =>
  sanitizeChatMarkdown(markdownParser.render(markdown))

/**
 * The message as sanitized HTML, in pieces to draw in order.
 *
 * While `streaming`, finished blocks are not parsed again. A message that is
 * not streaming is always parsed whole and comes back as one piece.
 */
export const useMarkdownParser = (
  markdown: string,
  streaming = false
): string[] => {
  const [hljsReady, setHljsReady] = useState(() => hljsModule !== null)
  const [incremental] = useState(() =>
    createIncrementalMarkdown(markdownParser, sanitizeChatMarkdown)
  )
  const [blocks, setBlocks] = useState(() =>
    streaming ? incremental.render(markdown) : [renderMarkdown(markdown)]
  )

  /** The inputs the current `blocks` were produced from. */
  const renderedRef = useRef({ markdown, hljsReady, streaming })
  const lastRenderAtRef = useRef(0)

  useEffect(() => {
    lastRenderAtRef.current = Date.now()
  }, [])

  /**
   * Throttle rather than debounce: the first change after an idle gap renders
   * immediately, and anything arriving inside the window is coalesced into one
   * trailing render at the window's end. Because the trailing timer is
   * re-anchored on the last render — never on the last change — a stream that
   * stops mid-window still gets its final content rendered, exactly once.
   */
  useEffect(() => {
    const rendered = renderedRef.current
    if (
      rendered.markdown === markdown &&
      rendered.hljsReady === hljsReady &&
      rendered.streaming === streaming
    ) {
      return
    }

    const render = () => {
      /** Finished code blocks were drawn without colours until now. */
      if (renderedRef.current.hljsReady !== hljsReady) incremental.reset()
      renderedRef.current = { markdown, hljsReady, streaming }
      lastRenderAtRef.current = Date.now()
      setBlocks(
        streaming ? incremental.render(markdown) : [renderMarkdown(markdown)]
      )
    }

    const interval = renderIntervalFor(
      streaming ? incremental.openLength() : markdown.length
    )
    const elapsed = Date.now() - lastRenderAtRef.current
    if (elapsed >= interval) {
      render()
      return
    }

    const timer = setTimeout(render, interval - elapsed)
    return () => clearTimeout(timer)
  }, [markdown, hljsReady, streaming, incremental])

  // Lazy-load highlight.js the first time the content has a code fence.
  useEffect(() => {
    if (hljsReady || !CODE_FENCE.test(markdown)) return
    let cancelled = false
    ensureHljs()
      .then(() => {
        if (!cancelled) setHljsReady(true)
      })
      .catch(() => {
        // Highlighting stays off; a later render can retry.
      })
    return () => {
      cancelled = true
    }
  }, [markdown, hljsReady])

  return blocks
}
