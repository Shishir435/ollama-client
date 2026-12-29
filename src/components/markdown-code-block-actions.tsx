import { Check, Copy, Download, Eye } from "lucide-react"
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { TooltipActionButton } from "@/components/actions"
import { ArtifactPreview } from "@/features/chat/components/artifact-preview"
import {
  type AnswerCitations,
  citationRenderers
} from "@/features/chat/components/citation-chip"
import { CopyButton } from "@/features/chat/components/copy-button"
import { PreviewSheet } from "@/features/chat/components/preview-sheet"
import { chatIconBtnCls } from "@/features/chat/lib/chat-styles"
import { downloadArtifact } from "@/lib/artifact-download"
import type { ChatArtifact } from "@/lib/artifacts"
import { createChatArtifactFromCodeBlock } from "@/lib/artifacts"
import { logger } from "@/lib/logger"
import { sanitizedHtmlToReactNodes } from "@/lib/sanitized-html-to-react"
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

interface MarkdownBuildOptions {
  labels: MarkdownCodeBlockLabels
  onPreview: (artifact: ChatArtifact) => void
  citations?: AnswerCitations
  renderText?: (text: string, key: string) => ReactNode
}

interface BuiltBlock {
  html: string
  nodes: ReactNode[]
  artifacts: number
}

const buildBlock = (
  html: string,
  firstKey: number,
  firstArtifact: number,
  { labels, onPreview, citations, renderText }: MarkdownBuildOptions
): BuiltBlock => {
  let artifacts = 0
  const nodes = sanitizedHtmlToReactNodes(
    html,
    {
      ...(citations
        ? citationRenderers(citations, renderText)
        : { text: renderText }),
      codeBlock: ({ key, code, language, pre }) => {
        const artifact = createChatArtifactFromCodeBlock({
          code,
          language,
          index: firstArtifact + artifacts + 1
        })
        if (artifact) artifacts += 1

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
      image: (key, attributes) => (
        <MarkdownImage key={key} attributes={attributes} />
      )
    },
    firstKey
  )
  return { html, nodes, artifacts }
}

/**
 * What the text shows of its citations. The list itself is made again on every
 * token, which would otherwise redraw a whole answer that did not change.
 */
const citationsKey = (citations?: AnswerCitations): string =>
  citations
    ? JSON.stringify([
        citations.onePage,
        citations.sources
          .filter(({ cited }) => cited)
          .map(({ id, title, url, passages }) => [
            id,
            title,
            url,
            passages.map((passage) => [passage.id, passage.citationId])
          ])
      ])
    : ""

/**
 * Builds a message's elements, returning the same ones for blocks that did not
 * change so React skips them. Nodes are numbered through the whole message, so
 * how it was cut into blocks never remounts anything.
 */
const createMarkdownBuilder = () => {
  let built: BuiltBlock[] = []
  let drawnWith: (MarkdownBuildOptions & { citationsKey: string }) | undefined

  return (blocks: string[], options: MarkdownBuildOptions): ReactNode[] => {
    const key = citationsKey(options.citations)
    const reusable =
      drawnWith?.labels === options.labels &&
      drawnWith.onPreview === options.onPreview &&
      drawnWith.renderText === options.renderText &&
      drawnWith.citationsKey === key
        ? built
        : []
    drawnWith = { ...options, citationsKey: key }

    let same = true
    let nodeCount = 0
    let artifactCount = 0
    built = blocks.map((html, index) => {
      const before = reusable[index]
      same &&= before?.html === html
      const block =
        same && before
          ? before
          : buildBlock(html, nodeCount, artifactCount, options)
      nodeCount += block.nodes.length
      artifactCount += block.artifacts
      return block
    })
    return built.flatMap(({ nodes }) => nodes)
  }
}

export const MarkdownCodeBlockActions = ({
  blocks,
  citations,
  renderText
}: {
  blocks: string[]
  citations?: AnswerCitations
  renderText?: (text: string, key: string) => ReactNode
}) => {
  const { t } = useTranslation()
  const [activeArtifact, setActiveArtifact] = useState<ChatArtifact | null>(
    null
  )
  const labels = useMemo(
    () => ({
      copy: t("chat.actions.copy"),
      copied: t("chat.actions.copied"),
      preview: t("chat.actions.preview"),
      download: t("chat.actions.download")
    }),
    [t]
  )

  const [buildNodes] = useState(createMarkdownBuilder)
  const markdownNodes = useMemo(
    () =>
      buildNodes(blocks, {
        labels,
        onPreview: setActiveArtifact,
        citations,
        renderText
      }),
    [buildNodes, blocks, labels, citations, renderText]
  )

  return (
    <>
      {markdownNodes}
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
