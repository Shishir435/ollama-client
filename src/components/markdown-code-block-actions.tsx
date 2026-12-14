import { Check, Copy, Download, Eye } from "lucide-react"
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { TooltipActionButton } from "@/components/actions"
import { ArtifactPreview } from "@/features/chat/components/artifact-preview"
import { CopyButton } from "@/features/chat/components/copy-button"
import {
  PreviewSheet,
  PreviewTextBlock
} from "@/features/chat/components/preview-sheet"
import { ShowPassageButton } from "@/features/chat/components/show-passage-button"
import { chatIconBtnCls } from "@/features/chat/lib/chat-styles"
import { downloadArtifact } from "@/lib/artifact-download"
import type { ChatArtifact } from "@/lib/artifacts"
import { createChatArtifactFromCodeBlock } from "@/lib/artifacts"
import { logger } from "@/lib/logger"
import { sanitizedHtmlToReactNodes } from "@/lib/sanitized-html-to-react"
import type { RagSource } from "@/types"
import { MarkdownImage } from "./markdown-image"

const codeActionButtonClass =
  "inline-flex items-center justify-center rounded border border-stroke-control bg-surface-overlay p-1 text-muted-foreground shadow-xs backdrop-blur hover:text-foreground"

interface MarkdownCodeBlockProps {
  code: string
  /** The fence's info string, empty when the block named none. */
  language: string
  artifact: ChatArtifact | null
  children: ReactNode
  onPreview: (artifact: ChatArtifact) => void
  labels: {
    copy: string
    copied: string
    preview: string
    download: string
  }
}

interface MarkdownCodeBlockLabels {
  copy: string
  copied: string
  preview: string
  download: string
}

const MarkdownCodeBlock = ({
  code,
  language,
  artifact,
  children,
  onPreview,
  labels
}: MarkdownCodeBlockProps) => {
  const [copied, setCopied] = useState(false)
  const copyTimerRef = useRef<number | undefined>(undefined)

  useEffect(() => () => window.clearTimeout(copyTimerRef.current), [])

  return (
    <div data-code-block-shell="true" className="group/code relative">
      {language && (
        <span
          data-code-language-label="true"
          className="not-typeset pointer-events-none absolute left-2 top-1 z-10 max-w-[40%] truncate font-mono text-micro text-foreground-tertiary">
          {language}
        </span>
      )}
      <div className="not-typeset absolute right-1 top-1 z-10 flex items-center gap-1 opacity-80 transition-opacity group-hover/code:opacity-100">
        <button
          type="button"
          className={codeActionButtonClass}
          aria-label={copied ? labels.copied : labels.copy}
          onClick={() => {
            navigator.clipboard
              .writeText(code)
              .then(() => {
                setCopied(true)
                window.clearTimeout(copyTimerRef.current)
                copyTimerRef.current = window.setTimeout(
                  () => setCopied(false),
                  1500
                )
              })
              .catch((error: unknown) => {
                logger.error("Clipboard write failed", "MarkdownCodeBlock", {
                  error
                })
                setCopied(false)
              })
          }}>
          {copied ? (
            <Check className="icon-xs" />
          ) : (
            <Copy className="icon-xs" />
          )}
        </button>
        {artifact?.renderable && (
          <button
            type="button"
            className={codeActionButtonClass}
            aria-label={`${labels.preview} ${artifact.title}`}
            onClick={() => onPreview(artifact)}>
            <Eye className="icon-xs" />
          </button>
        )}
        {artifact && (
          <button
            type="button"
            className={codeActionButtonClass}
            aria-label={`${labels.download} ${artifact.title}`}
            onClick={() => void downloadArtifact(artifact)}>
            <Download className="icon-xs" />
          </button>
        )}
      </div>
      {children}
    </div>
  )
}

const buildMarkdownNodes = (
  html: string,
  labels: MarkdownCodeBlockLabels,
  onPreview: (artifact: ChatArtifact) => void,
  renderText?: (text: string, key: string) => ReactNode
): ReactNode[] => {
  let artifactIndex = 0
  return sanitizedHtmlToReactNodes(
    html,
    ({ key, code, language, pre }) => {
      const artifact = createChatArtifactFromCodeBlock({
        code,
        language,
        index: artifactIndex + 1
      })
      if (artifact) artifactIndex += 1

      return (
        <MarkdownCodeBlock
          key={key}
          code={code}
          language={language}
          artifact={artifact}
          onPreview={onPreview}
          labels={labels}>
          {pre}
        </MarkdownCodeBlock>
      )
    },
    (key, attributes) => <MarkdownImage key={key} attributes={attributes} />,
    renderText
  )
}

export const MarkdownCodeBlockActions = ({
  html,
  sources,
  renderText
}: {
  html: string
  sources?: RagSource[]
  renderText?: (text: string, key: string) => ReactNode
}) => {
  const { t } = useTranslation()
  const [activeArtifact, setActiveArtifact] = useState<ChatArtifact | null>(
    null
  )
  const [activeSource, setActiveSource] = useState<RagSource | null>(null)
  const labels = useMemo(
    () => ({
      copy: t("chat.actions.copy"),
      copied: t("chat.actions.copied"),
      preview: t("chat.actions.preview"),
      download: t("chat.actions.download")
    }),
    [t]
  )

  const markdownNodes = useMemo(() => {
    const citations = new Map(
      sources
        ?.filter((source) => source.citationId !== undefined)
        .map((source) => [source.citationId, source])
    )
    return buildMarkdownNodes(
      html,
      labels,
      setActiveArtifact,
      citations.size
        ? (text, key) => {
            const parts: ReactNode[] = []
            let offset = 0
            for (const match of text.matchAll(/\[doc-([1-9]\d*)\]/g)) {
              const source = citations.get(Number(match[1]))
              if (!source) continue
              const title = source.page
                ? `${source.title} · ${t("chat.sources.page_number", { page: source.page })}`
                : source.title
              parts.push(
                text.slice(offset, match.index),
                <button
                  key={`${key}.${match.index}`}
                  type="button"
                  className="text-primary underline"
                  aria-label={`${match[0]} ${title}`}
                  title={title}
                  onClick={() => setActiveSource(source)}>
                  {match[0]}
                </button>
              )
              offset = match.index + match[0].length
            }
            return offset ? [...parts, text.slice(offset)] : text
          }
        : renderText
    )
  }, [html, labels, sources, t, renderText])

  return (
    <>
      {markdownNodes}
      {activeSource && (
        <PreviewSheet
          open
          onOpenChange={(next) => {
            if (!next) setActiveSource(null)
          }}
          title={activeSource.title}
          actions={
            activeSource.type === "webpage" ? (
              <ShowPassageButton source={activeSource} />
            ) : undefined
          }
          meta={
            activeSource.page
              ? t("chat.sources.page_number", { page: activeSource.page })
              : undefined
          }>
          {activeSource.partial && (
            <p className="px-4 pt-3 text-xs text-muted-foreground">
              {t("chat.sources.partial")}
            </p>
          )}
          <PreviewTextBlock text={activeSource.content} emptyText="" />
        </PreviewSheet>
      )}
      <PreviewSheet
        open={Boolean(activeArtifact)}
        onOpenChange={(next) => {
          if (!next) setActiveArtifact(null)
        }}
        title={activeArtifact?.title ?? t("common.preview")}
        meta={
          activeArtifact
            ? `${activeArtifact.language.toUpperCase()} · ${t("chat.artifact.characters", { chars: activeArtifact.content.length.toLocaleString() })}`
            : undefined
        }
        actions={
          activeArtifact ? (
            <div className="flex items-center gap-1">
              <CopyButton text={activeArtifact.content} />
              <TooltipActionButton
                ariaLabel={t("chat.actions.download")}
                tooltip={t("chat.actions.download")}
                size="icon"
                variant="ghost"
                className={chatIconBtnCls}
                icon={<Download className="icon-xs" />}
                onClick={() => {
                  void downloadArtifact(activeArtifact)
                }}
              />
            </div>
          ) : null
        }
        className="w-[min(56rem,calc(100vw-1rem))] sm:max-w-4xl">
        {activeArtifact ? <ArtifactPreview artifact={activeArtifact} /> : null}
      </PreviewSheet>
    </>
  )
}
