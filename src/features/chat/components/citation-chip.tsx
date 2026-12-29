import { CornerUpRight } from "lucide-react"
import type { ReactNode } from "react"
import { useTranslation } from "react-i18next"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger
} from "@/components/ui/tooltip"
import { useSourceText } from "@/features/chat/hooks/use-source-text"
import {
  type AnswerSource,
  citedDocuments,
  documentCitations,
  type SourcePassage,
  sourceHost,
  sourceName,
  sourceUrlKey
} from "@/features/chat/lib/answer-sources"
import {
  highlightPassage,
  pagePassage
} from "@/features/chat/lib/citation-passage"
import type { SanitizedHtmlRenderers } from "@/lib/sanitized-html-to-react"
import { SourceMark } from "./source-mark"

export interface SourceTarget {
  sourceId: string
  passageId?: string
}

/** Turns the citations an answer is written with into its sources. */
export interface AnswerCitations {
  sources: AnswerSource[]
  onOpen: (target: SourceTarget) => void
  /**
   * Every point rests on the same page, as in a summary of it. Its name would
   * only repeat, so a mark leads to the place on the page instead.
   */
  onePage?: boolean
}

interface Citation {
  source: AnswerSource
  passage?: SourcePassage
}

const CitationCard = ({
  source,
  passage,
  withExcerpt
}: Citation & { withExcerpt: boolean }) => {
  const { t } = useTranslation()
  const { title, origin } = useSourceText(source)
  const page =
    passage?.page === undefined
      ? undefined
      : t("chat.sources.page_number", { page: passage.page })
  const excerpt = (passage ?? source.passages[0])?.content.trim()
  return (
    <span className="flex min-w-0 flex-col gap-0.5">
      <span className="flex min-w-0 items-center gap-1.5 text-micro text-muted-foreground">
        <SourceMark source={source} />
        <span className="truncate">
          {[origin, page].filter(Boolean).join(" · ")}
        </span>
      </span>
      <span className="truncate text-xs font-medium">{title}</span>
      {withExcerpt && excerpt && (
        <span className="line-clamp-2 text-2xs text-muted-foreground">
          {excerpt}
        </span>
      )}
    </span>
  )
}

/** Names what a sentence rests on: the first source, and how many more. */
const CitationChip = ({
  citations,
  onOpen,
  onePage = false
}: {
  citations: Citation[]
  onOpen: AnswerCitations["onOpen"]
  onePage?: boolean
}) => {
  const { t } = useTranslation()
  const [{ source, passage }] = citations
  const { name } = useSourceText(source)
  const open = () => onOpen({ sourceId: source.id, passageId: passage?.id })
  /** The sources still show the text when its page is closed or has changed. */
  const showOnPage = async () => {
    const place =
      passage && pagePassage(source.title, passage.content, source.fileId)
    const result =
      place && (await highlightPassage(place).catch(() => undefined))
    if (result !== "ok") open()
  }
  return (
    /** One card at a time: the pointer passes over a card on its way along. */
    <Tooltip disableHoverablePopup>
      <TooltipTrigger
        render={
          <button
            type="button"
            className="ml-1 inline-flex h-4.5 max-w-36 cursor-pointer items-center gap-1 rounded-full bg-muted px-1.5 align-[0.1em] text-micro leading-none font-medium text-muted-foreground transition-colors hover:bg-foreground hover:text-background"
            aria-label={t("chat.sources.citation", {
              title: citations
                .map((cited) =>
                  cited.source.titleKey
                    ? t(cited.source.titleKey)
                    : cited.source.title
                )
                .join(", ")
            })}
            onClick={onePage ? showOnPage : open}
          />
        }>
        {onePage ? (
          <CornerUpRight className="size-3" aria-hidden />
        ) : (
          <span className="truncate">{name}</span>
        )}
        {citations.length > 1 && (
          <span className="shrink-0 opacity-70">+{citations.length - 1}</span>
        )}
      </TooltipTrigger>
      <TooltipContent className="w-60 flex-col items-stretch gap-2 rounded-panel border border-border bg-popover px-2.5 py-2 text-popover-foreground shadow-md data-closed:animate-none! **:data-[slot=tooltip-arrow]:hidden">
        {citations.map((citation) => (
          <CitationCard
            key={citation.source.id}
            {...citation}
            withExcerpt={citations.length === 1}
          />
        ))}
      </TooltipContent>
    </Tooltip>
  )
}

/** Link text that only labels the page: a number, its address, its title. */
const isBareLabel = (text: string, source: AnswerSource): boolean => {
  const label = text.trim().toLowerCase()
  return (
    /^\[?\d{1,3}\]?$/.test(label) ||
    /^(?:https?:\/\/|www\.)\S+$/.test(label) ||
    [
      source.title,
      sourceHost(source.url),
      sourceName(source.title, source.url)
    ].some((name) => name?.toLowerCase() === label)
  )
}

/**
 * Draw `[doc-N]`, and links that only label a page, as the source's name. A
 * link in a sentence stays a link, and a citation the answer made up keeps its
 * text, so it is not mistaken for a source.
 */
export const citationRenderers = (
  { sources, onOpen, onePage }: AnswerCitations,
  renderText: SanitizedHtmlRenderers["text"]
): Pick<SanitizedHtmlRenderers, "text" | "link" | "prepare"> => {
  const byDocument = new Map<
    number,
    { source: AnswerSource; passage: SourcePassage }
  >()
  const byUrl = new Map<string, AnswerSource>()
  for (const source of sources) {
    if (!source.cited) continue
    if (source.url) byUrl.set(sourceUrlKey(source.url), source)
    for (const passage of source.passages)
      if (passage.citationId !== undefined)
        byDocument.set(passage.citationId, { source, passage })
  }
  const plain = (text: string, key: string): ReactNode =>
    renderText && text ? renderText(text, key) : text

  return {
    text: byDocument.size
      ? (text, key) => {
          const parts: ReactNode[] = []
          let offset = 0
          for (const match of text.matchAll(documentCitations())) {
            const cited = citedDocuments(match[0])
            if (!cited.some((id) => byDocument.has(id))) continue
            parts.push(
              plain(
                text.slice(offset, match.index).trimEnd(),
                `${key}.${offset}`
              )
            )
            const citations: Citation[] = []
            const unknown: string[] = []
            for (const id of cited) {
              const known = byDocument.get(id)
              if (!known) unknown.push(` [doc-${id}]`)
              else if (!citations.some(({ source }) => source === known.source))
                citations.push(known)
            }
            parts.push(
              <CitationChip
                key={`${key}.${match.index}`}
                citations={citations}
                onOpen={onOpen}
                onePage={onePage}
              />,
              unknown.join("")
            )
            offset = match.index + match[0].length
          }
          return offset
            ? [...parts, plain(text.slice(offset), `${key}.${offset}`)]
            : plain(text, key)
        }
      : renderText,
    /** `(…)` around a lone link is how a model marks a citation, not prose. */
    prepare: byUrl.size
      ? (body) => {
          for (const link of body.querySelectorAll("a[href]")) {
            const source = byUrl.get(
              sourceUrlKey(link.getAttribute("href") ?? "")
            )
            const before = link.previousSibling
            const after = link.nextSibling
            if (!source || before?.nodeType !== Node.TEXT_NODE) continue
            const opening = /\s*[([]\s*$/
            const closing = /^\s*[)\]]/
            if (
              after?.nodeType === Node.TEXT_NODE &&
              opening.test(before.textContent ?? "") &&
              closing.test(after.textContent ?? "")
            ) {
              before.textContent = (before.textContent ?? "").replace(
                opening,
                ""
              )
              after.textContent = (after.textContent ?? "").replace(closing, "")
              link.textContent = source.title
            }
            /** The pill brings its own gap. */
            if (isBareLabel(link.textContent ?? "", source))
              before.textContent = (before.textContent ?? "").trimEnd()
          }
        }
      : undefined,
    link: byUrl.size
      ? ({ key, href, text, element }) => {
          const source = byUrl.get(sourceUrlKey(href))
          return source && isBareLabel(text, source) ? (
            <CitationChip key={key} citations={[{ source }]} onOpen={onOpen} />
          ) : (
            element
          )
        }
      : undefined
  }
}
