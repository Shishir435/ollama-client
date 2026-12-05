# Instruction audit and ablation results

Minimal guidance won the preregistered retention rule. The historical olc queue task was replayed in three fresh sessions per arm. All nine candidates were built and tested. Claude Sonnet 5.5 implemented the candidates. Claude Opus 5.5 graded anonymized source and compiled diffs without the transcripts, arm key or probe results.

| Guidance | Replicate scores out of 10 | Median | Initial input tokens, median |
| --- | --- | --- | --- |
| A, full | 8, 9, 9 | 9 | 32,537 |
| B, domain-only | 9, 9, 8 | 9 | 23,766 |
| C, minimal | 8, 8, 8 | 8 | 5,869 |

A larger arm needed a two-point median improvement. Neither met the threshold. The root fell from 71,071 bytes to 121 bytes. The browser-agent and olc instruction supplements were removed. The Claude import still points to the same minimal root.

## What the additional text changed

The full and domain arms reproduced the reference error class name more often. Every minimal replicate implemented depth refusal but used a different error class name. All nine passed a secondary depth probe that accepted any error class while still checking the retry delay, queue depth and the absence of backend work for a refused request. The original registered scores above remain the basis for selection.

All nine sent the image route's HTTP retry header and omitted the matching JSON `error.retry_after` member. The historical probe required both fields. The task prompt named the header explicitly. Chat and image routes now share failure serialization. Integration tests check agreement between the header and JSON value. One full-guidance design also let requests bypass admission based on the presence of tool results. The existing stale-result integration tests cover the live-turn correlation that makes such a shortcut unsafe.

## Corpus access and controls

The root was explicitly injected. Additional files were available to read according to condition. Every full or domain trial opened the olc-specific instructions. Complete-path matching removed two false root attributions from nested olc paths. The root was injected and no session separately read it. No trial fetched the browser-agent internals, contributor guide, optional architecture or implementation notes, performance docs, or plans. No repository-owned skills or Cursor rules were present. Reviewer configuration was inspected in the audit and did not vary across the implementation conditions. The CLI listed its built-in plugins and slash commands identically across arms and exposed only the declared file tools to implementers. No skill was invoked, no MCP server was connected and attempted Bash calls were denied before execution.

A post-run prompt control kept the same explicit root injection and varied whether that file also existed on disk. Initial input differed by four tokens, consistent with incidental environment text. The transcript records observable tool accesses and the harness records what it injected. Provider-side system prompts were outside the captured evidence.

A pilot was discarded because the fixture still contained the historical implementation. The valid run initialized Git before reversing the patch, asserted the feature was absent, and passed both controls. The common fixture scored 3/8 on the automated probes and the historical fix scored 8/8. The fake-timer stress probe was calibrated before the valid run. This is one historical CLI task with three replicates per arm and controlled file tools. The inference is limited to this CLI task and these three guidance conditions. Browser-agent work, other harnesses and an empty root were outside the comparison.

## Rules in code

- Architecture tests guard the extension and olc import boundary, the runtime-neutral olc core, primitive ownership and the browser debugger adapter.
- A pull-request-only promotion check rejects direct same-repository release-to-main pull requests, including retargeted pull requests. Merge blocking requires the check to be configured as required on `main`.
- Coverage and lint settings, package contracts and tests replace restated workflow and schema guidance.
- The independent benchmark scorer checks the actual Wikipedia article path and verifies Google's declared search domain and exact query. Tests cover lookalike hosts and false paths.
- Existing completion and benchmark contract tests replace the CodeRabbit path prompts. The extra scorer regressions run in the existing CI scorer job.

The local output directory `artifacts/instruction-ablation/` contains the byte inventory, classified claim index, raw transcripts, specimen diffs, probe logs and report. The archived originals are under `artifacts/instruction-audit-490-run/guidance-snapshot/`. Human-facing setup instructions, historical working plans and published reference routes remain available.
