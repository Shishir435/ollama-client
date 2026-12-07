import { bingBackend } from "./backends/bing"
import { braveBackend } from "./backends/brave"
import { exaBackend } from "./backends/exa"
import { firecrawlBackend } from "./backends/firecrawl"
import { jinaBackend } from "./backends/jina"
import { kagiBackend } from "./backends/kagi"
import { keenableBackend } from "./backends/keenable"
import { ollamaBackend } from "./backends/ollama"
import { perplexityBackend } from "./backends/perplexity"
import { searxngBackend } from "./backends/searxng"
import { serperBackend } from "./backends/serper"
import { sogouBackend } from "./backends/sogou"
import { tavilyBackend } from "./backends/tavily"
import type { WebSearchBackend, WebSearchProviderId } from "./types"

const BACKENDS: Record<WebSearchProviderId, WebSearchBackend> = {
  searxng: searxngBackend,
  brave: braveBackend,
  tavily: tavilyBackend,
  ollama: ollamaBackend,
  keenable: keenableBackend,
  bing: bingBackend,
  sogou: sogouBackend,
  exa: exaBackend,
  kagi: kagiBackend,
  perplexity: perplexityBackend,
  firecrawl: firecrawlBackend,
  serper: serperBackend,
  jina: jinaBackend
}

export const getWebSearchBackend = (id: string): WebSearchBackend | undefined =>
  BACKENDS[id as WebSearchProviderId]

export const listWebSearchBackends = (): WebSearchBackend[] =>
  Object.values(BACKENDS)
