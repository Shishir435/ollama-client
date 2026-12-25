/**
 * Decides which CI jobs a pull request needs from the files it changes.
 *
 * A file nothing here recognises runs everything, so a new folder costs time
 * until someone gives it a rule, and never coverage. Pushes to release/*,
 * preview and main always run everything, which is the backstop for a rule that
 * is too narrow.
 */

/** Nothing in CI reads these beyond the static checks and repository tests. */
const INERT = [
  /^(?!CHANGELOG\.md$)[^/]+\.md$/,
  /^(LICENCE|CNAME|greptile\.json|\.gitignore)$/,
  /^\.(vscode|zed|husky)\//,
  /^searxng\//,
  /^tools\/(README\.md$|assets\/|experiments\/|instruction-audit\/)/,
  /^\.github\/(?!workflows\/ci\.yml$|actions\/)/
]

/** The website, and the tests its own job runs. */
const DOCS_ONLY =
  /^(docs\/|src\/lib\/__tests__\/(agent-docs|agent-routing|generate-llms-docs)\.test\.ts$)/
/** The release packages include the installer scripts from docs/public. */
const INSTALLERS = /^docs\/public\/olc\.(sh|ps1)$/
/** Sources the documentation build turns into pages. */
const DOCS_INPUTS =
  /^(docs\/|CHANGELOG\.md$|tools\/generate\/|packages\/contracts\/|src\/lib\/providers\/)/

const UNIT_TESTS = /^(src|config|packages)\/.*__tests__\//

/**
 * What the migration gates can observe: the database owner and its host, the
 * durable repositories and contracts they persist, the storage keys and handles
 * the backend marker and receipt live under, the build that packages them, and
 * the harnesses that drive them.
 */
const PERSISTENCE =
  /^(src\/lib\/(persistence|sqlite|migration|repositories|storage)\/|src\/lib\/(constants\/|constants\.ts|plasmo-global-storage|browser-api)|src\/entrypoints\/(persistence-host|persistence-verify|background\.ts)|src\/background\/(startup|persistence-readiness|index)|packages\/contracts\/|config\/|wxt\.config\.ts|tools\/(verify|benchmarks)\/|e2e\/)/

/** Where Edge can differ from Chromium: how the extension is started and hosted. */
const EDGE =
  /^(e2e\/(edge|chromium\/fixtures)\/|config\/|wxt\.config\.ts|src\/entrypoints\/|src\/background\/|src\/lib\/(browser-api|platform|persistence\/))/

const SPEC = /^e2e\/chromium\/critical\/__tests__\/([\w-]+)\.spec\.ts$/

/** Boots the production build and completes a chat, so every app change runs it. */
export const SMOKE_SPECS = ["install-and-boot"]

/**
 * Areas only some screens use, with the browser specs that exercise them. App
 * code outside these runs every spec.
 */
export const BROWSER_AREAS = [
  [/^src\/lib\/chat-import\//, ["chat-backup", "chat-import"]],
  [
    /^src\/(features\/selection-actions\/|entrypoints\/selection-)/,
    ["chat-appearance", "chat-page-pdf-and-prompt-context", "chat-tab"]
  ],
  [/^src\/lib\/transcripts\//, ["chat-media"]],
  [
    /^src\/(features|lib)\/workspaces\//,
    ["chat-narrow-layout", "chat-organisation", "chat-workspaces"]
  ],
  [/^src\/(features|lib)\/connectors\//, ["chat-organisation"]],
  [/^src\/lib\/exporters\//, ["chat-backup", "chat-media"]],
  [
    /^src\/(options|features\/settings|lib\/settings-history)\//,
    [
      "chat-appearance",
      "chat-backup",
      "chat-design",
      "chat-import",
      "chat-narrow-layout",
      "chat-settings-history",
      "chat-smart"
    ]
  ],
  [
    /^src\/(sidepanel\/components|lib\/onboarding)\//,
    ["chat-first-run-and-recovery"]
  ],
  [/^src\/(features|lib)\/diagnostics\//, []],
  /** The specs read the English catalog only. */
  [/^(src\/locales|public\/_locales)\/(?!en\/)/, []]
]

const EVERYTHING = {
  docs_only: false,
  docs: true,
  unit: "all",
  extension: true,
  browser: "all",
  edge: true,
  persistence: true,
  olc: true
}

/**
 * @param {string[]} files both paths of a rename
 * @param {{ full?: boolean }} [options]
 */
export const scopeOf = (files, { full = false } = {}) => {
  if (full || files.length === 0) return { ...EVERYTHING }

  const scope = {
    docs_only: files.every(
      (file) =>
        DOCS_ONLY.test(file) &&
        !INSTALLERS.test(file) &&
        file !== "docs/package.json"
    ),
    docs: false,
    unit: "affected",
    extension: false,
    browser: "none",
    edge: false,
    persistence: false,
    olc: false
  }
  if (scope.docs_only) return { ...scope, docs: true, unit: "none" }

  const specs = new Set()
  let everySpec = false
  for (const file of files) {
    if (DOCS_INPUTS.test(file)) scope.docs = true
    if (INERT.some((pattern) => pattern.test(file))) continue
    if (file === "docs/package.json") return { ...EVERYTHING }
    if (INSTALLERS.test(file) || file.startsWith("packages/olc/")) {
      scope.olc = true
      continue
    }
    if (file === "CHANGELOG.md" || file.startsWith("docs/")) continue
    /** Test files ship nowhere, and the unit job finds what they affect. */
    if (UNIT_TESTS.test(file)) continue

    if (PERSISTENCE.test(file) && !SPEC.test(file)) scope.persistence = true
    if (EDGE.test(file)) scope.edge = true

    const spec = SPEC.exec(file)
    if (spec) {
      scope.extension = true
      specs.add(spec[1])
      if (spec[1] === "persistence") scope.persistence = true
      continue
    }
    if (file.startsWith("e2e/edge/")) {
      scope.extension = true
      continue
    }

    const area = BROWSER_AREAS.find(([pattern]) => pattern.test(file))
    if (area) {
      scope.extension = true
      for (const name of area[1]) specs.add(name)
      continue
    }
    if (
      /^(src|e2e)\//.test(file) ||
      /^packages\/(contracts|runtime-core|chat-runtime)\//.test(file) ||
      /^tools\/(verify|benchmarks|checks|generate)\//.test(file)
    ) {
      scope.extension = true
      everySpec = true
      /** Shared test setup is in no test's imports. */
      if (file.startsWith("src/test/")) scope.unit = "all"
      continue
    }
    return { ...EVERYTHING }
  }

  if (everySpec) scope.browser = "all"
  else if (scope.extension)
    scope.browser = [...new Set([...SMOKE_SPECS, ...specs])].sort().join(",")
  return scope
}
