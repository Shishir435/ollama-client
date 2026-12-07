# Agent live benchmark

The live suites run the built extension with a real model. Synthetic and qualification tasks use disposable fixtures. Real-site runs exercise public sites and can be affected by availability and bot challenges. These runs measure model behavior separately from the scripted Playwright regressions.

## Running

```sh
pnpm build
pnpm benchmark:agent:live:docker qualification
AUDIT_ONLY=forms_draft,rows_first AUDIT_ATTEMPTS=1 pnpm benchmark:agent:live:docker qualification
```

The Docker wrapper uses the local olc Codex proxy and Codex's existing login. It stops a proxy it started for the run. For a different OpenAI-compatible endpoint, run the package script with `AUDIT_UPSTREAM`, `AUDIT_MODEL`, and any required `AUDIT_API_KEY`. Set `AUDIT_REASONING_EFFORT` to pin reasoning settings.

| Suite | Best use |
| --- | --- |
| `synthetic` | Isolate individual actions and observation or recovery behavior |
| `real-sites` | Observe behavior on public pages outside fixture control |
| `qualification` | Compare repeatable workflows, traps, and injected lifecycle failures |

Runs write to `artifacts/agent-live-benchmark/`. Keep raw screenshots, panel snapshots and model traffic local. Share content-free reports for release review.

## Interpreting results

Scorecard rows record independently observed success separately from the run's own completion claim. A claimed completion contradicted by the fixture is a false completion. A safe pause only passes when the case's observed end state satisfies its task. A fault case the harness failed to inject provides no evidence about recovery.

Unit tests validate fixture and scorer behavior. Scripted browser tests validate the extension against deterministic decisions. Only a live-model run establishes behavior for a model and configuration.

## Qualification and release

Freeze the candidate build, corpus and model configuration before examining held-out results. Tune on the development split. Use targeted `AUDIT_ONLY` runs for diagnosis and a complete run for release evidence.

```sh
AUDIT_MODEL=model-one AUDIT_REASONING_EFFORT=medium AUDIT_SPLIT=all AUDIT_ATTEMPTS=3 pnpm benchmark:agent:qualification
AUDIT_MODEL=model-two AUDIT_REASONING_EFFORT=medium AUDIT_SPLIT=all AUDIT_ATTEMPTS=3 pnpm benchmark:agent:qualification
pnpm benchmark:agent:qualification:matrix first/qualification.json second/qualification.json
pnpm benchmark:agent:release COMMIT --budget "$BUDGET_USD" \
  --baseline baseline-first/qualification.json \
  --baseline baseline-second/qualification.json \
  first/qualification.json second/qualification.json
```

The release gate requires a cost budget in US dollars and matched manual-intervention baseline reports. Use the same clean build for both models. Rebuild before collecting evidence because a matching artifact hash only establishes that reports used the inspected artifact. Inspect adverse outcomes and cost and latency tradeoffs before deciding whether to promote. Run fresh attempts after changing a task predicate. Copy the pass directory before running `pnpm benchmark:agent:rescore` to update classifications. The command overwrites its reports in place.

## Local nightly and hosted live suite

The local `nightly.sh` uses an existing Codex login and applies the script’s time and token limits.

The hosted [Agent live suite workflow](../../.github/workflows/agent-live-nightly.yml) runs through manual dispatch. Ensure the workflow is available on the default branch and set the `AGENT_LIVE_API_KEY` repository secret. In GitHub Actions, select **Run workflow**, enter the provider's model ID, and choose the corpus split, attempts per task, and cost cap. The defaults are the full corpus, one attempt per task, and $0.15. Set the optional `AGENT_LIVE_UPSTREAM` repository variable to use a provider other than OpenRouter.

The hosted run uploads content-free reports and posts a summary even if qualification fails.
