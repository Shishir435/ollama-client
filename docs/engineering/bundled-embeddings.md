# Bundled embedding validation

Build the extension with `pnpm build` and `pnpm build:firefox`. A populated model cache allows repeat packaging without another download. Asset versions and checksums are in `tools/generate/prepare-bundled-embeddings.ts`.

Use `pnpm exec tsx tools/verify/verify-bundled-embeddings.ts` for Chromium and `pnpm exec tsx tools/verify/verify-firefox-bundled-embeddings.ts` for Firefox. The runners use disposable browser profiles. The Chromium runner blocks network access and records offline migration and inference results under `artifacts/bundled-embeddings/`. The Firefox runner expects a macOS host with writable `/private/tmp` and geckodriver. Set `FIREFOX_BIN` to use a different Firefox binary.

## Historical validation on the 0.14.0 release worktree

- Chrome 148: offline ingestion and semantic search passed; migration resumed across a page reload; no observed CSP violations. First embedding including owner RPC and model startup took about 0.22–0.35 seconds on this Mac (disk cache was not flushed).
- Chrome ZIP: 23.36 MB; Firefox ZIP: 24.21 MB. Model/runtime assets add roughly 20 MB compressed. Actual size gates were updated; content-script budgets were not relaxed.
- The full Vitest suite passed; type checking, localization generation and documentation build passed.
- Firefox MV2 builds and packages successfully. Runtime verification remains unconfirmed on this host: system Firefox 155 exits with “Could not find profile folder” before installing the extension, even with an explicit existing disposable profile; the cached automation Firefox times out connecting Marionette. These are browser startup failures, not evidence about ONNX compatibility.
