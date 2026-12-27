/**
 * One version of the extension, asked the same questions as the others.
 *
 * `@` points at the version's own source, so everything between a question and
 * the prompt is the code that shipped. Only the edges are stand-ins: settings
 * hold their defaults, and the bundled embedding model runs in Node.
 */
import { readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { expect, it, vi } from "vitest"
import type { BuildRagContextOptions } from "@/application/context/build-context"
import { buildRagContext } from "@/application/context/build-context"
import {
  DEFAULT_EMBEDDING_CONFIG,
  DEFAULT_MAX_RAG_CONTEXT_CHARS,
  DEFAULT_MAX_TAB_CONTEXT_CHARS
} from "@/lib/constants"
import { chunkDocuments } from "@/lib/embeddings/chunker"
import { vectorDb } from "@/lib/embeddings/db"
import { normalizeVector } from "@/lib/embeddings/math"
import {
  BUNDLED_MODEL,
  BUNDLED_PROVIDER
} from "@/lib/embeddings/native/constants"
import { initialNativeIndexState } from "@/lib/embeddings/native/state"
import { encodeVectorDocument } from "@/lib/embeddings/vector-codec"
import type { ChatRequest, LLMProvider } from "@/lib/providers/types"
import type { ChatStreamMessage } from "@/types"
// @ts-expect-error Plain JavaScript, so that Node can run it as it is.
import { embed } from "./embedder.mjs"
import { names, squash } from "./score"

vi.mock("@/lib/embeddings/config", async () => {
  const { DEFAULT_EMBEDDING_CONFIG } = await import("@/lib/constants")
  return {
    getEmbeddingConfig: async () => DEFAULT_EMBEDDING_CONFIG,
    resetEmbeddingConfigCache: () => {}
  }
})
vi.mock("@/lib/logger", () => ({
  logger: new Proxy({}, { get: () => () => {} })
}))
vi.mock("@/application/embeddings/embedding-service", async () => {
  // @ts-expect-error Plain JavaScript, so that Node can run it as it is.
  const { embed } = await import("./embedder.mjs")
  const generateEmbedding = async (text: string) => ({
    embedding: await embed(text),
    model: process.env.QUALITY_EMBEDDER || BUNDLED_MODEL,
    providerId: process.env.QUALITY_EMBEDDER ? "ollama" : BUNDLED_PROVIDER
  })
  return {
    generateEmbedding,
    generateEmbeddingsBatch: (texts: string[]) =>
      Promise.all(texts.map(generateEmbedding)),
    EmbeddingService: { generate: generateEmbedding },
    /** Every vector here has length one. */
    cosineSimilarity: (a: number[], b: number[]) =>
      a.reduce((sum, value, index) => sum + value * b[index], 0)
  }
})
/** Older versions have no such export, and never ask for it. */
vi.mock("@/lib/embeddings/native/client", async () => {
  // @ts-expect-error Plain JavaScript, so that Node can run it as it is.
  const { embed, score } = await import("./embedder.mjs")
  return {
    generateBundledEmbedding: embed,
    loadBundledWorkers: async () => 0,
    rankWithBundledModel: async (query: string, passages: string[]) => {
      const scores: number[] = []
      for (const passage of passages) scores.push(await score(query, passage))
      return scores
    }
  }
})
vi.mock("@/lib/repositories/ingestion-runs", () => ({
  listIncompleteIngestionRuns: async () => []
}))
vi.mock("@/lib/knowledge/knowledge-sets", async (original) => ({
  ...(await original<object>()),
  getActiveKnowledgeSet: async () => undefined,
  getKnowledgeSet: async () => undefined,
  getKnowledgeSetFileIds: async () => []
}))

declare global {
  interface ImportMeta {
    /** Vite's: the files that match, each loaded when it is called. */
    glob: <T>(pattern: string) => Record<string, () => Promise<T>>
  }
}

interface Article {
  id: string
  title: string
  text: string
}
interface Question {
  id: string
  article: string
  text: string
  answers: string[]
  /** The answer with the words around it, squashed. */
  passage: string
}
interface Job {
  /** Any other kind asks about a page, in the languages its name says. */
  kind: "page" | "video" | "file" | "summary" | (string & {})
  articles: Article[]
  questions: Question[]
  /** Set to have a local model answer from each prompt. */
  model?: string
  ollama: string
  output: string
}

interface Result {
  id: string
  found: boolean
  /** The passage is the first one the model reads. */
  first?: boolean
  tokens: number
  correct?: boolean
  reply?: string
}

const WINDOW_TOKENS = 16_384
const WORDS_PER_CAPTION = 9
const SECONDS_PER_CAPTION = 4
const CAPTION_TIME = /^\d+:\d{2}(?::\d{2})? /gm

const job: Job = JSON.parse(
  readFileSync(process.env.QUALITY_JOB_FILE as string, "utf8")
)

const clock = (seconds: number): string => {
  const [hours, minutes, rest] = [
    Math.floor(seconds / 3600),
    Math.floor(seconds / 60) % 60,
    seconds % 60
  ]
  const two = (value: number) => String(value).padStart(2, "0")
  return hours
    ? `${hours}:${two(minutes)}:${two(rest)}`
    : `${minutes}:${two(rest)}`
}

/**
 * The article as a video's automatic captions: a time and a few words on every
 * line, without capitals or punctuation.
 */
const asCaptions = (text: string): string => {
  const words = text
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s'%$£€-]+/gu, " ")
    .trim()
    .split(/\s+/)
  const lines: string[] = []
  for (let at = 0; at < words.length; at += WORDS_PER_CAPTION)
    lines.push(
      `${clock(lines.length * SECONDS_PER_CAPTION)} ${words.slice(at, at + WORDS_PER_CAPTION).join(" ")}`
    )
  return lines.join("\n")
}

const textOf = (article: Article): string =>
  job.kind === "video" ? asCaptions(article.text) : article.text

/** What the panel hands over with a question, at default settings. */
const optionsFor = (
  article: Article,
  rawInput: string
): BuildRagContextOptions => {
  const content = textOf(article)
  const asFile = job.kind === "file"
  return {
    rawInput,
    messages: [],
    files: asFile
      ? [
          {
            text: content,
            metadata: { fileName: `${article.title}.txt`, fileId: article.id }
          }
        ]
      : undefined,
    hasTabContext: !asFile,
    contextText: asFile ? "" : content,
    tabDocuments: asFile
      ? []
      : [{ id: article.id, title: article.title, content }],
    memoryEnabled: false,
    maxTabContextChars: DEFAULT_MAX_TAB_CONTEXT_CHARS,
    maxRagContextChars: DEFAULT_MAX_RAG_CONTEXT_CHARS,
    groundedOnlyMode: false,
    selectedModel: job.model ?? "benchmark",
    selectedModelRef: null,
    retrievalPolicy: {
      memoryEnabled: false,
      ragEnabled: true,
      groundedOnlyMode: false,
      fileIds: asFile ? [article.id] : []
    }
  }
}

const saveFile = async (article: Article): Promise<void> => {
  const { chunkSize, chunkOverlap, chunkingStrategy } = DEFAULT_EMBEDDING_CONFIG
  const name = `${article.title}.txt`
  const chunks = await chunkDocuments(
    [
      {
        pageContent: article.text,
        metadata: { fileId: article.id, source: name, title: name }
      }
    ],
    { chunkSize, chunkOverlap, strategy: chunkingStrategy }
  )
  for (const { pageContent, metadata } of chunks) {
    const embedding: number[] = await embed(pageContent)
    const { normalized, norm } = normalizeVector(embedding)
    await vectorDb.vectors.add(
      encodeVectorDocument({
        content: pageContent,
        embedding,
        normalizedEmbedding: normalized,
        norm,
        metadata: {
          ...metadata,
          source: name,
          type: "file",
          timestamp: 1,
          fileId: article.id,
          embeddingModel: process.env.QUALITY_EMBEDDER || BUNDLED_MODEL,
          embeddingProviderId: process.env.QUALITY_EMBEDDER
            ? "ollama"
            : BUNDLED_PROVIDER,
          embeddingDim: embedding.length
        }
      }) as never
    )
  }
}

const chat = async (
  messages: ChatRequest["messages"],
  limit: number,
  signal?: AbortSignal
): Promise<string> => {
  const response = await fetch(`${job.ollama}/api/chat`, {
    method: "POST",
    signal,
    body: JSON.stringify({
      model: job.model,
      messages,
      stream: false,
      think: false,
      options: { temperature: 0, num_ctx: WINDOW_TOKENS, num_predict: limit }
    })
  })
  if (!response.ok) throw new Error(await response.text())
  return (await response.json()).message.content
}

const SHORT_ANSWER =
  "Answer the question in a few words, from the given text. If the text does not say, answer: not found."

const answerQuestions = async () => {
  const articles = new Map(job.articles.map((entry) => [entry.id, entry]))
  if (job.kind === "file")
    for (const article of job.articles) await saveFile(article)
  const results: Result[] = []
  for (const question of job.questions) {
    const article = articles.get(question.article) as Article
    const { contentWithRAG: prompt } = await buildRagContext(
      optionsFor(article, question.text)
    )
    const reply = job.model
      ? await chat(
          [
            { role: "system", content: SHORT_ANSWER },
            { role: "user", content: prompt }
          ],
          80
        )
      : undefined
    const holds = (text: string) =>
      squash(text.replace(CAPTION_TIME, "")).includes(question.passage)
    results.push({
      id: question.id,
      found: holds(prompt),
      first: holds(prompt.slice(0, prompt.indexOf("</doc>"))),
      tokens: Math.round(prompt.length / 4),
      ...(reply === undefined
        ? {}
        : { correct: names(reply, question.answers), reply })
    })
  }
  return results
}

/** Present only in versions that read a long page part by part. */
const plans = import.meta.glob<{
  planPageSummary: (input: object) => unknown
}>("@/lib/page-summary/summary-plan.ts")
const streams = import.meta.glob<{
  streamPageSummary: (input: object) => Promise<void>
}>("@/background/lib/stream-page-summary.ts")

const SUMMARIZE = "Summarize this page."
const SYSTEM = "You are a helpful assistant."

const summarize = async (article: Article): Promise<string> => {
  const options = optionsFor(article, SUMMARIZE)
  const [plan] = await Promise.all(Object.values(plans).map((load) => load()))
  const [stream] = await Promise.all(
    Object.values(streams).map((load) => load())
  )
  const pageSummary = plan?.planPageSummary({
    documents: options.tabDocuments,
    request: SUMMARIZE,
    style: "outline",
    windowTokens: WINDOW_TOKENS,
    systemPrompt: SYSTEM,
    local: true
  })
  if (stream && pageSummary && pageSummary !== "whole") {
    let text = ""
    await stream.streamPageSummary({
      provider: {
        id: "ollama",
        streamChat: async (
          request: ChatRequest,
          onChunk: (chunk: ChatStreamMessage) => void
        ) => {
          onChunk({
            delta: await chat(request.messages, request.num_predict ?? 1500)
          })
          onChunk({ done: true })
        }
      } as unknown as LLMProvider,
      request: { model: job.model, messages: [] },
      systemPrompt: SYSTEM,
      contextWindowTokens: WINDOW_TOKENS,
      plan: pageSummary,
      onChunk: ({ delta, prepend }: ChatStreamMessage) => {
        text = `${prepend ?? ""}${text}${delta ?? ""}`
      },
      onSources: () => {},
      signal: new AbortController().signal
    })
    return text
  }
  const { contentWithRAG } = await buildRagContext({
    ...options,
    ...(pageSummary ? { pageSummary } : {})
  } as BuildRagContextOptions)
  return chat(
    [
      { role: "system", content: SYSTEM },
      { role: "user", content: contentWithRAG }
    ],
    1500
  )
}

/**
 * How evenly a summary covers its page. The page is cut into ten equal parts,
 * and a part counts when the summary names something people asked about that
 * is said in that part only.
 */
const PARTS = 10
const summarizeArticles = async () => {
  const results: Result[] = []
  for (const article of job.articles) {
    const size = Math.ceil(article.text.length / PARTS)
    const parts = Array.from({ length: PARTS }, (_, at) =>
      article.text.slice(at * size, (at + 1) * size)
    )
    const facts: string[][] = parts.map(() => [])
    for (const { answers } of job.questions.filter(
      (question) => question.article === article.id
    ))
      for (const answer of new Set(answers)) {
        const holders = parts.flatMap((part, at) =>
          names(part, [answer]) ? [at] : []
        )
        if (answer.length > 3 && holders.length === 1)
          facts[holders[0]].push(answer)
      }
    const summary = await summarize(article)
    facts.forEach((known, at) => {
      if (known.length)
        results.push({
          id: `${article.id}:${at}`,
          found: names(summary, known),
          tokens: Math.round(summary.length / 4)
        })
    })
  }
  return results
}

it("answers", async () => {
  await vectorDb.embeddingState.put({
    ...initialNativeIndexState,
    mode: "bundled"
  })
  const results =
    job.kind === "summary" ? await summarizeArticles() : await answerQuestions()
  expect(results.length).toBeGreaterThan(0)
  writeFileSync(path.resolve(job.output), JSON.stringify(results, null, 1))
})
