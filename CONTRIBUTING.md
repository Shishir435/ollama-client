# Contributing

## Local setup

Use the Node and pnpm versions declared in `package.json`. Run `pnpm install`, then `pnpm dev` for Chromium or `pnpm dev:firefox` for Firefox. Load the unpacked build from the path WXT reports. The [provider setup guide](https://www.ollamaclient.in/guides/provider-setup/) covers connecting a model for manual validation.

## Verification

Run `pnpm verify` for local checks. The [tooling guide](tools/README.md) covers browser runners, benchmarks and clean-checkout verification. The [architecture guide](docs/src/content/docs/concepts/architecture.md) describes how the extension surfaces fit together.

## Pull requests

Use the PR template and describe how you reproduced and verified the change. For UI changes, include screenshots or a recording. Call out changes to chat-history persistence, content scripts, background dispatch and manifest permissions. Release branches pass through `preview` for validation before promotion to `main`. Repository administrators must require the `Release promotion through preview` check on `main` for GitHub to block a merge on this result.

Explain new network destinations and permissions in the PR and account for existing user data when changing persistence. For retrieval tuning, report the dataset and observed quality, latency or memory tradeoffs.

For setup help and bug reports, search existing issues and include your browser, provider and reproduction steps.
