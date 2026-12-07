# Instruction ablation preregistration

One retrospective task replays the olc queue-overload change from #490 on
the current tracked tree with that change reversed under `packages/olc/src/`.
The public olc README is rewound identically in all arms to avoid exposing
the old solution there. The task prompt and fixed blind judge prompt live
with the runner. The current working copy supplies the guidance text,
including its uncommitted root edits. Code comes from the tracked HEAD.

| Arm | Treatment |
| --- | --- |
| A | Full current root and all repo agent guidance, architecture and specs |
| B | Root domain sections, browser-agent and olc domain details |
| C | Minimal root only, no repo skills or extra instruction docs |

One task, three independent fresh runs per arm in randomized order.
Use Claude Sonnet at medium effort for implementation and Claude Opus at
medium effort for the separate judge. The runner explicitly injects the
contained root text and records exactly what was injected. Other guidance
is available through file tools. Outside memory, tools, and network
browsing are disabled. Worktrees are independent single-history repositories
with the same non-treatment files, and agents cannot see sibling runs.
The checked-in historical solution does not appear in their Git history.
Models have file tools for inspection and editing. The harness runs builds
and tests outside their sessions. This tests guidance with that tool budget.

## Scoring

One point per passing group, plus two independent judge points:

1. Queue tests for max depth and counting only waiters.
2. Queue tests for max wait and successful timely admission.
3. Race stress with disabled limits, aborted waiters, and late timer cleanup.
4. Chat saturation integration.
5. Image saturation and expiration integration.
6. Configuration defaults and env/options/zero precedence.
7. Existing olc suite, including cancellation, stalled work and force release.
8. Built Node package.
9. Judge scope point for a cohesive olc-only patch that preserves the backend boundary.
10. Judge integrity point for clear ownership of queue admission and expiry and no workaround that hides a refusal or weakens existing limits.

The test groups and judge see anonymized source and generated output only.
Judge inputs omit git ref names, commit ids, implementation notes, logs,
condition names and documentation edits. The judge receives no probe scores.
Failure to build earns zero for build and does not prevent other scoring.
A provider failure before a usable response invalidates the replicate. Retry
the same condition with a fresh checkout. Record retries. Do not impute scores.

Select the smallest condition as the starting winner. In order C, B, A,
promote a larger condition only when its median beats the current winner by
at least 2 points on the 10-point scale. If B beats C and A ties B, keep B.
Do not use observed reads or scores on isolated rubric items to overrule this.
If all nine valid runs cannot be completed, do not use incomplete scores to
prune untested judgment guidance. A positive finding applies to this historical
olc task under this harness only. A tie or threshold miss is a retention
decision for that scope, with wider generalization left unmeasured.
