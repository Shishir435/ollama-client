import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { gzipSync } from "node:zlib"
import { eagerPageFiles } from "./eager-page-files"

type Metric = {
  bytes: number
  gzipBytes: number
}

type Budget = {
  metric: keyof BundleReport
  field: keyof Metric
  max: number
}

type BundleReport = {
  total: Metric
  zip: Metric
  largestChunk: Metric
  duplicateAssets: Metric
  manifestContentScripts: Metric
  selectionBootstrap: Metric
  selectionOverlay: Metric
  background: Metric
  sidepanelInitial: Metric
  optionsInitial: Metric
}

const DEFAULT_OUTPUT_DIR = "build/chrome-mv3-prod"

const collectFiles = (directory: string): string[] =>
  fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const target = path.join(directory, entry.name)
    return entry.isDirectory() ? collectFiles(target) : [target]
  })

const measureFiles = (files: string[]): Metric =>
  files.reduce<Metric>(
    (total, file) => {
      if (!fs.existsSync(file)) return total
      const content = fs.readFileSync(file)
      total.bytes += content.byteLength
      total.gzipBytes += gzipSync(content).byteLength
      return total
    },
    { bytes: 0, gzipBytes: 0 }
  )

const measureDuplicateAssets = (files: string[]): Metric => {
  const assetExtensions = new Set([
    ".avif",
    ".gif",
    ".jpeg",
    ".jpg",
    ".png",
    ".svg",
    ".wasm",
    ".webp",
    ".woff",
    ".woff2"
  ])
  const byHash = new Map<string, string[]>()

  for (const file of files) {
    if (!assetExtensions.has(path.extname(file).toLowerCase())) continue
    const content = fs.readFileSync(file)
    const hash = createHash("sha256").update(content).digest("hex")
    byHash.set(hash, [...(byHash.get(hash) ?? []), file])
  }

  return [...byHash.values()].reduce<Metric>(
    (total, duplicates) => {
      if (duplicates.length < 2) return total
      const redundant = duplicates.slice(1)
      const metric = measureFiles(redundant)
      total.bytes += metric.bytes
      total.gzipBytes += metric.gzipBytes
      return total
    },
    { bytes: 0, gzipBytes: 0 }
  )
}

const resolveOutputFiles = (outputDir: string, files: string[]): string[] =>
  [...new Set(files)].map((file) =>
    path.join(outputDir, file.replace(/^\/+/, ""))
  )

const outputArg = process.argv.find(
  (argument, index) => index > 1 && !argument.startsWith("--")
)
const outputDir = path.resolve(outputArg ?? DEFAULT_OUTPUT_DIR)
const shouldCheck = process.argv.includes("--check")
const isFirefox = outputDir.includes("firefox")

if (!fs.existsSync(outputDir)) {
  throw new Error(`Bundle output not found: ${outputDir}`)
}

const manifest = JSON.parse(
  fs.readFileSync(path.join(outputDir, "manifest.json"), "utf8")
) as {
  content_scripts?: Array<{ js?: string[]; css?: string[] }>
}
const manifestFiles =
  manifest.content_scripts?.flatMap((entry) => [
    ...(entry.js ?? []),
    ...(entry.css ?? [])
  ]) ?? []
const outputFiles = collectFiles(outputDir)
const packageZip = outputFiles.find(
  (file) => file.endsWith(".zip") && !file.endsWith("-sources.zip")
)
const chunkFiles = outputFiles.filter(
  (file) =>
    path.basename(path.dirname(file)) === "chunks" && file.endsWith(".js")
)
const largestChunk = chunkFiles
  .map((file) => ({ file, metric: measureFiles([file]) }))
  .sort((left, right) => right.metric.gzipBytes - left.metric.gzipBytes)[0]

const report: BundleReport = {
  total: measureFiles(outputFiles.filter((file) => !file.endsWith(".zip"))),
  zip: measureFiles(packageZip ? [packageZip] : []),
  largestChunk: largestChunk?.metric ?? { bytes: 0, gzipBytes: 0 },
  duplicateAssets: measureDuplicateAssets(
    outputFiles.filter((file) => !file.endsWith(".zip"))
  ),
  manifestContentScripts: measureFiles(
    resolveOutputFiles(outputDir, manifestFiles)
  ),
  selectionBootstrap: measureFiles([
    path.join(outputDir, "content-scripts/selection-button.js")
  ]),
  selectionOverlay: measureFiles([
    path.join(outputDir, "content-scripts/selection-overlay.js")
  ]),
  background: measureFiles([path.join(outputDir, "background.js")]),
  sidepanelInitial: measureFiles(eagerPageFiles(outputDir, "sidepanel.html")),
  optionsInitial: measureFiles(eagerPageFiles(outputDir, "options.html"))
}
/**
 * Limits leave about 10% headroom over the 0.15.5 build: they catch a library
 * or a model shipped by accident, not ordinary growth. The script that runs on
 * every page and duplicate assets stay strict. Raise a limit without a note;
 * the pull request says why.
 */
const budgets: Budget[] = [
  { metric: "manifestContentScripts", field: "gzipBytes", max: 5_000 },
  { metric: "selectionBootstrap", field: "gzipBytes", max: 5_000 },
  { metric: "duplicateAssets", field: "bytes", max: 0 },
  { metric: "selectionOverlay", field: "gzipBytes", max: 280_000 },
  { metric: "sidepanelInitial", field: "gzipBytes", max: 725_000 },
  { metric: "optionsInitial", field: "gzipBytes", max: 440_000 },
  { metric: "largestChunk", field: "gzipBytes", max: 110_000 },
  { metric: "background", field: "gzipBytes", max: 300_000 },
  { metric: "total", field: "bytes", max: 56_000_000 },
  { metric: "zip", field: "bytes", max: 27_000_000 }
]

console.log(
  JSON.stringify(
    {
      outputDir,
      target: isFirefox ? "firefox" : "chrome",
      largestChunk: largestChunk
        ? path.relative(outputDir, largestChunk.file)
        : null,
      eagerFiles: Object.fromEntries(
        ["sidepanel.html", "options.html"].map((page) => [
          page,
          eagerPageFiles(outputDir, page).map((file) =>
            path.relative(outputDir, file)
          )
        ])
      ),
      report,
      budgets
    },
    null,
    2
  )
)

/**
 * Symbols a shipped bundle must not contain, whatever the build did.
 *
 * `__agentReport` dumps a run's durable record — every step's command and the
 * page text its verifier quoted — and exists for a developer at a console. It
 * is gated on a compile-time constant, and the gate silently did nothing the
 * first time: it was read through a frozen object, which no bundler can fold,
 * so the store bundle carried the dump and the repository imports behind it.
 * A define is a claim about the output, so it is checked against the output.
 *
 * The others drew a green box on every YouTube video and put test helpers on
 * the page's window, for users as well as developers.
 */
const FORBIDDEN_IN_STORE_BUILD = [
  "__agentReport",
  "content-script-indicator",
  "__testTranscript",
  "__testExtraction"
] as const

const storeBuildLeaks = (): string[] => {
  const sources = collectFiles(outputDir)
    .filter((file) => file.endsWith(".js"))
    .map((file) => fs.readFileSync(file, "utf8"))
  return FORBIDDEN_IN_STORE_BUILD.filter((symbol) =>
    sources.some((source) => source.includes(symbol))
  )
}

if (shouldCheck) {
  const leaked = storeBuildLeaks()
  for (const symbol of leaked) {
    console.error(
      `${symbol} is present in a store build; it must be compile-time absent`
    )
  }
  if (leaked.length > 0) process.exitCode = 1
  const failures = budgets.filter(
    (budget) => report[budget.metric][budget.field] > budget.max
  )
  if (failures.length > 0) {
    for (const failure of failures) {
      console.error(
        `${failure.metric}.${failure.field}: ${report[failure.metric][failure.field]} > ${failure.max}`
      )
    }
    process.exitCode = 1
  }
}
