import TurndownService from "turndown"
import { logger } from "@/lib/logger"
import type { DocumentLoader, HtmlLoaderOptions, LoaderDocument } from "./types"

/**
 * Stylesheets, scripts and embedded frames are not readable text. Left in,
 * their contents are chunked, matched and sent to the model as the document.
 */
const NON_TEXT_TAGS: (keyof HTMLElementTagNameMap)[] = [
  "title",
  "style",
  "script",
  "noscript",
  "template",
  "iframe",
  "object",
  "embed"
]

/**
 * HTML Document Loader
 * Converts HTML to Markdown for clean text extraction
 */
export class HtmlLoader implements DocumentLoader {
  private html: string
  private url: string
  private turndownService: TurndownService

  constructor({ html, url }: HtmlLoaderOptions) {
    this.html = html
    this.url = url

    // Initialize Turndown service
    this.turndownService = new TurndownService({
      headingStyle: "atx",
      codeBlockStyle: "fenced",
      emDelimiter: "_"
    })
    this.turndownService.remove(NON_TEXT_TAGS)
  }

  /**
   * A whole document is parsed first so only its body is converted; a string
   * holding <html> and <head> otherwise reaches turndown as one fragment.
   */
  private readableInput(): string | HTMLElement {
    if (typeof DOMParser === "undefined") return this.html
    const doc = new DOMParser().parseFromString(this.html, "text/html")
    for (const node of doc.body.querySelectorAll(NON_TEXT_TAGS.join(",")))
      node.remove()
    return doc.body
  }

  /**
   * Load HTML and convert to markdown document
   */
  async load(): Promise<LoaderDocument[]> {
    try {
      // Convert HTML to Markdown
      const markdown = this.turndownService.turndown(this.readableInput())

      const metadata = {
        source: this.url,
        type: "html"
      }

      return [
        {
          pageContent: markdown,
          metadata
        }
      ]
    } catch (error) {
      logger.error("HTML conversion error", "HtmlLoader", { error })
      throw error
    }
  }
}
