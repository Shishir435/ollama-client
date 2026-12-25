# Repository tooling

Run scripts from the repository root with pnpm. `package.json` lists the commands and their steps.

## Verification

- `pnpm verify` runs local static and unit checks. `pnpm verify:ci-parity` installs the frozen lockfile and repeats static checks and coverage in a disposable copy of committed HEAD. It may need network access.
- `pnpm verify:release` builds the extension and docs and runs the local release gates. `pnpm e2e:release:run` consumes existing production and benchmark builds.
- `pnpm build:firefox` followed by `pnpm e2e:firefox:ui` completes a mocked chat from both the native sidebar and the toolbar popup. The runner starts a disposable Firefox profile and defaults to headless mode. Set `FIREFOX_BIN` to select the Firefox executable or append `--headful` to watch it. Failures save screenshots and geckodriver logs under `artifacts/e2e/firefox-ui/`.
- `pnpm build` followed by `pnpm e2e:edge` runs the Edge smoke specs on the production Chromium build. Edge runs in an amd64 Docker image, so it needs Docker but no local Edge. The first run downloads Edge. CI runs the same specs with the Edge on its runner.
- Browser verification needs Playwright Chromium and, for Firefox migration, Firefox and geckodriver. Headful Linux runs need a display or Xvfb. The recovery runners document environment switches in their module headers.
- `pnpm verify:agent-endpoints [baseUrl]` tests deployed content negotiation, Markdown and JSON responses, and machine-readable files. Pass the preview deployment URL to validate a preview.

`check:browser-smoke` and `bundle:check` inspect existing builds. `generate:resources` and `docs:generate` regenerate build inputs from locale catalogs, documentation sources and public API contracts.

On memory-limited machines, set `VITEST_MAX_WORKERS=2`.

Unit tests in a file run in a random order, so each test must set up what it needs. Vitest prints the seed. To repeat an order, run `pnpm test:run --sequence.seed=<seed> <file>`. For a CI failure, the seed is the run id, the number after `/runs/` in its address.

## CI scope

A pull request runs only the checks its files can affect. `tools/ci/lib/ci-scope.mjs` holds the rules: which paths need the docs, `olc`, migration and Edge jobs, and which browser specs an area has. A path without a rule runs everything. So do pushes, manual runs and pull requests into `preview` or `main`. When you add a feature folder that only some screens use, add it to `BROWSER_AREAS` with its specs.

- `pnpm test:affected <base commit>` runs the unit tests that import a file changed since that commit, and those that read the repository from disk.
- Coverage thresholds need every test, so CI checks them on full runs only.
- `pnpm e2e:timings <run id> [run id ...]` records browser test durations from CI runs, and keeps the timing of tests those runs skipped. The planner balances shards by them. CI warns when a browser test has none.
- Browser tests shorten the wait for late page content through `openConfiguredPanel`. Pass `defaultPageWaits: true` in a test about that wait or about changed settings.

## Benchmarks

The [performance audit](../docs/src/content/docs/internal/performance-audit.md) records the timing baseline and reproduction procedure. Use disposable browser profiles for migration and destructive fixture work.

## Retrieval benchmarks

`pnpm benchmark:retrieval` consumes `pnpm benchmark:build` and launches a
**disposable Chromium extension profile**. It seeds deterministic 384-dimensional
vectors into real IndexedDB at 1,000 and 5,000 rows, measures 15 cache-cold searches
per operation, and measures scoped/hybrid/keyword queries, quota-aware admission, maintained
statistics, deletion and quota eviction. `--sizes=1000,5000`, `--samples=15`,
`--build=/absolute/build/path`, `--label=revision` and `--output=report.json`
select inputs and evidence. The fixtures are destructive inside that disposable
profile. Never invoke the verification hooks in a personal extension profile.

`pnpm benchmark:retrieval:quality` uses the same browser harness with packaged
MiniLM CPU WASM, real chunking/ingestion, canonical SQLite messages, edits and
deletions, application context assembly, durable receipts and replay. It makes
no external provider inference calls. The critical persistence browser suite
also verifies received provider prompts against receipts using a local fake
provider, measures streaming writes and delivery bytes, and opens a chat with
attachments larger than a runtime message before/after backup restoration.
Quality failures fail the command. CI runs the critical suite and retains its
JSON evidence on success as well as failure; one shard additionally runs the
corpus measurements. The Firefox OPFS runner runs the same local retrieval
quality, corpus and large-backup fixtures after its migration checks.

See [measured results](benchmarks/results/retrieval/RESULTS.md) for the Git
baseline, reproducible comparison procedure, raw samples and limitations.
Browser measurements are distinct from `benchmark:performance` (Node CPU) and
`benchmark:persistence` (historical sql.js plus fake-indexeddb). Neither Node
runner establishes production OPFS behavior or browser memory usage.
