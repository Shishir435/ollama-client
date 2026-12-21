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

const sharedBudgets: Budget[] = [
  {
    metric: "manifestContentScripts",
    field: "gzipBytes",
    max: 5_000
  },
  { metric: "selectionBootstrap", field: "gzipBytes", max: 5_000 },
  /*
   * Raised from 235,000, which left 54 bytes of headroom — less than one
   * `STORAGE_KEYS` entry costs. Every content script carries the whole
   * storage-key registry, descriptor prose included, because
   * `plasmoGlobalStorage` routes writes by scope; two new keys put it over.
   * Stripping those `reason` strings from production builds would buy back
   * several KB across every bundle and is the real fix when this bites again.
   */
  /*
   * Security updates to DOMPurify and markdown-it add 619 gzip bytes:
   * 236,119 -> 236,738 in both browsers. Preserve the prior 131-byte
   * headroom; all other content-script ceilings remain unchanged.
   */
  /**
   * The UX audit fixes — keyboard activation, focus return, copy feedback,
   * live regions, reduced motion and flip-above placement — measure 237,561
   * in both browsers. Shadow-DOM focus rings (the `@property` fallback) and
   * returning focus to the selection after close bring it to 238,177. The
   * shared contracts' approval values and run flags bring it to 238,421.
   * markdown-it 14.3.2, for the smartquotes advisory, brings it to 238,531.
   */
  /** The closed-toolbar selection guard brings the overlay to 242,953 gzip bytes. */
  /** Zod 4.6.7, for the oversized-collection advisory, brings it to 250,235 in both browsers. */
  /** Inert chat images and their localized consent control measure 251,226 gzip bytes. */
  /** Result recovery, preserved provider identity and Intl word segmentation measure 252,155 gzip bytes in both browsers; retain about 100 bytes of headroom. */
  /** Add to chat and its notices measure 252,645 gzip bytes in both browsers. */
  /** Site opt-out, model setup recovery and the localized translate target measure 254,285 gzip bytes in both browsers. */
  /** DOMPurify 3.5.0, for the template sanitizer advisory, measures 254,779 gzip bytes in both browsers. */
  /** Site rules matching wildcard reading options like their context rule measure 255,113 gzip bytes in both browsers. */
  { metric: "selectionOverlay", field: "gzipBytes", max: 255_250 },
  /** The general-use UX fixes and their review follow-ups measure 650,320 gzip bytes on Chrome. */
  /** The settings redesign's English copy, which the side panel loads up front, measures 653,011 gzip bytes. */
  /** The expanded web search registry and locale copy measure 655,774 gzip bytes on Chrome. */
  /** Chat provider selection and recovery measure 656,946 gzip bytes on Chrome. */
  /** Context warnings, tool-free answers and early model loading measure 657,735 gzip bytes on Chrome. */
  { metric: "sidepanelInitial", field: "gzipBytes", max: 658_300 },
  { metric: "optionsInitial", field: "gzipBytes", max: 440_000 },
  { metric: "largestChunk", field: "gzipBytes", max: 225_000 },
  { metric: "duplicateAssets", field: "bytes", max: 0 }
]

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
const budgets: Budget[] = [
  ...sharedBudgets,
  {
    metric: "total",
    field: "bytes",
    // Security updates add 2,759 Chrome bytes, preserving existing headroom.
    /** The agent readiness line and its nine-locale copy measure Chrome at 48,589,345; read-only readiness and its evidence refresh, 48,590,811. */
    /** Structured terminal refusals add 87 bytes to Chrome's measured total. */
    /** UX audit fixes — classified failure copy, the origins command, rewritten and newly translated nine-locale strings — measure Chrome at 48,658,078. */
    /** Merged #468 and UX review fixes measure Chrome at 48,694,919 bytes. */
    /** 0.15.0-rc.1 hardening (Origin guard on both browsers, refusal copy, warmup load options) with this branch's other fixes measures Chrome at 48,701,078. */
    /** Review fixes (alternating-role history, image-only overrides, serialized reconciles, draft-rule release, guarded menu title) measure Chrome at 48,707,067. */
    /** Greptile review fixes (images through tool loops, polyfill-free origin-guard checks) measure Chrome at 48,707,304. */
    /** rc validation fixes (image errors, stream timings, rebuild hang, accessibility) measure Chrome at 48,712,006 and Firefox at 50,303,447. */
    /** Session speed over timed replies only adds 34 bytes: Chrome 48,712,040, Firefox 50,303,481. */
    /** Browser Prompt API adapter, host bridge, opt-in controls and localized copy measure Chrome at 48,726,546 and Firefox at 50,311,958. */
    /** Review fixes and consistent browser icons measure Chrome at 48,727,697 and Firefox at 50,313,391; content-script budgets remain unchanged. */
    /** Browse mode, plan consent, chat consent, approval values and the repeat classes measure Chrome at 48,754,338 and Firefox at 50,326,334. */
    /** Review fixes, the plan approval, the confirmed-repeat refusal and history stepping through the debugger measure Chrome at 48,765,560 and Firefox at 50,332,976. */
    /** Plan approval by listed outcome, stable row ids and finished-outcome sends measure Chrome at 48,766,029; Firefox is unchanged. */
    /** Trusted link and checkbox presses, durable stall counters, the read-back probe, collected records and plan-sized budgets measure Chrome at 48,782,264 and Firefox at 50,337,513. */
    /** Long-run memory, loop catches, every-locale state words and the itemized-read and commit-label rules measure Chrome at 48,811,617 and Firefox at 50,342,475. */
    /** Row-scoped clicks, retained-source guards, frame text spans, answer-bound limits and held-value credits measure Chrome at 48,824,992 and Firefox at 50,344,726. */
    /** Count and new-tab limits, page-shown writes, tab history, purchase carts and hedged-answer scoring measure Chrome at 48,830,748; with markdown-it 14.3.2, Firefox at 50,345,691. */
    /** Review fixes and the form watcher cleanup measure Chrome at 48,861,232 and Firefox at 50,371,521. */
    /** With markdown-it 14.3.3 and vite 8.1.6, Chrome measures 48,870,262 and Firefox 50,374,867. */
    /** Completion, ledger and effect-verification fixes with DOMPurify 3.4.17 and Zod 4.6.7 measure Chrome at 49,020,022 and Firefox at 50,469,040. */
    /** Scoped retrieval, replay receipts and durable indexing measure Chrome at 49,060,673 and Firefox at 50,506,030 bytes. */
    /** Indexed storage accounting and bounded retrieval measure Chrome at 49,069,683 and Firefox at 50,515,027 bytes. */
    /** Background-owned legacy cleanup measures Chrome at 49,073,481 and Firefox at 50,518,790 bytes. */
    /** Indexed agent receipts, bounded retained state, shared status observation and cancellable model details measure Chrome at 49,079,056 and Firefox at 50,521,907 bytes. */
    /** Cached capability evidence, shared session projections and explicit client deadlines measure Chrome at 49,080,398 and Firefox at 50,523,211 bytes. */
    /** Serialized ingestion admission and background-only staging cleanup measure Chrome at 49,081,182 and Firefox at 50,523,930 bytes. */
    /** The storage-full notice and its nine-locale copy measure Chrome at 49,075,997 and Firefox at 50,527,893 bytes. */
    /** Embedded-frame reads, composed selection ranges and the post-update loader reinjection measure Chrome at 49,079,885 and Firefox at 50,531,732 bytes. */
    /** The lazy keyword-index loader measures Chrome at 49,081,850 and Firefox at 50,533,694 bytes. */
    /** Removing the HNSW index and its library measures Chrome at 49,034,443 and Firefox at 50,486,214 bytes; the ceilings come down to match. */
    /** The resumable vector rewrite and its restore reset measure Chrome at 49,035,813 and Firefox at 50,487,412 bytes. */
    /** The raw-frame database transfer and startup compaction measure Chrome at 49,041,000 and Firefox at 50,492,549 bytes. */
    /** Throttled panel snapshots and the lazy heartbeats measure Chrome at 49,041,570 bytes, and the stale-snapshot guard 49,041,704. */
    /** The overlay setting check and the direct settings imports measure Chrome at 49,043,617 and Firefox at 50,494,356 bytes. */
    /** The status retry and the cursor reads measure Chrome at 49,043,877 and Firefox at 50,494,624 bytes. */
    /** The loop catch, in-place steering writes, the answers merge, required-control observation and select truncation measure Chrome at 49,044,648 bytes; Firefox is within its ceiling. */
    /** Write watches that outlast a look, pending and redirected writes, child-session network tracking and the undelivered gate measure Chrome at 49,045,554 bytes; Firefox is within its ceiling. */
    /** Typed evidence codes and their legacy-wording fallback measure Chrome at 49,046,118 bytes; Firefox is within its ceiling. */
    /** Control names from images, titles and button inputs, plus inferred controls, measure Chrome at 49,047,153 bytes; Firefox is within its ceiling. */
    /** Reading inferred controls and icon names from the composed tree, and the activatable-role list, measure Chrome at 49,048,060 bytes and its zip at 23,627,652; Firefox is within its ceiling. */
    /** Embedded frames read by default with an opt-out, a partial element list and its flag measure Chrome at 49,054,629 bytes and its zip at 23,629,392, and Firefox at 50,499,039 with its zip at 24,364,398. */
    /** The one-item answer and the unchanged-others limit measure Chrome at 49,055,795 bytes with the field-batch and navigation exclusions; Firefox is within its ceiling. */
    /** Binding a merged quote back to its claimants measures Chrome at 49,056,149 bytes, its zip at 23,629,782 and the background at 405,943 gzip bytes. */
    /** The shared role list, the exact viewport-text cut flag and the earlier-page refusal measure Chrome at 49,057,164 bytes, its zip at 23,630,141 and the background at 406,115 gzip bytes; Firefox measures 50,499,292 bytes and its zip 24,364,518. */
    /** The UI audit fixes measure Chrome at 49,246,506 bytes and Firefox at 50,680,191: about 100 new locale strings in nine languages, the model download and delete card, the provider save bar, the connection indicator and the settings listbox. */
    /** Explicit model sort directions, icons and nine-locale action labels measure Chrome at 49,248,460 bytes and Firefox at 50,682,146; retain about 1 KB of headroom. */
    /** The chat/embedding picker, provider health summary and nine-locale copy measure Chrome at 49,272,915 and Firefox at 50,705,881; retain about 1 KB of headroom. */
    /** Review fixes (provider retry lines, discovery provenance, one nine-locale string) measure Chrome at 49,276,475 and Firefox at 50,708,923; retain about 1 KB of headroom. */
    /** The not-indexed embedding marker and its nine-locale copy measure Chrome at 49,280,090 and Firefox at 50,712,482; retain about 1 KB of headroom. */
    /** The background-owned cloud toggle RPC replaces per-picker queues; Firefox measures 50,713,999 bytes. Retain about 1 KB of headroom in both browsers. */
    /** The background-owned chat delete and the cross-context vector-change signal measure Chrome at 49,284,032 and Firefox at 50,715,754; retain about 1 KB of headroom. */
    /** Text-only replay for older turns and receipt retention measure Chrome at 49,285,185 and Firefox at 50,716,911; retain about 1 KB of headroom. */
    /** Per-model preferences in SQLite (repository, migration, sync import) measure Chrome at 49,292,350 and Firefox at 50,723,176; retain about 1 KB of headroom. */
    /** Keeping model preferences through resets and re-importing late sync writes measure Chrome at 49,294,799 and Firefox at 50,725,637; retain about 1 KB of headroom. */
    /** The nine-locale restore-failure notice measures Chrome at 49,298,364 and Firefox at 50,729,193; retain about 1 KB of headroom. */
    /** Selection refinement, change preview and new-chat handoff measure Chrome at 49,304,911 and Firefox at 50,735,725; retain about 1 KB of headroom. */
    /** The Keenable search backend and backend-declared settings measure Chrome at 49,306,530 and Firefox at 50,737,166; retain about 1 KB of headroom. */
    /** MCP connectors (client, bridge sync, settings card with presets, config import and registry search, nine locales) measure Chrome at 49,474,972 and Firefox at 50,905,331; retain about 1 KB of headroom. */
    /** First-run Ollama detection, inline model pull, connection diagnosis, failed-turn recovery, Auto context size and web-search failure copy (nine locales) measure Chrome at 49,536,352 and Firefox at 50,966,370; retain about 1 KB of headroom. */
    /** Review fixes on that work (read-only tool allowlist, capability context hint, tool-fallback toggle and locale corrections) measure Chrome at 49,538,947 and Firefox at 50,968,917; retain about 1 KB of headroom. */
    /** The second review round (bounded handoff window lookup, kept failure metrics, reattached-pull identity, nine-locale systemd notes) measures Chrome at 49,541,744 and Firefox at 50,971,446; retain about 1 KB of headroom. */
    /** The fourth review round measures Firefox at 50,972,711. */
    /** PDF tabs, selection context and the / menu measure Chrome at 49,585,372 and Firefox at 51,015,263 bytes. */
    /** Keeping chat mounted while the Agent loads, and the review fixes, measure Chrome at 49,587,734 and Firefox at 51,015,819 bytes. */
    /** The second review round (abort-aware PDF parsing, Firefox PDFs without a .pdf address) measures Firefox at 51,017,373 bytes. */
    /** Checking a PDF redirect's destination measures Firefox at 51,017,918 bytes. */
    /** Holding no redirected PDF text and the other third-round fixes measure Firefox at 51,018,188 bytes. */
    /** Per-chat connectors, manual rename, Markdown export and keyword message search measure Chrome at 49,617,521 and Firefox at 51,047,524 bytes. */
    /** Its review rounds (CommonMark export check, strict connector read, CJK scan) measure Chrome at 49,618,845 and Firefox at 51,048,844 bytes. */
    /** PDF citations and onboarding disclosures measure Chrome at 49,626,288 and Firefox at 51,056,253 bytes. */
    /** First-run endpoint binding and attachment recovery measure 49,627,518 and 51,057,421 bytes. */
    /** OpenRouter key checks, Ollama thinking values and the nine-locale key and sign-in notices measure Chrome at 49,639,602 and Firefox at 51,069,392 bytes. */
    /** Composer attachment holds, the bridge reveal toggle, shared hit navigation and provider-scoped recovery links (nine locales) measure Chrome at 49,647,732 and Firefox at 51,077,511 bytes. */
    /** Portable setting overflow and the chat UX changes measure 51,081,582 bytes on Firefox and 49,642,536 on Chrome. */
    /** Template migration and interrupted provider-save recovery measure 51,082,692 bytes on Firefox. */
    /** The general-use UX fixes, their translations and review follow-ups measure 51,214,523 bytes on Firefox and 49,775,785 on Chrome. */
    /** Per-chat context switches, the destination indicator and translated built-in templates measure 51,238,059 bytes on Firefox and 49,799,604 on Chrome. */
    /** The review follow-ups (page-tool gating, merged switches, shared draft creation) measure 51,240,159 bytes on Firefox and 49,801,738 on Chrome. */
    /** The CodeRabbit follow-ups (page text gating, optimistic switches, copy) measure 51,242,214 bytes on Firefox and 49,803,795 on Chrome. */
    /** The settings home, routed settings URLs and the staged "Summarize this page" snapshot with nine-locale copy measure 51,255,315 bytes on Firefox and 49,816,175 on Chrome. */
    /** Its review fixes (parked sent pages, the provider URL, the revealed-level count, the embedding filter) measure 51,257,112 bytes on Firefox and 49,818,014 on Chrome. */
    /** The settings redesign — Status, the privacy ledger, All settings, answer styles and nine-locale copy — measures 51,345,209 bytes on Firefox and 49,904,750 on Chrome. */
    /** The settings change history, its Undo and the privacy list's turn-off measure 51,360,921 bytes on Firefox and 49,920,531 on Chrome. */
    /** The expanded search backends measure 51,379,657 bytes on Firefox and 49,939,371 on Chrome. */
    /** Folding settings in place and DOMPurify 3.5.0 measure 51,382,561 bytes on Firefox and 49,942,268 on Chrome. */
    /** The review fixes (settings write lock, connector switch RPC, live connector list) measure 51,387,173 bytes on Firefox and 49,946,953 on Chrome. */
    /** Connector read errors, settings disclosure and write locking measure 51,396,438 bytes on Firefox and 49,956,233 on Chrome. */
    /** Embedding destinations and effective settings history measure 51,403,953 bytes on Firefox and 49,963,876 on Chrome. */
    /** Chat provider selection and recovery measure 49,966,456 bytes on Chrome and 51,406,515 on Firefox. */
    max: isFirefox ? 51_407_700 : 49_967_600
  },
  {
    metric: "zip",
    field: "bytes",
    /** The same change measures the Chrome zip at 23,614,597. */
    /** Removing the HNSW index measures the Chrome zip at 23,623,603 and the Firefox zip at 24,361,886 bytes. */
    /** The raw-frame database transfer and startup compaction measure the Chrome zip at 23,625,480 and the Firefox zip at 24,363,778 bytes. */
    /** The same change measures the Chrome package at 23,626,010 bytes. */
    /** The same change measures the Chrome package at 23,626,165 bytes. */
    /** The same change measures the Chrome package at 23,626,407 bytes. */
    /** The settlement hook and pending-write tracking measure the Chrome package at 23,626,682 bytes. */
    /** The same change measures the Chrome package at 23,627,045 bytes. */
    /** The same change measures the Chrome package at 23,627,389 bytes. */
    /** The same change measures the Chrome package at 23,629,638 bytes. */
    /** The UI audit fixes measure the Chrome zip at 23,689,283 bytes and the Firefox zip at 24,420,411. */
    /** The chat/embedding picker, provider health summary and nine-locale copy measure Chrome at 23,697,399 and Firefox at 24,428,072; retain about 1 KB of headroom. */
    /** The same review fixes measure the Chrome zip at 23,698,664 and the Firefox zip at 24,428,749. */
    /** The same change measures the Chrome zip at 23,699,657 and the Firefox zip at 24,429,686. */
    /** The same change measures Chrome at 23,701,165 and Firefox at 24,430,809 zip bytes. */
    /** The same change measures Chrome at 23,701,465 and Firefox at 24,431,235 zip bytes. */
    /** Per-model preferences in SQLite measure Chrome at 23,705,194 and Firefox at 24,433,909 zip bytes. */
    /** The nine-locale restore-failure notice measures Chrome at 23,706,940 and Firefox at 24,435,785 zip bytes. */
    /** The selection-panel changes measure Chrome at 23,709,817 and Firefox at 24,438,768 zip bytes; retain about 1 KB of headroom. */
    /** MCP connectors measure Chrome at 23,762,328 and Firefox at 24,490,353 zip bytes; retain about 1 KB of headroom. */
    /** First-run detection, connection diagnosis, failed-turn recovery and Auto context size (nine locales) measure the Chrome zip at 23,779,529 and the Firefox zip at 24,507,479 bytes; retain about 1 KB of headroom. */
    /** The second review round measures the Chrome zip at 23,781,374; Firefox grows by about the same. Retain about 1 KB of headroom. */
    /** The same work measures the Chrome zip at 23,795,377 and the Firefox zip at 24,523,457 bytes. */
    /** The same work measures the Chrome zip at 23,806,755 and the Firefox zip at 24,535,013 bytes. */
    /** PDF citations and first-run disclosures measure Chrome at 23,809,954 and Firefox at 24,538,314 packaged bytes. */
    /** The endpoint and recovery review fixes measure 23,810,452 packaged bytes on Chrome. */
    /** The same provider-key and thinking work measures Chrome at 23,813,691 and Firefox at 24,542,092 packaged bytes. */
    /** The same UX fixes measure Chrome at 23,815,539 and Firefox at 24,543,814 packaged bytes. */
    /** The Firefox package measures 24,547,620 bytes with these changes. */
    /** The packages measure 24,583,330 bytes on Firefox and 23,851,302 on Chrome with those fixes. */
    /** The same remaining UX fixes package to 24,592,037 bytes on Firefox and 23,860,098 on Chrome. */
    /** The same follow-ups package to 24,593,303 bytes on Firefox and 23,861,346 on Chrome. */
    /** The settings home, routed settings URLs and the staged page summary package to 24,599,392 bytes on Firefox and 23,866,359 on Chrome. */
    /** The same review fixes package to 24,601,367 bytes on Firefox and 23,868,212 on Chrome. */
    /** The settings redesign and its nine-locale copy package to 24,633,409 bytes on Firefox and 23,898,842 on Chrome. */
    /** The settings change history and its Undo package to 24,638,395 bytes on Firefox and 23,903,825 on Chrome. */
    /** The web search expansion packages to 24,645,576 bytes on Firefox and 23,910,931 on Chrome. */
    /** The review fixes package to 24,647,856 bytes on Firefox and 23,913,136 on Chrome. */
    /** The second review round packages to 24,651,845 bytes on Firefox and 23,917,194 on Chrome. */
    /** Those review fixes measure 24,656,097 bytes on Firefox and 23,921,433 on Chrome. */
    /** Recovery controls package to 24,657,328 bytes on Firefox and 23,922,664 on Chrome. */
    /**
     * The 0.15.3 hardening pass (tool-token estimate, workspace recovery,
     * bulk reindex and its nine-locale copy) packages to 24,681,707 bytes on
     * Firefox; retain about 1 KB of headroom.
     */
    /** Coalesced streaming, early model loading, tool-free answers and their nine-locale copy measure the Firefox zip at 24,687,419 bytes. */
    max: isFirefox ? 24_688_500 : 23_923_000
  },
  {
    metric: "background",
    field: "gzipBytes",
    /** UX audit fixes — connection-failure classes, provider failure keys for cloud models, memory and runner crashes, the SearXNG and LM Studio cases — measure Chrome at 345,998 and Firefox at 224,229. */
    /** Merged #468 and UX review fixes measure Chrome at 351,845 gzip bytes and Firefox at 224,674. */
    /** 0.15.0-rc.1 hardening — Firefox's Origin listener, fail-closed DNR, refusal copy, history filter, warmup load options — measures Chrome at 353,180 and Firefox at 226,018. */
    /** Review fixes (alternating-role history, image-only overrides, serialized reconciles, draft-rule release, guarded menu title) measure Chrome at 353,788 and Firefox at 226,864. */
    /** Greptile review fixes (images through tool loops, polyfill-free origin-guard checks) measure Chrome at 353,866 and Firefox at 226,965. */
    /** rc validation fixes (image errors, stream timings, rebuild hang, accessibility) measure Chrome at 354,300 and Firefox at 227,378. */
    /** Browser Prompt API routing and lifecycle support measure Chrome at 356,340 and Firefox at 229,002 gzip bytes. */
    /** Shared browser glyph metadata measures Chrome at 356,391 and Firefox at 228,996 gzip bytes. */
    /** Browse mode, plan consent, chat consent, approval values and the repeat classes measure Chrome at 360,269 and Firefox at 229,597 gzip bytes. */
    /** Review fixes, the plan approval, the confirmed-repeat refusal and history stepping through the debugger measure Chrome at 361,551 and Firefox at 229,612 gzip bytes. */
    /** Plan approval by listed outcome, stable row ids and finished-outcome sends measure Chrome at 361,734 and Firefox at 229,621 gzip bytes. */
    /** Trusted link and checkbox presses, durable stall counters, the read-back probe, collected records and plan-sized budgets measure Chrome at 365,060 and Firefox at 230,446 gzip bytes. */
    /** Long-run memory, loop catches, every-locale state words and the itemized-read and commit-label rules measure Chrome at 372,855 and Firefox at 230,870 gzip bytes. */
    /** Row-scoped clicks, retained-source guards, frame text spans, answer-bound limits and held-value credits measure Chrome at 376,492 and Firefox at 231,363 gzip bytes. */
    /** Count and new-tab limits, page-shown writes, tab history, purchase carts and hedged-answer scoring measure Chrome at 378,545 gzip bytes. */
    /** Per-item review citations and act-aware buying words measure Chrome at 379,046 gzip bytes. */
    /** Completion, ledger and effect-verification fixes measure Chrome at 389,182; Zod 4.6.7 brings Chrome to 396,453 and Firefox to 239,132 gzip bytes. */
    /** Review fixes — action-scoped write watching and held review remapping — measure Chrome at 397,165 and Firefox at 239,251 gzip bytes. */
    /** Public Ollama cloud discovery and search measure Chrome at 398,382 and Firefox at 240,090 gzip bytes. */
    /** The privacy fixes measure Chrome at 403,807 and Firefox at 245,448 gzip bytes. */
    /** Batched assistant writes, acknowledged persistence frames and compact tool-loop checkpoints measure Chrome at 405,696 and Firefox at 247,554 gzip bytes. */
    /** Indexed storage accounting and bounded retrieval measure Chrome at 406,655 gzip bytes. */
    /** Background-owned legacy cleanup measures Chrome at 407,117 and Firefox at 248,904 gzip bytes. */
    /** The same changes measure Chrome at 407,780 and Firefox at 248,890 gzip bytes; Firefox retains its existing ceiling. */
    /** The review fixes measure Chrome at 407,862 and Firefox at 248,994 gzip bytes. */
    /** The ownership fence measures Chrome at 408,052 and Firefox at 249,190 gzip bytes. */
    /** Removing the HNSW index and the float32 vector codec measure Chrome at 401,775 and Firefox at 242,981 gzip bytes. */
    /** The raw-frame database transfer and startup compaction measure Chrome at 402,954 and Firefox at 244,235 gzip bytes. */
    /** The overlay setting check, which reads the settings schema in the background, measures 403,514 gzip bytes on Chrome and 244,631 on Firefox. */
    /** The in-place steering claim and the loop catch measure Chrome at 403,909 gzip bytes; Firefox is within its ceiling. */
    /** The settlement hook and pending-write tracking measure Chrome at 404,202 gzip bytes; Firefox is within its ceiling. */
    /** The same change measures Chrome at 404,500 gzip bytes; Firefox is within its ceiling. */
    /** The activatable-role list measures Chrome at 404,676 gzip bytes, and the partial-read flag and frame default 405,255 (Firefox 244,970; Chrome 405,528 after the origin-only frame list). */
    /** The same change measures Chrome at 405,844 gzip bytes; Firefox is within its ceiling. */
    /** The same change measures Chrome at 407,132 gzip bytes; Firefox is within its ceiling. */
    /** Serializing cloud-model toggles in the background measures Chrome at 407,953 gzip bytes. */
    /** The background-owned chat delete and the vector-change signal measure Chrome at 408,639 and Firefox at 246,087 gzip bytes. */
    /** Text-only replay for older turns measures Chrome at 408,783 and Firefox at 246,341 gzip bytes. */
    /** Per-model preferences in SQLite measure Chrome at 409,923 and Firefox at 247,452 gzip bytes. */
    /** Keeping them through resets and re-importing late sync writes measure Chrome at 410,263 and Firefox at 247,881 gzip bytes. */
    /** Reporting a failed restore after the chat cleanup measures Chrome at 410,424 gzip bytes. */
    /** Background-owned new-chat handoff and refinement prompts measure Chrome at 410,814 and Firefox at 248,461 gzip bytes; retain the prior small headroom. */
    /** The Keenable search backend and backend-declared settings measure Chrome at 411,263 and Firefox at 248,787 gzip bytes. */
    /** MCP connectors measure Chrome at 421,130 and Firefox at 259,183 gzip bytes; MV3 inlines the background's dynamic imports, so the MCP client cannot load lazily. */
    /** The same work measures Chrome at 422,299 and Firefox at 260,348 gzip bytes; the effective-context resolver and web-search failure classification run in the background. */
    /** Its review fixes measure Chrome at 422,510 and Firefox at 260,539 gzip bytes; the durable turn now resolves the capability context hint before building context. */
    /** The second review round measures Chrome at 422,700 and Firefox at 260,638 gzip bytes: the bounded window lookup and the failure write that keeps stored metrics. */
    /** The third review round (one bound on every window lookup, the shared capability hint for warmup, selection and the panel build) measures Chrome at 422,986 and Firefox at 261,103 gzip bytes. */
    /** The PDF tab client and selection-context staging measure Chrome at 424,832 and Firefox at 262,875 gzip bytes. */
    /** The second review round (quoted text left out of intent, Firefox PDFs without a .pdf address) measures Chrome at 425,024 and Firefox at 263,032 gzip bytes. */
    /** Checking a PDF redirect's destination measures Chrome at 425,112 and Firefox at 263,122 gzip bytes. */
    /** The connector filter, search index migration and session columns measure Chrome at 425,524 and Firefox at 263,507 gzip bytes. */
    /** Its review rounds measure Chrome at 425,597 and Firefox at 263,567 gzip bytes. */
    /** Page-aware ingestion and citation replay measure Chrome at 426,369 and Firefox at 264,400 gzip bytes. */
    /** Stored destination checks measure 426,529 and 264,517 gzip bytes. */
    /** The credential check, missing-key copy and Ollama thinking resolution measure Chrome at 427,458 and Firefox at 265,565 gzip bytes. */
    /** Local overflow, quota checks and backup recovery measure 266,285 gzip bytes on Firefox and 428,229 on Chrome. */
    /** Localized notifications, the selection opt-out handler, the prompt repair migration and chat-model counting measure 268,028 gzip bytes on Firefox and 430,037 on Chrome. */
    /** The per-chat context switch reader, its session column migration and the selection-default settle measure 268,659 gzip bytes on Firefox and 430,715 on Chrome. */
    /** Replay's chat-switch checks measure 268,858 gzip bytes on Firefox. */
    /** The expected-URL guard on page reads measures 430,885 gzip bytes on Chrome; Firefox is within its ceiling. */
    /** The settings change recorder measures 431,921 gzip bytes on Chrome and 269,910 on Firefox. */
    /** The expanded search backends measure 272,878 gzip bytes on Firefox and 434,871 on Chrome. */
    /** Settings write locking measures 273,117 gzip bytes on Firefox and 435,193 on Chrome. */
    /** Background lookup of embedding routes and effective settings history measure 274,562 gzip bytes on Firefox and 436,758 on Chrome. */
    max: isFirefox ? 274_850 : 437_050
  }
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
 */
const FORBIDDEN_IN_STORE_BUILD = ["__agentReport"] as const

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
