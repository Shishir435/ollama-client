import type { ChatMessage, RagSource, UsedContextChunk } from "@/types"

/** Where a source came from: an open tab, a file, an earlier chat or the web. */
export type AnswerSourceKind = "tab" | "file" | "memory" | "web"

export interface SourcePassage {
  id: string
  content: string
  /** The `[doc-N]` the model was told to cite this passage by. */
  citationId?: number
  cited?: boolean
  page?: number
  partial?: boolean
  /** How well it matched the question, when it was found by a search. */
  score?: number
  section?: string
  /** Vector to rate; absent for text that did not come from the index. */
  chunkId?: string
  /** Who wrote a remembered chat message. */
  role?: "user" | "assistant"
}

/** One page, file or search result, with every passage of it the answer had. */
export interface AnswerSource {
  id: string
  kind: AnswerSourceKind
  title: string
  /** Present when the app made the title up, so it can be translated. */
  titleKey?: string
  /** Whether the answer names it. */
  cited?: boolean
  fileId?: string
  url?: string
  engine?: string
  publishedAt?: string
  /** The page itself was read, not only the search engine's summary of it. */
  read?: boolean
  passages: SourcePassage[]
}

export interface AnswerSources {
  /** What the model was given: cited sources as they are named, then the others. */
  sources: AnswerSource[]
  /** Search results that were found and never sent to the model. */
  unused: AnswerSource[]
}

type Metrics = NonNullable<ChatMessage["metrics"]>

/** A map, since a file can be called "constructor". */
const MEMORY_TITLES = new Map<string, SourcePassage["role"]>([
  ["User message", "user"],
  ["Assistant response", "assistant"]
])

const isMemory = (kind: string | undefined) =>
  kind === "chat" || kind === "memory"

const kindOf = (source: RagSource): AnswerSourceKind => {
  if (source.type === "webpage" || source.source === "tab") return "tab"
  return isMemory(source.type) ||
    isMemory(source.source) ||
    source.role ||
    MEMORY_TITLES.has(source.title)
    ? "memory"
    : "file"
}

/**
 * `ragSources` holds the full passages; `usedContextChunks` repeats them cut
 * short, and is all that some turns have.
 */
const isSamePassage = (source: RagSource, chunk: UsedContextChunk): boolean =>
  source.citationId !== undefined && chunk.citationId !== undefined
    ? source.citationId === chunk.citationId
    : String(source.id) === String(chunk.id) &&
      source.content.startsWith(chunk.excerpt)

type Retrieved = RagSource & { titleKey?: string; indexed?: boolean }

const citationOrder = ({ citationId }: Retrieved): number =>
  citationId ?? Number.MAX_SAFE_INTEGER

const retrievedSources = (
  { ragSources = [], usedContextChunks = [] }: Metrics,
  showPassages: boolean,
  cited: ReadonlySet<number>
): Retrieved[] => {
  const isShown = ({ citationId }: RagSource) =>
    showPassages || (citationId !== undefined && cited.has(citationId))
  const full = ragSources.filter(isShown)
  return [
    ...full.map((source) => ({
      ...source,
      indexed:
        showPassages &&
        source.type !== "webpage" &&
        source.id !== source.fileId &&
        !String(source.id).startsWith("attached-")
    })),
    ...usedContextChunks
      .filter((chunk) => !full.some((source) => isSamePassage(source, chunk)))
      .map(({ excerpt, sectionPath, ...chunk }) => ({
        ...chunk,
        content: excerpt,
        type: isMemory(sectionPath) ? "chat" : undefined
      }))
  ].sort((a, b) => citationOrder(a) - citationOrder(b))
}

const groupRetrieved = (
  retrieved: Retrieved[],
  cited: ReadonlySet<number>
): AnswerSource[] => {
  const groups = new Map<string, AnswerSource>()
  retrieved.forEach((source, index) => {
    const kind = kindOf(source)
    const id =
      kind === "memory" ? kind : `${kind}:${source.fileId ?? source.title}`
    let group = groups.get(id)
    if (!group) {
      group = {
        id,
        kind,
        title: source.title,
        titleKey: kind === "memory" ? "chat.sources.memory" : source.titleKey,
        fileId: source.fileId,
        passages: []
      }
      groups.set(id, group)
    }
    group.passages.push({
      id: `${id}:${index}`,
      content: source.content,
      citationId: source.citationId,
      cited: source.citationId !== undefined && cited.has(source.citationId),
      page: source.page,
      partial: source.partial,
      score: source.indexed ? source.score : undefined,
      chunkId: source.indexed ? String(source.id) : undefined,
      role: source.role ?? MEMORY_TITLES.get(source.title)
    })
  })
  return [...groups.values()]
}

/** One address however it is written: no fragment, no trailing slash. */
export const sourceUrlKey = (url: string): string =>
  url.replace(/#.*$/s, "").replace(/\/$/, "")

const webSources = ({ toolRuns = [], webCitations = [] }: Metrics) => {
  const given = new Map<string, AnswerSource>()
  const unused = new Map<string, AnswerSource>()
  const results = toolRuns
    .filter((run) => run.category === "web" || run.toolId === "web_search")
    .flatMap((run) => run.sources ?? [])
  for (const result of results) {
    const key = sourceUrlKey(result.url ?? result.title)
    const list = result.used === false ? unused : given
    const known = list.get(key)
    const passage: SourcePassage | undefined = result.excerpt?.trim()
      ? {
          id: `web:${key}:${known?.passages.length ?? 0}`,
          content: result.excerpt
        }
      : undefined
    if (!known)
      list.set(key, {
        id: `web:${key}`,
        kind: "web",
        title: result.title || result.url || "",
        url: result.url,
        engine: result.source,
        publishedAt: result.publishedAt,
        read: result.read === true,
        passages: passage ? [passage] : []
      })
    else if (
      passage &&
      !known.passages.some(({ content }) => content === passage.content)
    )
      known.passages.push(passage)
  }
  /** The provider's own search reports which pages it cited, and no text. */
  const citedByProvider = new Set<string>()
  for (const { url, title } of webCitations) {
    const key = sourceUrlKey(url)
    citedByProvider.add(`web:${key}`)
    if (!given.has(key))
      given.set(
        key,
        unused.get(key) ?? {
          id: `web:${key}`,
          kind: "web",
          title: title || url,
          url,
          passages: []
        }
      )
  }
  for (const key of given.keys()) unused.delete(key)
  return {
    given: [...given.values()],
    unused: [...unused.values()],
    citedByProvider
  }
}

const DOC_ID = String.raw`doc(?:-|:(?:doc-)?)`
const DOC_NUMBER = String.raw`\d+(?:\s+p:?\s*\d+)?`
const DOC_GROUP = String.raw`[[【]${DOC_ID}${DOC_NUMBER}(?:\s*[,;]\s*(?:${DOC_ID})?${DOC_NUMBER})*[\]】]`

/**
 * One citation or several in a row: `[doc-1]`, `[doc-1, doc-2]`,
 * `[doc-1][doc-2]`, and `[doc:1 p:2]`, which older prompts asked for.
 */
export const documentCitations = (): RegExp =>
  new RegExp(String.raw`${DOC_GROUP}(?:\s*${DOC_GROUP})*`, "g")

export const citedDocuments = (citation: string): number[] =>
  Array.from(
    citation.matchAll(new RegExp(String.raw`(?:${DOC_ID}|[,;]\s*)(\d+)`, "g")),
    ([, digits]) => Number(digits)
  )

const withoutCode = (markdown: string): string =>
  markdown
    .replace(/^(`{3,}|~{3,})[\s\S]*?(?:^\1|$(?![\s\S]))/gm, (code) =>
      " ".repeat(code.length)
    )
    .replace(/(`+)(?!`)[^\n]*?[^`]\1(?!`)/g, (code) => " ".repeat(code.length))

/** Where an answer links to an address, or -1. A longer address is another page. */
const linkPosition = (answer: string, url: string): number => {
  const address = sourceUrlKey(url)
  for (
    let at = answer.indexOf(address);
    at >= 0;
    at = answer.indexOf(address, at + 1)
  )
    if (
      /^\/?(?:#[^\s)\]>"']*)?[.,;:!?*_]*(?:[\s)\]>"']|$)/.test(
        answer.slice(at + address.length, at + address.length + 500)
      )
    )
      return at
  return -1
}

/**
 * Everything an answer had to go on, one entry for each page or file, with the
 * cited ones first in the order the answer names them.
 */
export const answerSources = (
  metrics: Metrics | undefined,
  answer: string,
  showPassages = true
): AnswerSources => {
  if (!metrics) return { sources: [], unused: [] }
  const text = withoutCode(answer)
  const citedAt = new Map<number, number>()
  for (const match of text.matchAll(documentCitations()))
    for (const [order, id] of citedDocuments(match[0]).entries())
      if (!citedAt.has(id)) citedAt.set(id, match.index + order)

  const web = webSources(metrics)
  const position = (source: AnswerSource): number => {
    if (source.kind === "web") {
      const at = source.url ? linkPosition(text, source.url) : -1
      if (at >= 0) return at
      return web.citedByProvider.has(source.id) ? text.length : Infinity
    }
    return Math.min(
      ...source.passages.map(({ citationId }) =>
        citationId === undefined
          ? Infinity
          : (citedAt.get(citationId) ?? Infinity)
      )
    )
  }

  const cited = new Set(citedAt.keys())
  const placed = [
    ...groupRetrieved(retrievedSources(metrics, showPassages, cited), cited),
    ...web.given
  ].map((source) => ({ source, at: position(source) }))
  const named = placed
    .filter(({ at }) => at < Infinity)
    .sort((a, b) => a.at - b.at)
    .map(({ source }) => ({ ...source, cited: true }))
  return {
    sources: [
      ...named,
      ...placed.filter(({ at }) => at === Infinity).map(({ source }) => source)
    ],
    unused: web.unused
  }
}

export const sourceHost = (url?: string): string | undefined => {
  if (!url) return undefined
  try {
    return new URL(url).hostname.replace(/^www\./, "") || undefined
  } catch {
    return undefined
  }
}

/** The part of a host people know it by: `en.wikipedia.org` is "wikipedia". */
const siteName = (host: string): string => {
  const parts = host.split(".")
  if (parts.length < 2 || /^[\d.]+$/.test(host)) return host
  const name = parts[parts.length - 2]
  return name.length <= 3 && parts.length > 2 ? parts[parts.length - 3] : name
}

/** Short enough to sit in a sentence: "Wikipedia", "BBC", "report.pdf". */
export const sourceName = (title: string, url?: string): string => {
  const host = sourceHost(url)
  if (!host) return title
  const name = siteName(host)
  return name.length <= 3
    ? name.toUpperCase()
    : name[0].toUpperCase() + name.slice(1)
}

const MARK_HUES = [18, 50, 85, 145, 185, 230, 270, 325]

/**
 * A letter and a colour that stay the same for a site, in place of its icon:
 * asking the site for the icon would tell it what the user is reading.
 */
export const sourceMark = ({
  title,
  url
}: Pick<AnswerSource, "title" | "url">): { letter: string; hue: number } => {
  const host = sourceHost(url)
  const name = host ? siteName(host) : title
  let hash = 0
  for (const char of name) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0
  return {
    letter: name.match(/[\p{L}\p{N}]/u)?.[0].toUpperCase() ?? "•",
    hue: MARK_HUES[hash % MARK_HUES.length]
  }
}
