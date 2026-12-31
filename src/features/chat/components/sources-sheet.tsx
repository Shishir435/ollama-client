import { ChevronDown, ExternalLink } from "lucide-react"
import { type ReactNode, useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { TooltipActionButton } from "@/components/actions"
import { useSourceText } from "@/features/chat/hooks/use-source-text"
import type {
  AnswerSource,
  AnswerSources,
  SourcePassage
} from "@/features/chat/lib/answer-sources"
import { chatIconBtnCls } from "@/features/chat/lib/chat-styles"
import { passageLink } from "@/features/chat/lib/citation-passage"
import {
  MATCH_STRENGTH_LABEL_KEYS,
  matchStrength
} from "@/features/chat/lib/match-strength"
import { WebSearchSetup } from "@/features/web-search/components/web-search-setup"
import { useWebSearchConfig } from "@/features/web-search/stores/web-search-config-store"
import { cn } from "@/lib/class-names"
import { readsPublicResultsPage } from "@/lib/tools/web-search/types"
import { ChunkFeedbackButton } from "./chunk-feedback-button"
import type { SourceTarget } from "./citation-chip"
import { CopyButton } from "./copy-button"
import { PreviewSheet } from "./preview-sheet"
import { SearchEngineBadge } from "./search-engine-badge"
import { ShowPassageButton } from "./show-passage-button"
import { SourceMark } from "./source-mark"

/** A long file can have dozens of passages; the first few say what it is. */
const SHOWN_PASSAGES = 5

const attribution = (
  source: AnswerSource,
  title: string,
  passage?: SourcePassage,
  page?: string
): string =>
  [
    passage?.content.trim() ? `${passage.content}\n` : undefined,
    [
      passage?.citationId === undefined
        ? title
        : `[doc-${passage.citationId}] ${title}`,
      page
    ]
      .filter(Boolean)
      .join(" · "),
    source.url !== title ? source.url : undefined
  ]
    .filter(Boolean)
    .join("\n")

const PassageBlock = ({
  source,
  passage,
  isTarget,
  feedbackQuery
}: {
  source: AnswerSource
  passage: SourcePassage
  isTarget: boolean
  feedbackQuery?: string
}) => {
  const { t } = useTranslation()
  const { title } = useSourceText(source)
  const page =
    passage.page === undefined
      ? undefined
      : t("chat.sources.page_number", { page: passage.page })
  const facts = [
    passage.role &&
      t(
        passage.role === "user"
          ? "sessions.export.role_user"
          : "sessions.export.role_assistant"
      ),
    page,
    passage.score && passage.score > 0
      ? t(MATCH_STRENGTH_LABEL_KEYS[matchStrength(passage.score, "source")])
      : undefined
  ].filter(Boolean)
  const link =
    source.kind === "web" && source.url
      ? passageLink(source.url, passage.content)
      : undefined
  return (
    <div
      className={cn(
        "space-y-1 rounded-control p-2.5",
        isTarget ? "bg-tint-accent" : "bg-surface-sunken"
      )}>
      <p className="max-h-80 overflow-y-auto text-xs leading-relaxed whitespace-pre-wrap text-foreground wrap-anywhere">
        {passage.content}
      </p>
      {passage.partial && (
        <p className="text-micro text-status-warning-text">
          {t("chat.sources.partial")}
        </p>
      )}
      <div className="flex min-h-6 flex-wrap items-center gap-x-2 gap-y-1 text-micro text-muted-foreground">
        {facts.map((fact) => (
          <span key={fact}>{fact}</span>
        ))}
        <span className="ml-auto flex items-center gap-1">
          {source.kind === "tab" && (
            <ShowPassageButton
              source={{
                title: source.title,
                content: passage.content,
                fileId: source.fileId
              }}
            />
          )}
          {link && (
            <a
              className="font-medium text-foreground underline underline-offset-2"
              href={link}
              target="_blank"
              rel="noreferrer">
              {t("smart.jump")}
            </a>
          )}
          <CopyButton
            text={attribution(source, title, passage, page)}
            label={t("chat.sources.copy_citation", { title })}
          />
        </span>
      </div>
      {feedbackQuery !== undefined && passage.chunkId !== undefined && (
        <div className="flex items-center gap-1">
          <ChunkFeedbackButton
            chunkId={passage.chunkId}
            query={feedbackQuery}
          />
        </div>
      )}
    </div>
  )
}

const SourceEntry = ({
  source,
  target,
  feedbackQuery
}: {
  source: AnswerSource
  target?: SourceTarget
  feedbackQuery?: string
}) => {
  const { t } = useTranslation()
  const { title, origin } = useSourceText(source)
  const isTarget = target?.sourceId === source.id
  const [expanded, setExpanded] = useState(isTarget)
  const [showAll, setShowAll] = useState(isTarget)
  const entryRef = useRef<HTMLLIElement>(null)

  useEffect(() => {
    if (!isTarget) return
    const entry = entryRef.current
    const passage = entry?.querySelector("[data-target-passage]")
    const shown = passage ?? entry
    shown?.scrollIntoView?.({ block: "center" })
  }, [isTarget])

  const { passages } = source
  const toggle = () => setExpanded((open) => !open)
  const excerpt = passages.find(({ cited }) => cited) ?? passages[0]
  const visible = showAll ? passages : passages.slice(0, SHOWN_PASSAGES)
  const hidden = passages.length - visible.length
  const pages = [
    ...new Set(passages.flatMap(({ page }) => (page === undefined ? [] : page)))
  ]
  const facts = [
    origin,
    pages.length === 1
      ? t("chat.sources.page_number", { page: pages[0] })
      : undefined,
    passages.length > 1
      ? t("chat.sources.passages", { count: passages.length })
      : undefined,
    source.read === undefined
      ? undefined
      : t(source.read ? "chat.sources.web_read" : "chat.sources.web_summary"),
    source.publishedAt
      ? t("chat.sources.web_published", { date: source.publishedAt })
      : undefined
  ].filter(Boolean)
  const heading = (
    <>
      <span className="line-clamp-2 text-sm leading-snug font-medium text-foreground wrap-anywhere">
        {title}
      </span>
      {!expanded && excerpt && (
        <span className="mt-0.5 line-clamp-2 text-xs text-muted-foreground wrap-anywhere">
          {excerpt.content}
        </span>
      )}
    </>
  )
  const headingClass = "mt-1 block w-full min-w-0 text-left"

  return (
    <li
      ref={entryRef}
      className={cn(
        "rounded-panel px-3 py-2.5 transition-colors",
        !expanded && "hover:bg-state-hover"
      )}>
      <div className="flex min-h-6 min-w-0 items-center gap-1.5 text-micro text-muted-foreground">
        <SourceMark source={source} />
        <span className="truncate">{facts.join(" · ")}</span>
        <SearchEngineBadge engine={source.engine} />
        <span className="ml-auto shrink-0">
          {passages.length > 0 ? (
            <button
              type="button"
              aria-expanded={expanded}
              aria-label={t("chat.sources.show_passages", { title })}
              onClick={toggle}
              className="flex size-6 items-center justify-center rounded-control transition-colors hover:bg-state-hover hover:text-foreground">
              <ChevronDown
                className={cn(
                  "icon-xs transition-transform",
                  expanded && "rotate-180"
                )}
              />
            </button>
          ) : (
            <CopyButton
              text={attribution(source, title)}
              label={t("chat.sources.copy_citation", { title })}
            />
          )}
        </span>
      </div>
      {source.url ? (
        <a
          href={source.url}
          target="_blank"
          rel="noreferrer"
          title={source.url}
          aria-label={title}
          className={headingClass}>
          {heading}
        </a>
      ) : (
        <button
          type="button"
          aria-expanded={expanded}
          aria-label={title}
          onClick={toggle}
          className={headingClass}>
          {heading}
        </button>
      )}
      {expanded && (
        <div className="mt-2 space-y-2">
          {visible.map((passage) => {
            const passageIsTarget = isTarget && target?.passageId === passage.id
            return (
              <div
                key={passage.id}
                data-target-passage={passageIsTarget || undefined}>
                <PassageBlock
                  source={source}
                  passage={passage}
                  isTarget={passageIsTarget}
                  feedbackQuery={feedbackQuery}
                />
              </div>
            )
          })}
          {hidden > 0 && (
            <button
              type="button"
              onClick={() => setShowAll(true)}
              className="flex items-center gap-1 rounded-control py-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground">
              {t("chat.sources.show_more", { count: hidden })}
              <ChevronDown className="icon-xs" />
            </button>
          )}
        </div>
      )}
    </li>
  )
}

const SourceGroup = ({
  label,
  children
}: {
  /** Absent when the list is all there is. */
  label?: string
  children: ReactNode
}) => (
  <section>
    {label && (
      <h3 className="px-3 pt-1 pb-0.5 text-sm font-semibold">{label}</h3>
    )}
    <ul>{children}</ul>
  </section>
)

export const SourcesSheet = ({
  sources: { sources, unused },
  open,
  onOpenChange,
  target,
  feedbackQuery
}: {
  sources: AnswerSources
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The source, and the passage of it, to show first. */
  target?: SourceTarget
  /** The search the passages answered; without one they cannot be rated. */
  feedbackQuery?: string
}) => {
  const { t } = useTranslation()
  const { config } = useWebSearchConfig()
  /** Only a search of ours says whether it read the page. */
  const searched = [...sources, ...unused].some(
    ({ read }) => read !== undefined
  )
  const [showUnused, setShowUnused] = useState(sources.length === 0)
  const cited = sources.filter((source) => source.cited)
  const others = sources.slice(cited.length)
  const urls = sources.flatMap(({ url }) => url ?? [])
  const entry = (source: AnswerSource) => (
    <SourceEntry
      key={source.id}
      source={source}
      target={target}
      feedbackQuery={feedbackQuery}
    />
  )

  return (
    <PreviewSheet
      open={open}
      onOpenChange={onOpenChange}
      title={t("chat.sources.title")}
      actions={
        <div className="flex items-center gap-0.5">
          {urls.length > 1 && (
            <TooltipActionButton
              variant="ghost"
              size="icon"
              className={chatIconBtnCls}
              label={t("chat.sources.open_all_tabs")}
              icon={<ExternalLink className="icon-xs" />}
              onClick={() => {
                for (const url of urls)
                  window.open(url, "_blank", "noopener,noreferrer")
              }}
            />
          )}
          <CopyButton
            text={sources
              .map((source) =>
                [
                  attribution(
                    source,
                    source.titleKey ? t(source.titleKey) : source.title
                  ),
                  ...source.passages.map(({ content }) => content)
                ].join("\n\n")
              )
              .join("\n\n")}
          />
        </div>
      }
      className="data-[side=right]:w-[min(32rem,calc(100vw-1.5rem))] data-[side=right]:sm:max-w-none">
      <div className="space-y-3 px-1 py-2">
        {cited.length > 0 && (
          <SourceGroup label={t("chat.sources.cited_group")}>
            {cited.map(entry)}
          </SourceGroup>
        )}
        {others.length > 0 && (
          <SourceGroup
            label={cited.length > 0 ? t("chat.sources.more_group") : undefined}>
            {others.map(entry)}
          </SourceGroup>
        )}
        {unused.length > 0 && (
          <section className="mx-3 border-t border-border pt-2">
            <button
              type="button"
              aria-expanded={showUnused}
              onClick={() => setShowUnused((shown) => !shown)}
              className="flex min-h-7 w-full items-center justify-between text-xs font-medium text-muted-foreground transition-colors hover:text-foreground">
              {t("chat.sources.unused_group", { count: unused.length })}
              <ChevronDown
                className={cn(
                  "icon-xs transition-transform",
                  showUnused && "rotate-180"
                )}
              />
            </button>
            {showUnused && (
              <>
                <p className="pt-1 text-micro text-muted-foreground">
                  {t("chat.sources.web_unused_hint")}
                </p>
                <ul className="divide-y divide-border">{unused.map(entry)}</ul>
              </>
            )}
          </section>
        )}
        {searched && readsPublicResultsPage(config.provider) && (
          <p className="px-3 text-xs text-muted-foreground">
            {t("chat.web_search_setup.not_satisfied")}{" "}
            <WebSearchSetup>
              {(open) => (
                <button
                  type="button"
                  onClick={open}
                  className="font-medium text-foreground underline underline-offset-2">
                  {t("chat.web_search_setup.change")}
                </button>
              )}
            </WebSearchSetup>
          </p>
        )}
      </div>
    </PreviewSheet>
  )
}
