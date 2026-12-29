/**
 * Does this version answer better than the ones before it?
 *
 *   pnpm benchmark:answers
 *   pnpm benchmark:answers --versions=0.15.5,0.16.0,worktree --questions=300
 *   pnpm benchmark:answers --model=gemma4:e2b-mlx
 *   pnpm benchmark:answers --versions=worktree,worktree@embeddinggemma:300m --kinds=hi,hi-en
 *
 * Every version gets the same questions about the same long articles, and the
 * prompt it builds is searched for the passage with the answer. With `--model`,
 * a local Ollama model also answers from that prompt and sums up whole pages.
 * A version followed by `@` and an Ollama embedding model searches with that
 * model instead of the bundled one.
 */
import { execFileSync, spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { chanceOfNoGain, interval, squash } from "./answer-quality/score"

const arg = (name: string, fallback: string): string =>
  process.argv
    .find((value) => value.startsWith(`--${name}=`))
    ?.slice(name.length + 3) ?? fallback

const cache = path.resolve(".cache/answer-quality")
const versions = arg("versions", "0.15.5,0.16.0,worktree").split(",")
const model = arg("model", "")
const count = Number(arg("questions", "300"))
/** A model answers slowly, so it is asked fewer questions. */
const asked = Number(arg("answered", "100"))
const summaries = Number(arg("summaries", "20"))
const kinds = arg("kinds", `page,video,file,hinglish${model ? ",summary" : ""}`)
  .split(",")
  .filter(Boolean)
const workers = Number(arg("workers", "4"))

/** SQuAD 1.1, CC BY-SA 4.0: people's questions about 48 Wikipedia articles. */
const SQUAD = {
  url: "https://rajpurkar.github.io/SQuAD-explorer/dataset/dev-v1.1.json",
  sha256: "95aa6a52d5d6a735563366753ca50492a658031da74f301ac5238b03966972c9"
}

/**
 * XQuAD, CC BY-SA 4.0: 240 SQuAD paragraphs and their questions, translated by
 * professionals. A question has the same id in every language.
 */
const XQUAD_URL =
  "https://raw.githubusercontent.com/google-deepmind/xquad/master/xquad"
const XQUAD_SHA256: Record<string, string> = {
  de: "990b5d746746ed65ed4702ea5f35f99ffa4e2f1c390c07d003642acd937916f9",
  en: "e4c57d1c9143aaa1c5d265ba5987a65f4e69528d2a98f29d6e75019b10344f29",
  es: "dcbae93ec3a9f4b9e78fd834a171d6f96c1a875e10e15b7530b7e4ef4971e37e",
  hi: "df2cce3532b37e9beb8979704b5c9a4bf874358f105395a298b89427b43b9d24",
  zh: "691d0b3359bc6b8faa8de931dfdfe21d50a65861ae348e32a0d1a0190b0c8835"
}
/** `hi-en` asks in Hindi about an English page, `hi` about a Hindi one. */
const languagesOf = (kind: string): [string, string] | undefined => {
  const [spoken, written = spoken] = kind.split("-")
  return XQUAD_SHA256[spoken] && XQUAD_SHA256[written]
    ? [spoken, written]
    : undefined
}
/** Its articles are short, so several make one long page. */
const ARTICLES_PER_PAGE = 8

interface Squad {
  data: {
    title: string
    paragraphs: {
      context: string
      qas: {
        id: string
        question: string
        answers: { text: string; answer_start: number }[]
      }[]
    }[]
  }[]
}

const load = async (
  name: string,
  { url, sha256 }: { url: string; sha256: string }
): Promise<Squad> => {
  const file = path.join(cache, name)
  if (!existsSync(file)) {
    const response = await fetch(url)
    if (!response.ok) throw new Error(`${name}: ${response.status}`)
    writeFileSync(file, Buffer.from(await response.arrayBuffer()))
  }
  const bytes = readFileSync(file)
  if (createHash("sha256").update(bytes).digest("hex") !== sha256)
    throw new Error(`${file} is not the expected file. Delete it and retry.`)
  return JSON.parse(bytes.toString())
}

const loadXquad = async (language: string): Promise<Squad> => {
  const { data } = await load(`xquad.${language}.json`, {
    url: `${XQUAD_URL}.${language}.json`,
    sha256: XQUAD_SHA256[language]
  })
  return {
    data: data.flatMap((_, at) =>
      at % ARTICLES_PER_PAGE
        ? []
        : [
            {
              title: `Page ${at / ARTICLES_PER_PAGE + 1}`,
              paragraphs: data
                .slice(at, at + ARTICLES_PER_PAGE)
                .flatMap(({ paragraphs }) => paragraphs)
            }
          ]
    )
  }
}

const articlesOf = ({ data }: Squad) =>
  data.map(({ title, paragraphs }) => ({
    id: title,
    title: title.replaceAll("_", " "),
    text: paragraphs.map(({ context }) => context).join("\n\n")
  }))

const questionsOf = ({ data }: Squad) =>
  data.flatMap(({ title, paragraphs }) =>
    paragraphs.flatMap(({ context, qas }) =>
      qas.map(({ id, question, answers }) => {
        const [{ text, answer_start: at }] = answers
        return {
          id,
          article: title,
          text: question.trim(),
          answers: answers.map((answer) => answer.text),
          passage: squash(
            context.slice(Math.max(0, at - 30), at + text.length + 30)
          )
        }
      })
    )
  )

/** The same order on every run, so runs can be compared question by question. */
const shuffled = <T>(items: T[]): T[] => {
  let state = 731
  const next = () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff
    return state
  }
  return items
    .map((item) => ({ item, order: next() }))
    .sort((a, b) => a.order - b.order)
    .map(({ item }) => item)
}

/** The source of a tag or commit, unpacked beside the others. */
const sourceOf = (version: string): string => {
  const [ref] = version.split("@")
  if (ref === "worktree") return process.cwd()
  const commit = execFileSync("git", ["rev-parse", `${ref}^{commit}`], {
    encoding: "utf8"
  }).trim()
  const folder = path.join(cache, "versions", commit)
  if (!existsSync(path.join(folder, "src"))) {
    mkdirSync(folder, { recursive: true })
    const archive = execFileSync(
      "git",
      ["archive", commit, "src", "packages"],
      { maxBuffer: 1 << 30 }
    )
    execFileSync("tar", ["-x", "-C", folder], { input: archive })
  }
  return folder
}

interface Result {
  id: string
  found: boolean
  first?: boolean
  tokens: number
  correct?: boolean
}

const run = (
  name: string,
  { source, embedder }: { source: string; embedder: string },
  job: object
): Promise<Result[]> => {
  const file = path.join(cache, "jobs", `${name}.json`)
  const output = path.join(cache, "jobs", `${name}.result.json`)
  writeFileSync(file, JSON.stringify({ ...job, output }))
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        "node_modules/vitest/vitest.mjs",
        "run",
        "--config",
        "tools/benchmarks/answer-quality/vitest.config.ts"
      ],
      {
        env: {
          ...process.env,
          QUALITY_JOB: name,
          QUALITY_JOB_FILE: file,
          QUALITY_SOURCE: source,
          QUALITY_EMBEDDER: embedder,
          QUALITY_OLLAMA: arg("ollama", "http://127.0.0.1:11434")
        },
        stdio: ["ignore", "pipe", "pipe"]
      }
    )
    let log = ""
    child.stdout.on("data", (data) => (log += data))
    child.stderr.on("data", (data) => (log += data))
    child.on("exit", (code) =>
      code
        ? reject(new Error(`${name} failed\n${log.slice(-4000)}`))
        : resolve(JSON.parse(readFileSync(output, "utf8")))
    )
  })
}

const percent = (value: number) => `${(value * 100).toFixed(1)}%`

const MEASURES: Record<string, string> = {
  page: "Question about a long page",
  video: "Question about a long video",
  file: "Question about an attached file",
  hinglish: "Hinglish question about a long page",
  summary: "Tenths of a page its summary covers"
}

const LANGUAGE = new Intl.DisplayNames("en", { type: "language" })

const labelOf = (kind: string): string => {
  const [spoken, written] = languagesOf(kind) ?? []
  return spoken && written
    ? `${LANGUAGE.of(spoken)} question, page in ${LANGUAGE.of(written)}`
    : MEASURES[kind]
}

const main = async () => {
  mkdirSync(path.join(cache, "jobs"), { recursive: true })
  const squad = await load("squad-dev-v1.1.json", SQUAD)
  const hinglish: Record<string, string> = JSON.parse(
    readFileSync(
      "tools/benchmarks/answer-quality/hinglish-questions.json",
      "utf8"
    )
  )
  const articles = articlesOf(squad)
  /** Short pages fit a prompt whole, so any version sums them up. */
  const longest = [...articles].sort((a, b) => b.text.length - a.text.length)
  const questions = questionsOf(squad)
  const limit = model ? asked : count
  const sample = shuffled(questions).slice(0, limit)
  const translated = new Map<
    string,
    { articles: typeof articles; questions: typeof questions }
  >()
  for (const kind of kinds) {
    const languages = languagesOf(kind)
    if (!languages) continue
    const [spoken, written] = languages
    const page = await loadXquad(written)
    const asks = new Map(
      questionsOf(await loadXquad(spoken)).map(({ id, text }) => [id, text])
    )
    translated.set(kind, {
      articles: articlesOf(page),
      questions: shuffled(questionsOf(page))
        .slice(0, limit)
        .map((question) => ({
          ...question,
          text: asks.get(question.id) ?? question.text
        }))
    })
  }
  const questionsFor = (kind: string) =>
    translated.get(kind)?.questions ??
    (kind === "hinglish"
      ? questions.flatMap((question) =>
          hinglish[question.id]
            ? [{ ...question, text: hinglish[question.id] }]
            : []
        )
      : kind === "summary"
        ? questions
        : sample)

  const tasks = versions.flatMap((version) =>
    kinds.map((kind) => ({
      version,
      kind,
      source: sourceOf(version),
      embedder: version.split("@")[1] ?? ""
    }))
  )
  const results = new Map<string, Result[]>()
  /** One request at a time reaches the model, so it is loaded once. */
  const lanes = model ? 1 : workers
  const queue = [...tasks]
  await Promise.all(
    Array.from({ length: lanes }, async () => {
      for (let task = queue.shift(); task; task = queue.shift()) {
        const { version, kind, source, embedder } = task
        const started = Date.now()
        const key = `${version.replace(/[/:]/g, "_")}.${kind}`
        const wanted = questionsFor(kind)
        const used = new Set(wanted.map(({ article }) => article))
        results.set(
          `${version}.${kind}`,
          await run(
            key,
            { source, embedder },
            {
              kind,
              questions: wanted,
              articles:
                kind === "summary"
                  ? longest.slice(0, summaries)
                  : (translated.get(kind)?.articles ?? articles).filter(
                      ({ id }) => used.has(id)
                    ),
              model: model || undefined,
              ollama: arg("ollama", "http://127.0.0.1:11434")
            }
          )
        )
        console.error(`${key}: ${Math.round((Date.now() - started) / 1000)} s`)
      }
    })
  )

  const lines = [
    "| Measure | Version | Share | 95% range | Against the version above | Prompt tokens |",
    "| --- | --- | --- | --- | --- | --- |"
  ]
  const report = (
    kind: string,
    label: string,
    hits: (rows: Result[]) => boolean[]
  ) => {
    let before: boolean[] | undefined
    for (const version of versions) {
      const rows = results.get(`${version}.${kind}`) ?? []
      const now = hits(rows)
      const total = now.filter(Boolean).length
      const range = interval(total, now.length).map(percent).join(" to ")
      const change = before
        ? `${(((total - before.filter(Boolean).length) / now.length) * 100).toFixed(1)} points, p=${chanceOfNoGain(before, now).toPrecision(2)}`
        : ""
      const tokens = rows.reduce((sum, row) => sum + row.tokens, 0)
      lines.push(
        `| ${label} | ${version} | ${percent(total / now.length)} of ${now.length} | ${range} | ${change} | ${kind === "summary" ? "" : Math.round(tokens / rows.length)} |`
      )
      before = now
    }
  }
  for (const kind of kinds) {
    const label = labelOf(kind)
    report(
      kind,
      kind === "summary" ? label : `${label}: passage in the prompt`,
      (rows) => rows.map(({ found }) => found)
    )
    if (kind !== "summary")
      report(kind, `${label}: passage read first`, (rows) =>
        rows.map(({ first }) => first === true)
      )
    if (model && kind !== "summary")
      report(kind, `${label}: right answer`, (rows) =>
        rows.map(({ correct }) => correct === true)
      )
  }
  const table = lines.join("\n")
  writeFileSync(path.join(cache, "report.md"), `${table}\n`)
  console.log(table)
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
