import {
  BookOpen,
  Bot,
  Brain,
  ChevronDown,
  Database,
  ExternalLink,
  FileText,
  Globe,
  type LucideIcon,
  User
} from "lucide-react"
import { type ReactNode, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { TooltipActionButton } from "@/components/actions"
import { Button } from "@/components/ui/button"
import { ScrollArea } from "@/components/ui/scroll-area"
import { chatIconBtnCls } from "@/features/chat/lib/chat-styles"
import {
  MATCH_STRENGTH_LABEL_KEYS,
  matchStrength
} from "@/features/chat/lib/match-strength"
import { cn } from "@/lib/class-names"
import { passageLink } from "../lib/citation-passage"
import { ChunkFeedbackButton } from "./chunk-feedback-button"
import { CopyButton } from "./copy-button"
import type { SourceItem } from "./message-sources-sheet"
import { PreviewSheet } from "./preview-sheet"
import { hostOf, SearchEngineBadge } from "./search-engine-badge"
import { ShowPassageButton } from "./show-passage-button"

export type SourceGroup = "local" | "knowledge" | "web"

export interface UnifiedSection {
  group: SourceGroup
  label: string
  items: SourceItem[]
  unused?: boolean
}

export interface UnifiedSourcesSheetProps {
  badgeCount: number
  tooltip: string
  ariaLabel: string
  title: string
  note?: ReactNode
  sections: UnifiedSection[]
  feedback?: { query: string; sessionId?: string }
}

const GROUP_META: Record<
  SourceGroup,
  { icon: LucideIcon; chip: string; tab: LucideIcon }
> = {
  local: {
    icon: FileText,
    chip: "bg-sky-500/12 text-sky-400",
    tab: FileText
  },
  knowledge: {
    icon: Brain,
    chip: "bg-violet-500/12 text-violet-400",
    tab: BookOpen
  },
  web: { icon: Globe, chip: "bg-muted text-muted-foreground", tab: Globe }
}

const COLLAPSED_COUNT = 4

type SourceRowMeta = {
  isWeb: boolean
  isChatMessage: boolean
  host?: string
  Icon: LucideIcon
}

const getSourceRowMeta = (
  item: SourceItem,
  group: SourceGroup
): SourceRowMeta => {
  const isWeb = group === "web"
  const isChatSource = group === "knowledge" && item.source === "chat"
  /**
   * `role` is recorded with the source. Records written before it existed
   * carry only the title the indexer stored, so those are still read by it.
   */
  const role =
    item.role ??
    (item.title === "User message"
      ? "user"
      : item.title === "Assistant response"
        ? "assistant"
        : undefined)
  const isUserMessage = isChatSource && role === "user"
  const isAssistantMessage = isChatSource && role === "assistant"
  return {
    isWeb,
    isChatMessage: isUserMessage || isAssistantMessage,
    host: isWeb && item.url ? (hostOf(item.url) ?? item.url) : undefined,
    Icon: isUserMessage
      ? User
      : isAssistantMessage
        ? Bot
        : GROUP_META[group].icon
  }
}

/** Source icons stay local so displaying citations never contacts their origins. */
const SourceIcon = ({
  group,
  meta
}: {
  group: SourceGroup
  meta: SourceRowMeta
}) => (
  <div
    className={cn(
      "mt-0.5 flex size-7 shrink-0 items-center justify-center overflow-hidden rounded-control",
      meta.isWeb
        ? "border border-border bg-background"
        : meta.isChatMessage
          ? "bg-tint-accent text-primary"
          : GROUP_META[group].chip
    )}>
    <meta.Icon className="icon-sm" aria-hidden="true" />
  </div>
)

/**
 * The header row holds only what identifies the source, so the title keeps the
 * width it needs; the match badge and the context-limit flag sit under it.
 */
const SourceHeader = ({
  item,
  expanded,
  onToggle,
  host
}: {
  item: SourceItem
  expanded: boolean
  onToggle: () => void
  host?: string
}) => {
  const { t } = useTranslation()
  const strength = item.score > 0 ? matchStrength(item.score, "source") : null
  const hasFacts = item.page !== undefined || item.partial || strength
  return (
    <div className="min-w-0 flex-1">
      {host && (
        <span className="flex min-w-0 items-center gap-1.5 text-micro text-muted-foreground">
          <a
            href={item.url}
            target="_blank"
            rel="noreferrer"
            title={item.url}
            className="truncate transition-colors hover:text-foreground hover:underline">
            {host}
          </a>
          <SearchEngineBadge engine={item.engine} />
        </span>
      )}
      <button
        type="button"
        onClick={onToggle}
        title={item.title}
        className="block w-full min-w-0 text-left">
        <span
          className={cn(
            "block text-xs font-medium text-foreground",
            expanded ? "wrap-anywhere" : "truncate"
          )}>
          {item.title}
        </span>
        {!expanded && item.content && (
          <span className="block line-clamp-1 text-micro text-muted-foreground">
            {item.content}
          </span>
        )}
      </button>
      {hasFacts && (
        <div className="mt-1 flex flex-wrap items-center gap-1">
          {strength && (
            <span className="rounded-control bg-tint-success px-1.5 py-0.5 text-micro font-medium text-status-success-text">
              {t(MATCH_STRENGTH_LABEL_KEYS[strength])}
            </span>
          )}
          {item.page !== undefined && (
            <span className="rounded-control bg-muted px-1.5 py-0.5 text-micro text-muted-foreground tabular-nums">
              {t("chat.sources.page_number", { page: item.page })}
            </span>
          )}
          {item.partial && (
            <span className="rounded-control bg-tint-warning px-1.5 py-0.5 text-micro font-medium text-status-warning-text">
              {t("chat.sources.partial")}
            </span>
          )}
        </div>
      )}
    </div>
  )
}

/** The expanded passage uses the full row width below the header. */
const SourceBody = ({
  item,
  group
}: {
  item: SourceItem
  group: SourceGroup
}) => {
  const { t } = useTranslation()
  const link =
    group === "web" && item.url && passageLink(item.url, item.content)
  const facts = [
    { id: "section", text: group !== "web" ? item.sectionPath : undefined },
    {
      id: "source",
      text:
        group !== "web" && item.source && item.source !== "rag"
          ? item.source
          : undefined
    },
    {
      id: "published",
      text: item.publishedAt
        ? t("chat.sources.web_published", { date: item.publishedAt })
        : undefined
    }
  ].filter((fact) => Boolean(fact.text))
  return (
    <div className="space-y-1.5 px-2 pb-2.5 sm:px-3">
      {item.content && (
        <p className="max-h-80 overflow-y-auto rounded-control bg-muted/40 px-2.5 py-2 text-xs leading-relaxed whitespace-pre-wrap text-foreground/90 wrap-anywhere">
          {item.content}
        </p>
      )}
      {facts.map((fact) => (
        <span
          key={fact.id}
          className="block truncate text-micro text-muted-foreground">
          {fact.text}
        </span>
      ))}
      {link && (
        <a
          className="text-xs underline underline-offset-2"
          href={link}
          target="_blank"
          rel="noreferrer">
          {t("smart.jump")}
        </a>
      )}
      {group === "local" && <ShowPassageButton source={item} />}
    </div>
  )
}

const SourceRowActions = ({
  item,
  expanded,
  onToggle
}: {
  item: SourceItem
  expanded: boolean
  onToggle: () => void
}) => {
  const { t } = useTranslation()
  const documentTitle = item.citationId
    ? `[doc-${item.citationId}] ${item.title}`
    : item.title
  const attribution = [
    [
      documentTitle,
      item.page === undefined
        ? null
        : t("chat.sources.page_number", { page: item.page })
    ]
      .filter(Boolean)
      .join(" · "),
    item.url !== item.title ? item.url : null
  ]
    .filter(Boolean)
    .join("\n")
  const citation = item.content.trim()
    ? `${item.content}\n\n${attribution}`
    : attribution

  return (
    <div className="flex shrink-0 items-center gap-1">
      {expanded && (
        <CopyButton
          text={citation}
          label={t("chat.sources.copy_citation", { title: item.title })}
        />
      )}
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        className="flex size-6 items-center justify-center rounded-control text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground">
        <ChevronDown
          className={cn(
            "icon-xs transition-transform",
            expanded && "rotate-180"
          )}
        />
      </button>
    </div>
  )
}

const SourceRow = ({
  item,
  group,
  expanded,
  onToggle,
  feedback
}: {
  item: SourceItem
  group: SourceGroup
  expanded: boolean
  onToggle: () => void
  feedback?: { query: string; sessionId?: string }
}) => {
  const meta = getSourceRowMeta(item, group)
  return (
    <div className="group/row">
      <div className="flex items-start gap-2 px-2 py-2 sm:gap-2.5 sm:px-3 sm:py-2.5">
        <SourceIcon group={group} meta={meta} />
        <SourceHeader
          item={item}
          expanded={expanded}
          onToggle={onToggle}
          host={meta.host}
        />
        <SourceRowActions item={item} expanded={expanded} onToggle={onToggle} />
      </div>
      {expanded && <SourceBody item={item} group={group} />}
      {expanded && feedback && group === "knowledge" && (
        <div className="flex items-center gap-1 pb-2.5 pl-10 sm:pl-13">
          <ChunkFeedbackButton
            chunkId={String(item.chunkId ?? item.id)}
            query={feedback.query}
            sessionId={feedback.sessionId}
          />
        </div>
      )}
    </div>
  )
}

const SourceSection = ({
  section,
  feedback,
  showLabel
}: {
  section: UnifiedSection
  feedback?: { query: string; sessionId?: string }
  /** A lone section repeats the sheet title, so its label is hidden. */
  showLabel: boolean
}) => {
  const { t } = useTranslation()
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set())
  const [showAll, setShowAll] = useState(false)

  const toggle = (id: string) =>
    setExpandedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const visible = showAll
    ? section.items
    : section.items.slice(0, COLLAPSED_COUNT)
  const hidden = section.items.length - visible.length
  const urls = section.items
    .map((item) => item.url)
    .filter((url): url is string => Boolean(url))

  return (
    <section className="space-y-1.5">
      <div
        className={cn(
          "flex items-center gap-2 px-0.5",
          showLabel ? "justify-between" : "justify-end"
        )}>
        {showLabel ? (
          <h3 className="text-xs font-medium text-muted-foreground">
            {section.label}
          </h3>
        ) : (
          <h3 className="sr-only">{section.label}</h3>
        )}
        <div className="flex items-center gap-0.5">
          {section.group === "web" && urls.length > 0 && (
            <button
              type="button"
              onClick={() => {
                for (const url of urls)
                  window.open(url, "_blank", "noopener,noreferrer")
              }}
              title={t("chat.sources.open_all_tabs")}
              aria-label={t("chat.sources.open_all_tabs")}
              className="flex size-6 items-center justify-center rounded-control text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground">
              <ExternalLink className="icon-xs" />
            </button>
          )}
          <CopyButton
            text={section.items
              .map(
                (item) =>
                  item.content ||
                  [item.title, item.url !== item.title ? item.url : null]
                    .filter(Boolean)
                    .join("\n")
              )
              .join("\n\n")}
          />
        </div>
      </div>
      <div className="divide-y divide-border overflow-hidden rounded-control border border-border">
        {visible.map((item) => (
          <SourceRow
            key={`${section.group}-${item.id}`}
            item={item}
            group={section.group}
            expanded={expandedIds.has(String(item.id))}
            onToggle={() => toggle(String(item.id))}
            feedback={feedback}
          />
        ))}
      </div>
      {hidden > 0 && (
        <button
          type="button"
          onClick={() => setShowAll(true)}
          className="flex w-full items-center justify-center gap-1 rounded-control py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground">
          {t("chat.sources.show_more", { count: hidden })}
          <ChevronDown className="icon-xs" />
        </button>
      )}
    </section>
  )
}

export function UnifiedSourcesSheet({
  badgeCount,
  tooltip,
  ariaLabel,
  title,
  note,
  sections,
  feedback
}: UnifiedSourcesSheetProps) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [activeGroup, setActiveGroup] = useState<SourceGroup | "all">("all")

  const tabs = useMemo(() => {
    const order: SourceGroup[] = ["web", "knowledge", "local"]
    const counts = new Map<SourceGroup, number>()
    for (const section of sections) {
      counts.set(
        section.group,
        (counts.get(section.group) ?? 0) + section.items.length
      )
    }
    const present = order.filter((g) => (counts.get(g) ?? 0) > 0)
    return [
      {
        key: "all" as const,
        label: t("chat.sources.filter_all"),
        icon: Database,
        count: badgeCount
      },
      ...present.map((g) => ({
        key: g,
        label: t(`chat.sources.filter_${g}`),
        icon: GROUP_META[g].tab,
        count: counts.get(g) ?? 0
      }))
    ]
  }, [sections, badgeCount, t])

  const visibleSections =
    activeGroup === "all"
      ? sections
      : sections.filter((s) => s.group === activeGroup)

  if (badgeCount === 0) return null

  return (
    <>
      <TooltipActionButton
        trigger={
          <Button
            variant="ghost"
            size="sm"
            className={cn(chatIconBtnCls, "w-auto gap-1 px-1.5")}
            onClick={() => setOpen(true)}
            aria-label={ariaLabel}
          />
        }
        ariaLabel={ariaLabel}
        tooltip={tooltip}
        tooltipSide="top"
        icon={
          <>
            <BookOpen className="icon-xs" aria-hidden="true" />
            <span className="text-2xs font-medium tabular-nums">
              {badgeCount}
            </span>
          </>
        }
      />
      <PreviewSheet
        open={open}
        onOpenChange={setOpen}
        title={
          <span className="flex items-center gap-2">
            <BookOpen className="icon-sm shrink-0 text-muted-foreground" />
            {title}
          </span>
        }
        className="w-[min(32rem,calc(100vw-1rem))]">
        {tabs.length > 2 && (
          <div className="scroll-fade-x flex shrink-0 items-center gap-0.5 overflow-x-auto border-b border-border px-1.5 scrollbar-none sm:gap-1 sm:px-3">
            {tabs.map((tab) => {
              const Icon = tab.icon
              const isActive = activeGroup === tab.key
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setActiveGroup(tab.key)}
                  className={cn(
                    "flex items-center gap-1.5 whitespace-nowrap border-b-2 px-1.5 py-2.5 text-xs font-medium transition-colors sm:px-2",
                    isActive
                      ? "border-primary text-foreground"
                      : "border-transparent text-muted-foreground hover:text-foreground"
                  )}>
                  <Icon className="icon-xs" />
                  {tab.label}
                  <span
                    className={cn(
                      "rounded-full px-1.5 text-nano tabular-nums",
                      isActive
                        ? "bg-tint-accent text-primary"
                        : "bg-muted text-muted-foreground"
                    )}>
                    {tab.count}
                  </span>
                </button>
              )
            })}
          </div>
        )}
        <ScrollArea className="min-h-0 flex-1 overflow-x-hidden">
          <div className="space-y-3 px-1.5 py-2.5 sm:space-y-4 sm:px-3 sm:py-3">
            {note && (
              <p className="px-0.5 text-micro text-muted-foreground">{note}</p>
            )}
            {visibleSections.map((section) => (
              <SourceSection
                key={`${section.group}-${section.label}`}
                section={section}
                feedback={feedback}
                showLabel={visibleSections.length > 1}
              />
            ))}
          </div>
        </ScrollArea>
      </PreviewSheet>
    </>
  )
}
