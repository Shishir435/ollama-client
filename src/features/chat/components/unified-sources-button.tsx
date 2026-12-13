import { useTranslation } from "react-i18next"
import type { RagSource, ToolRun, UsedContextChunk, WebCitation } from "@/types"
import type { SourceItem } from "./message-sources-sheet"
import {
  type UnifiedSection,
  UnifiedSourcesSheet
} from "./unified-sources-sheet"

export interface UnifiedSourcesButtonProps {
  ragSources?: RagSource[] | null
  ragQuery?: string
  usedContextChunks?: UsedContextChunk[]
  toolRuns?: ToolRun[]
  /** Pages the provider's own web search cited for this answer. */
  webCitations?: WebCitation[]
  showRetrievedChunks?: boolean
  feedbackEnabled?: boolean
}

const webSourcesFrom = (toolRuns: ToolRun[]) =>
  toolRuns
    .filter((run) => run.category === "web" || run.toolId === "web_search")
    .flatMap((run) => run.sources ?? [])

export function UnifiedSourcesButton({
  ragSources,
  ragQuery,
  usedContextChunks = [],
  toolRuns = [],
  webCitations = [],
  showRetrievedChunks = true,
  feedbackEnabled = true
}: UnifiedSourcesButtonProps) {
  const { t } = useTranslation()
  /**
   * App-generated chunk titles (the tab fallback) persist a `titleKey`; titles
   * read from user content have none and render as stored.
   */
  const chunkTitle = (chunk: UsedContextChunk) =>
    chunk.titleKey ? t(chunk.titleKey) : chunk.title
  const pageItems: SourceItem[] = usedContextChunks
    .filter((chunk) => chunk.source !== "rag")
    .map((chunk, index) => ({
      id: `page-${chunk.id}-${index}`,
      title: chunkTitle(chunk),
      fileId: chunk.fileId,
      partial: chunk.partial,
      citationId: chunk.citationId,
      content: chunk.excerpt,
      score: chunk.score,
      sectionPath: chunk.sectionPath,
      source: chunk.source,
      chunkIndex: chunk.chunkIndex,
      page: chunk.page,
      kind: "page"
    }))

  // Some saved turns carry the selected pages only in the retrieval results.
  // Page passages have no knowledge vector and must not offer vector feedback.
  if (!pageItems.length && showRetrievedChunks) {
    for (const source of ragSources ?? []) {
      if (source.type === "webpage")
        pageItems.push({
          ...source,
          id: "page-" + source.id + "-" + pageItems.length,
          kind: "page"
        })
    }
  }
  const ragItems: SourceItem[] =
    showRetrievedChunks && ragSources?.length
      ? ragSources
          .filter((source) => source.type !== "webpage")
          .map((source, index) => ({
            ...source,
            id: `knowledge-${source.id}-${index}`,
            chunkId: source.id,
            kind: "knowledge"
          }))
      : usedContextChunks
          .filter((chunk) => chunk.source === "rag")
          .map((chunk) => ({
            id: `knowledge-${chunk.id}-${chunk.chunkIndex ?? 0}`,
            chunkId: chunk.id,
            title: chunkTitle(chunk),
            partial: chunk.partial,
            citationId: chunk.citationId,
            content: chunk.excerpt,
            score: chunk.score,
            sectionPath: chunk.sectionPath,
            source: chunk.source,
            chunkIndex: chunk.chunkIndex,
            page: chunk.page,
            kind: "knowledge"
          }))

  const webSources = webSourcesFrom(toolRuns)
  const webItems: SourceItem[] = webSources.map((source, index) => ({
    id: `web-${source.id ?? source.url ?? index}-${index}`,
    title: source.title,
    content: source.excerpt ?? "",
    score: 0,
    source: source.source,
    url: source.url,
    engine: source.source,
    publishedAt: source.publishedAt,
    kind: "web"
  }))
  /**
   * A provider's own search reports only which pages it cited, so a citation
   * carries no excerpt; one the app's search already listed is not repeated.
   */
  const listedUrls = new Set(webSources.map((source) => source.url))
  const citationItems: SourceItem[] = webCitations
    .filter((citation) => !listedUrls.has(citation.url))
    .map((citation, index) => ({
      id: `citation-${index}-${citation.url}`,
      title: citation.title || citation.url,
      content: "",
      score: 0,
      url: citation.url,
      kind: "web"
    }))
  const usedWebItems = [
    ...webItems.filter((_, index) => webSources[index]?.used !== false),
    ...citationItems
  ]
  const unusedWebItems = webItems.filter(
    (_, index) => webSources[index]?.used === false
  )

  const sections: UnifiedSection[] = (
    [
      pageItems.length
        ? {
            group: "local",
            label: t("chat.sources.unified_page", { count: pageItems.length }),
            items: pageItems
          }
        : null,
      ragItems.length
        ? {
            group: "knowledge",
            label: t("chat.sources.unified_knowledge", {
              count: ragItems.length
            }),
            items: ragItems
          }
        : null,
      usedWebItems.length
        ? {
            group: "web",
            label: t("chat.sources.unified_web", {
              count: usedWebItems.length
            }),
            items: usedWebItems
          }
        : null,
      unusedWebItems.length
        ? {
            group: "web",
            label: t("chat.sources.web_unused_label", {
              count: unusedWebItems.length
            }),
            items: unusedWebItems,
            unused: true
          }
        : null
    ] as (UnifiedSection | null)[]
  ).filter((section): section is UnifiedSection => Boolean(section))

  const total = sections.reduce(
    (count, section) => count + section.items.length,
    0
  )
  if (total === 0) return null

  return (
    <UnifiedSourcesSheet
      badgeCount={total}
      tooltip={t("chat.sources.unified_tooltip", { count: total })}
      ariaLabel={t("chat.sources.unified_aria", { count: total })}
      title={t("chat.sources.unified_title", { count: total })}
      subtitle={t("chat.sources.subtitle")}
      note={
        unusedWebItems.length > 0
          ? t("chat.sources.web_unused_hint")
          : undefined
      }
      sections={sections}
      feedback={feedbackEnabled ? { query: ragQuery ?? "" } : undefined}
    />
  )
}
