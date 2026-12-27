/**
 * Does this version answer better than the ones before it?
 *
 *   pnpm benchmark:answers
 *   pnpm benchmark:answers --versions=0.15.5,0.16.0,worktree --questions=300
 *   pnpm benchmark:answers --model=gemma4:e2b-mlx
 *
 * Every version gets the same questions about the same long articles, and the
 * prompt it builds is searched for the passage with the answer. With `--model`,
 * a local Ollama model also answers from that prompt and sums up whole pages.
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

const loadSquad = async (): Promise<Squad> => {
  const file = path.join(cache, "squad-dev-v1.1.json")
  if (!existsSync(file)) {
    const response = await fetch(SQUAD.url)
    if (!response.ok) throw new Error(`SQuAD: ${response.status}`)
    writeFileSync(file, Buffer.from(await response.arrayBuffer()))
  }
  const bytes = readFileSync(file)
  if (createHash("sha256").update(bytes).digest("hex") !== SQUAD.sha256)
    throw new Error(`${file} is not the expected file. Delete it and retry.`)
  return JSON.parse(bytes.toString())
}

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
  if (version === "worktree") return process.cwd()
  const commit = execFileSync("git", ["rev-parse", `${version}^{commit}`], {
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

const run = (name: string, source: string, job: object): Promise<Result[]> => {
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
          QUALITY_SOURCE: source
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

const main = async () => {
  mkdirSync(path.join(cache, "jobs"), { recursive: true })
  const squad = await loadSquad()
  const hinglish: Record<string, string> = JSON.parse(
    readFileSync(
      "tools/benchmarks/answer-quality/hinglish-questions.json",
      "utf8"
    )
  )
  const articles = squad.data.map(({ title, paragraphs }) => ({
    id: title,
    title: title.replaceAll("_", " "),
    text: paragraphs.map(({ context }) => context).join("\n\n")
  }))
  /** Short pages fit a prompt whole, so any version sums them up. */
  const longest = [...articles].sort((a, b) => b.text.length - a.text.length)
  const questions = squad.data.flatMap(({ title, paragraphs }) =>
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
  const sample = shuffled(questions).slice(0, model ? asked : count)
  const questionsFor = (kind: string) =>
    kind === "hinglish"
      ? questions.flatMap((question) =>
          hinglish[question.id]
            ? [{ ...question, text: hinglish[question.id] }]
            : []
        )
      : kind === "summary"
        ? questions
        : sample

  const tasks = versions.flatMap((version) =>
    kinds.map((kind) => ({ version, kind, source: sourceOf(version) }))
  )
  const results = new Map<string, Result[]>()
  /** One request at a time reaches the model, so it is loaded once. */
  const lanes = model ? 1 : workers
  const queue = [...tasks]
  await Promise.all(
    Array.from({ length: lanes }, async () => {
      for (let task = queue.shift(); task; task = queue.shift()) {
        const { version, kind, source } = task
        const started = Date.now()
        const key = `${version.replaceAll("/", "_")}.${kind}`
        const wanted = questionsFor(kind)
        const used = new Set(wanted.map(({ article }) => article))
        results.set(
          `${version}.${kind}`,
          await run(key, source, {
            kind,
            questions: wanted,
            articles:
              kind === "summary"
                ? longest.slice(0, summaries)
                : articles.filter(({ id }) => used.has(id)),
            model: model || undefined,
            ollama: arg("ollama", "http://127.0.0.1:11434")
          })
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
    const label = MEASURES[kind]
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
