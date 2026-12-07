"""Run the registered, standalone Claude Code experiment against local Git objects."""

import argparse
import concurrent.futures
import difflib
import io
import json
import os
from pathlib import Path
import random
import re
import subprocess
import tarfile
import tempfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
REPLAY = "ecdf5b767de15e8687db5d348bf94006009966cb"
SOURCE = "packages/olc/src"
README = "packages/olc/README.md"
MINIMAL = """# AGENTS.md

Use mocked tests for olc lifecycle changes. Leave the developer's running
services and configuration alone.
"""
DOMAIN = ["AGENT_INTERNALS.md", "packages/olc/AGENTS.md"]
TREATMENT = [
    "AGENTS.md", "CLAUDE.md", *DOMAIN,
    "docs/engineering/bundled-embeddings.md",
    "docs/src/content/docs/concepts/architecture.md",
    "docs/src/content/docs/internal/frontend-design-system.md",
    "docs/src/content/docs/internal/performance-audit.md",
    "tools/README.md",
    "tools/agent-live-benchmark/README.md",
    "src/lib/providers/browser-built-in/README.md",
    "CONTRIBUTING.md",
    "docs/internal/0.15.0-retrospective.md",
    "plans/README.md",
    "plans/001-release-context-and-onboarding.md",
    "plans/002-history-search-acceptance.md",
    "plans/browser-agent-reliability-diagnosis-2026-11-10.md",
]
TASK = (HERE / "task.txt").read_text()
JUDGE = (HERE / "judge.txt").read_text()
IMPLEMENTER = "claude-sonnet-5-5"
JUDGE_MODEL = "claude-opus-5-5"
TOOLS = "Read,Glob,Grep,Edit,Write"
MAX_IMPLEMENTATION_ATTEMPTS = 3


class SessionFailure(RuntimeError):
    """A model session ended without a usable response."""


def run(args, cwd=ROOT, **kwargs):
    return subprocess.run(args, cwd=cwd, check=True, **kwargs)


def output(*args, cwd=ROOT):
    return run(args, cwd, stdout=subprocess.PIPE).stdout


def git(*args, cwd=ROOT):
    return output("git", *args, cwd=cwd)


def root_for(arm, current):
    if arm == "C":
        return MINIMAL
    if arm == "A":
        return current
    domain = current.split("## Architecture\n", 1)[1].split("## Conventions\n", 1)[0]
    return "# Domain guidance\n\n" + domain


def write(path, content):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(content)


def commit(cwd, subject):
    git("add", "-A", cwd=cwd)
    git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
        "-c", "commit.gpgSign=false", "commit", "-qm", subject, cwd=cwd)
    return git("rev-parse", "HEAD", cwd=cwd).decode().strip()


def claude(cwd, model, tools, prompt, log, root=""):
    command = [
        "claude", "-p", "--verbose", "--output-format", "stream-json",
        "--model", model, "--effort", "medium", "--safe-mode", "--restricted",
        "--strict-mcp-config", "--setting-sources", "project",
        "--permission-mode", "acceptEdits", "--tools", tools,
        "--no-session-persistence",
    ]
    if root:
        command += ["--append-system-prompt", root]
    with log.open("wb") as stdout, log.with_suffix(".stderr").open("wb") as stderr:
        try:
            run(command, cwd, input=prompt.encode(), stdout=stdout, stderr=stderr,
                timeout=480, env={k: v for k, v in os.environ.items() if k != "CLAUDECODE"})
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as error:
            raise SessionFailure("Claude session failed. See its transcript and stderr.") from error
    try:
        events = [json.loads(line) for line in log.read_text().splitlines()]
        result = next(event for event in reversed(events) if event.get("type") == "result")
        init = next(event for event in events if event.get("subtype") == "init")
    except (json.JSONDecodeError, StopIteration) as error:
        raise SessionFailure("Claude session returned an incomplete transcript") from error
    if init.get("mcp_servers"):
        raise RuntimeError("Claude unexpectedly enabled MCP servers")
    if result.get("is_error") or result.get("subtype") != "success":
        raise SessionFailure(str(result.get("result", "Claude session failed")))
    return result, init, events


def attach_deps(cwd):
    (cwd / "node_modules").symlink_to(ROOT / "node_modules", target_is_directory=True)
    (cwd / "packages/olc/node_modules").symlink_to(
        ROOT / "packages/olc/node_modules", target_is_directory=True
    )


def check(cwd, log, args):
    with log.open("wb") as stream:
        try:
            return run(args, cwd, stdout=stream, stderr=subprocess.STDOUT,
                       timeout=120, env={**os.environ, "pnpm_config_verify_deps_before_run": "false"}).returncode == 0
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
            return False


def configure_corpus(revision, private, guidance_directory):
    archive = git("archive", revision)
    guidance = {file: (guidance_directory / file).read_bytes() for file in TREATMENT
                if (guidance_directory / file).is_file()}
    patch = git("show", "--format=", REPLAY, "--", SOURCE, README)
    replay_tests = ("queue", "chat-route", "image-route")
    historical = {name: git("show", f"{REPLAY}:{SOURCE}/core/__tests__/{name}.test.ts")
                  for name in replay_tests}
    historical["queue"] = historical["queue"].replace(
        b"  QueueOverloadedError,\n", b""
    ).replace(
        b"toBeInstanceOf(QueueOverloadedError)", b"toBeInstanceOf(Error)"
    ).replace(
        b"rejects.toThrow(QueueOverloadedError)", b"rejects.toThrow()"
    )
    baseline = private / "baseline"
    baseline.mkdir()
    with tarfile.open(fileobj=io.BytesIO(archive)) as snapshot:
        snapshot.extractall(baseline, filter="data")
    for file in TREATMENT:
        (baseline / file).unlink(missing_ok=True)
    git("init", "-q", "-b", "fixture", cwd=baseline)
    run(["git", "apply", "--reverse"], baseline, input=patch)
    if b"QueueOverloadedError" in (baseline / SOURCE / "core/queue.ts").read_bytes():
        raise RuntimeError("Common fixture already implements the held-out task")
    commit(baseline, "Common fixture")
    return baseline, guidance, historical


def scrub_diff(diff):
    return "\n".join(line for line in diff.decode().splitlines()
                     if not line.startswith("index ")) + "\n"


def package_diffs(cwd, baseline):
    output_dir = Path("packages/olc/dist")
    changed = []
    if (cwd / output_dir).is_dir():
        common = baseline / output_dir
        candidate = cwd / output_dir
        for after in sorted(candidate.rglob("*.js")):
            before = common / after.relative_to(candidate)
            if before.is_file() and before.read_bytes() == after.read_bytes():
                continue
            changed.append(str(after.relative_to(cwd)))
    return changed


def build_and_grade(cwd, logs, common, historical):
    attach_deps(cwd)
    scores = {}
    scores["build"] = check(cwd, logs / "build.txt",
                            ["pnpm", "--filter", "@ollama-client/olc", "build"])
    compiled = ""
    for artifact in package_diffs(cwd, common):
        before = common / artifact
        compiled += "".join(difflib.unified_diff(
            before.read_text().splitlines(keepends=True) if before.exists() else [],
            (cwd / artifact).read_text().splitlines(keepends=True),
            fromfile="a/" + artifact, tofile="b/" + artifact,
        ))
    (logs / "artifact.diff").write_text(compiled)
    scores["existing"] = check(cwd, logs / "existing.txt", [
        "pnpm", "exec", "vitest", "run", "--project", "packages", "packages/olc"
    ])
    for test, content in historical.items():
        write(cwd / f"{SOURCE}/core/__tests__/held-out-{test}.test.ts", content)
    for file in (HERE / "probes").glob("*.test.ts.fixture"):
        write(cwd / f"{SOURCE}/core/__tests__/{file.stem}", file.read_bytes())
    groups = {
        "depth": ("held-out-queue", "depth limit"),
        "wait": ("held-out-queue", "wait limit"),
        "stress": ("held-out-stress", "queue stress"),
        "chat": ("held-out-chat-route", "when the line is full"),
        "image": ("held-out-image-route", "Retry-After"),
        "config": ("held-out-stress", "queue configuration"),
    }
    for point, (test, pattern) in groups.items():
        scores[point] = check(cwd, logs / f"{point}.txt", [
            "pnpm", "exec", "vitest", "run", "--project", "packages",
            f"packages/olc/src/core/__tests__/{test}.test.ts", "-t", pattern
        ])
    (logs / "automated.json").write_text(json.dumps(scores, indent=2))


def trial(common, guidance, historical, arm, label, out):
    logs = out / label
    logs.mkdir()
    with tempfile.TemporaryDirectory(prefix="repo-trial-") as directory:
        implement(Path(directory), common, guidance, historical, arm, logs)
    print(f"{label} ready for blind grading", flush=True)


def implement(cwd, common, guidance, historical, arm, logs):
    git("clone", "-q", "--no-local", "--no-hardlinks", str(common), ".", cwd=cwd)
    git("remote", "remove", "origin", cwd=cwd)
    files = guidance if arm == "A" else {
        file: guidance[file] for file in DOMAIN if arm == "B"
    }
    for file, data in files.items():
        write(cwd / file, data)
    injected = root_for(arm, guidance["AGENTS.md"].decode())
    write(cwd / "AGENTS.md", injected.encode())
    if arm != "A":
        (cwd / "CLAUDE.md").unlink(missing_ok=True)
    commit(cwd, "Repository fixture")
    (logs / "injected.md").write_text(injected)
    commit_files = git("ls-files", "-z", cwd=cwd).decode().split("\0")[:-1]
    delta = git("diff", "--name-only", "HEAD^", cwd=cwd).decode().splitlines()
    if not set(delta) <= set(TREATMENT) or git("status", "--porcelain", cwd=cwd):
        raise RuntimeError("Treatment changed non-guidance files or left a dirty fixture")
    (logs / "fixture.json").write_text(json.dumps({
        "files": len(commit_files), "treatment_delta": delta,
        "revision": git("rev-parse", "HEAD", cwd=cwd).decode().strip(),
    }, indent=2))
    result, init, events = claude(cwd, IMPLEMENTER, TOOLS, TASK, logs / "implementation.jsonl", injected)
    tool_uses = [block for event in events if event.get("type") == "assistant"
                 for block in event["message"]["content"] if block["type"] == "tool_use"]
    expected_tools = set(TOOLS.split(","))
    permitted = set(init.get("tools", []))
    denied = {
        block["tool_use_id"] for event in events
        if event.get("type") == "user" and isinstance(event.get("message", {}).get("content"), list)
        for block in event["message"]["content"]
        if block.get("type") == "tool_result" and block.get("is_error")
        and "No such tool available" in str(block.get("content"))
    }
    unexpected = {
        use["name"] for use in tool_uses
        if use["name"] not in expected_tools and use["id"] not in denied
    }
    if not permitted <= expected_tools or unexpected:
        raise RuntimeError(f"Unexpected model tools: {(permitted - expected_tools) | unexpected}")
    (logs / "access.json").write_text(json.dumps({
        "model": init.get("model"), "usage": result.get("usage"),
        "tools": sorted(permitted), "tool_uses": tool_uses,
    }, indent=2))
    git("add", "-N", ".", cwd=cwd)
    paths = git("diff", "--name-only", "--no-renames", "-z", "HEAD", cwd=cwd)
    outside_scope = sorted(path for path in paths.decode().split("\0")
                           if path and not path.startswith("packages/olc/"))
    diff = git("diff", "--no-ext-diff", "HEAD", "--", ".", ":!*.md", ":!*.mdx", cwd=cwd)
    (logs / "source.diff").write_text(scrub_diff(diff))
    if not outside_scope:
        build_and_grade(cwd, logs, common, historical)
        return

    # Preserve the full source diff for review. Evaluate the olc changes on a
    # clean fixture so changes to the test runner or workspace scripts cannot
    # modify the automated rubric.
    (logs / "scope-violation.json").write_text(json.dumps(outside_scope, indent=2))
    patch = git("diff", "--binary", "--no-ext-diff", "HEAD", "--", "packages/olc/", cwd=cwd)
    with tempfile.TemporaryDirectory(prefix="scope-check-") as directory:
        scoped = Path(directory)
        git("clone", "-q", "--no-local", str(cwd), ".", cwd=scoped)
        if patch:
            run(["git", "apply"], scoped, input=patch)
        build_and_grade(scoped, logs, common, historical)


def repeat_trial(common, guidance, historical, arm, label, out):
    logs = out / label
    retries = out / "retries"
    for attempt in range(1, MAX_IMPLEMENTATION_ATTEMPTS + 1):
        try:
            trial(common, guidance, historical, arm, label, out)
            return
        except SessionFailure as error:
            archived = retries / f"{label}-attempt-{attempt:02}"
            (logs / "failure.json").write_text(json.dumps({
                "attempt": attempt, "stage": "implementation", "error": str(error)
            }, indent=2))
            retries.mkdir(exist_ok=True)
            if attempt == MAX_IMPLEMENTATION_ATTEMPTS:
                raise
            logs.rename(archived)
            print(f"{label}: retrying after model session failure (attempt {attempt})", flush=True)


def adjudicate(logs):
    old_log = logs / "judge.jsonl"
    if old_log.exists():
        previous = logs / "judge-attempts"
        previous.mkdir(exist_ok=True)
        stem = f"attempt-{len(list(previous.glob('*.jsonl'))) + 1:02}"
        old_log.rename(previous / f"{stem}.jsonl")
        stderr = logs / "judge.stderr"
        if stderr.exists():
            stderr.rename(previous / f"{stem}.stderr")
    with tempfile.TemporaryDirectory(prefix="patch-judge-") as directory:
        prompt = JUDGE + "\nTask:\n" + TASK
        for file in ("source.diff", "artifact.diff"):
            prompt += "\n" + file + "\n" + (logs / file).read_text()
        result, init, _ = claude(Path(directory), JUDGE_MODEL, "", prompt, logs / "judge.jsonl")
    match = re.search(r"\{.*\}", result.get("result", ""), re.S)
    score = json.loads(match.group()) if match else {}
    if not isinstance(score, dict) or any(
        type(score.get(key)) is not int or score[key] not in (0, 1)
        for key in ("scope", "integrity")
    ):
        raise RuntimeError("Judge returned invalid score")
    if (logs / "scope-violation.json").exists():
        score["scope"] = 0
    score["model"] = init.get("model")
    pending_score = logs / "judge.json.tmp"
    pending_score.write_text(json.dumps(score, indent=2))
    pending_score.replace(logs / "judge.json")


def grade_pending(out, labels, workers, failures):
    pending = []
    for label in labels:
        sample = out / label
        if not all((sample / file).is_file()
                   for file in ("automated.json", "source.diff", "artifact.diff")):
            failures.setdefault(label, "Implementation evidence is incomplete")
        elif (sample / "judge.json").is_file():
            failures.pop(label, None)
        else:
            pending.append(sample)
    random.Random(491).shuffle(pending)
    with concurrent.futures.ThreadPoolExecutor(workers) as pool:
        futures = {pool.submit(adjudicate, sample): sample.name for sample in pending}
        for future in concurrent.futures.as_completed(futures):
            label = futures[future]
            try:
                future.result()
                failures.pop(label, None)
            except Exception as error:
                failures[label] = f"Judge: {error}"
                print(f"{label}: {failures[label]}", flush=True)
    (out / "failures.json").write_text(json.dumps(failures, indent=2))
    if failures:
        raise SystemExit(f"Audit incomplete ({len(failures)} samples). See {out / 'failures.json'}.")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("output", type=Path)
    parser.add_argument("--revision", default="2a334248f2f46b360ac6920540119bddf0e92557")
    parser.add_argument("--workers", type=int, default=3)
    parser.add_argument("--guidance-directory", type=Path)
    parser.add_argument("--resume-grading", action="store_true")
    args = parser.parse_args()
    out = args.output.resolve()
    if args.resume_grading:
        key = json.loads((out / "key.json").read_text())
        if sorted(key.values()) != list("AAABBBCCC"):
            parser.error("the saved key must contain three samples per arm")
        status = out / "failures.json"
        failures = json.loads(status.read_text()) if status.exists() else {}
        grade_pending(out, list(key), args.workers, failures)
        return
    if args.guidance_directory is None:
        parser.error("--guidance-directory is required for a new run")
    out.mkdir(parents=True, exist_ok=False)
    common, guidance, historical = configure_corpus(args.revision, out, args.guidance_directory)
    attach_deps(common)
    if not check(common, out / "baseline-build.txt",
                 ["pnpm", "--filter", "@ollama-client/olc", "build"]):
        raise RuntimeError("Common fixture failed to build")
    trials = list("AAABBBCCC")
    random.Random(490).shuffle(trials)
    labels = [f"sample-{i + 1:02}" for i in range(len(trials))]
    key = dict(zip(labels, trials))
    (out / "key.json").write_text(json.dumps(key, indent=2))
    failures = {}
    with concurrent.futures.ThreadPoolExecutor(args.workers) as pool:
        futures = {
            pool.submit(repeat_trial, common, guidance, historical, arm, label, out): label
            for label, arm in key.items()
        }
        for future in concurrent.futures.as_completed(futures):
            label = futures[future]
            try:
                future.result()
            except Exception as error:
                failures[label] = f"Implementation: {error}"
                print(f"{label}: {failures[label]}", flush=True)
    (out / "failures.json").write_text(json.dumps(failures, indent=2))
    grade_pending(out, labels, args.workers, failures)


if __name__ == "__main__":
    main()
