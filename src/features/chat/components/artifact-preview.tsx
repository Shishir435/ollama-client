import { useTranslation } from "react-i18next"
import { ScrollArea } from "@/components/ui/scroll-area"
import type { ChatArtifact } from "@/lib/artifacts"
import { PreviewTextBlock } from "./preview-sheet"

const PREVIEW_CSP = [
  "default-src 'none'",
  "img-src data: blob:",
  "style-src 'unsafe-inline'"
].join("; ")

/**
 * Everything the preview adds comes before the model's text, never inside it.
 * A place found by searching that text ("just before </head>") can be a
 * comment, or come after a picture that has already been fetched, and the
 * policy then arrives too late. The parser moves the model's own html, head
 * and body tags into the document started here.
 *
 * The base address makes "#part" links scroll and every other relative link
 * lead nowhere. Links and refreshes to real sites are refused by `frame-src`
 * in the extension's own policy, because a page cannot forbid its own
 * navigation.
 */
const previewHead = (style: string): string =>
  `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${PREVIEW_CSP}"><base href="about:srcdoc"><style>${style}</style>`

const HTML_STYLE =
  "html,body{margin:0!important;padding:0!important;min-height:100%;}"
const SVG_STYLE =
  "html,body{margin:0;min-height:100%;background:#fff;color:#111;display:grid;place-items:center}svg{max-width:100%;max-height:100vh}"

const previewSrcDoc = (artifact: ChatArtifact): string =>
  previewHead(artifact.kind === "svg" ? SVG_STYLE : HTML_STYLE) +
  artifact.content

export const ArtifactPreview = ({ artifact }: { artifact: ChatArtifact }) => {
  const { t } = useTranslation()

  if (artifact.renderable) {
    return (
      <iframe
        title={artifact.title}
        sandbox=""
        srcDoc={previewSrcDoc(artifact)}
        className="h-full min-h-96 w-full flex-1 border-0 bg-white"
      />
    )
  }

  return (
    <ScrollArea className="min-h-0 flex-1 overflow-x-hidden">
      <PreviewTextBlock
        text={artifact.content}
        emptyText={t("chat.artifacts.empty")}
        className="font-mono text-2xs"
      />
    </ScrollArea>
  )
}

export { previewSrcDoc }
