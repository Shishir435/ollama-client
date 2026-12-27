import { paddedInput, textTokens } from "@/lib/prompt-budget"
import { WHOLE_PAGE_TOKENS } from "./page-length"
import {
  type PageSection,
  splitPages,
  type SummaryDocument
} from "./page-sections"
import type { SummaryStyle } from "./summary-request"

export interface PageSummaryPlan {
  style: SummaryStyle
  /** The message, for its language and its wishes. */
  request: string
  sections: PageSection[]
}

/** The prompt around a part, its answer, and the system prompt's usual size. */
const PROMPT_TOKENS = 500
const OUTPUT_TOKENS = 1024
const MIN_SECTION_TOKENS = 600

/** What a prompt can hold of a page, by the count that refuses a request. */
const pageRoom = (windowTokens: number, systemPrompt: string): number =>
  Math.floor(((windowTokens - OUTPUT_TOKENS) / paddedInput(1000)) * 1000) -
  PROMPT_TOKENS -
  textTokens(systemPrompt)

/**
 * How a page is summed up: whole when the model can hold it, otherwise part by
 * part. A hosted model holds a long page well, and each request to it may be
 * billed, so it gets the page whole whenever that fits.
 */
export const planPageSummary = ({
  documents,
  request,
  style,
  windowTokens,
  systemPrompt,
  local
}: {
  documents: SummaryDocument[]
  request: string
  style: SummaryStyle
  windowTokens: number
  systemPrompt: string
  local: boolean
}): PageSummaryPlan | "whole" => {
  const tokens = documents.reduce(
    (sum, { content }) => sum + textTokens(content),
    0
  )
  const room = pageRoom(windowTokens, systemPrompt)
  if (tokens <= (local ? Math.min(WHOLE_PAGE_TOKENS, room) : room))
    return "whole"
  const sections = splitPages(documents, Math.max(MIN_SECTION_TOKENS, room))
  return sections.length > 1 ? { style, request, sections } : "whole"
}
