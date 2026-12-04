# Instruction ablation

The [preregistration](preregistration.md) fixes the task groups, score and
retention threshold. The experiment uses Python 3.12+, the authenticated
Claude Code CLI, Git, pnpm and a populated repository dependency tree. It
starts separate implementation sessions in fresh checkouts and sends source
and compiled diffs to a separate model in an empty directory.

Run from the repository root with a saved copy of the original guidance:

```sh
python3 tools/instruction-audit/run.py artifacts/ablation-repeat \
  --guidance-directory artifacts/instruction-audit-490-run/guidance-snapshot
python3 -B tools/instruction-audit/report.py artifacts/ablation-repeat
```

The archive path should contain the original root instructions and treatment
files at their repository-relative paths. Keep raw session logs local. The
report joins the blinded grades to the arm key after all runs are graded.
