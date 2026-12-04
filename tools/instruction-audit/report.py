"""Render the registered scorecard and guidance access audit from the JSONL logs."""

import argparse
import json
from pathlib import Path
import statistics

from run import TREATMENT


def read(path):
    return json.loads(path.read_text())


def transcript(path):
    return [json.loads(line) for line in path.read_text().splitlines()]


def accesses(sample):
    events = transcript(sample / "implementation.jsonl")
    init = next(event for event in events if event.get("subtype") == "init")
    assert not init.get("mcp_servers")
    assert all(plugin.get("path") == "builtin" for plugin in init.get("plugins", []))
    tools = {block["id"]: block for event in events if event["type"] == "assistant"
             for block in event["message"]["content"] if block["type"] == "tool_use"}
    files = set()
    listed = set()
    denied = set()
    cwd = Path(init["cwd"])
    for event in events:
        message = event.get("message", {})
        blocks = message.get("content")
        if event["type"] != "user" or not isinstance(blocks, list):
            continue
        for block in blocks:
            tool = tools.get(block.get("tool_use_id"))
            if not tool:
                continue
            args = tool["input"]
            name = tool["name"]
            result = str(block.get("content", ""))
            if block.get("is_error"):
                denied.add(name)
                continue
            assert name in {"Read", "Grep", "Glob", "Edit", "Write"}, name
            path = args.get("file_path", args.get("path"))
            if path:
                resolved = (cwd / path).resolve()
                assert resolved.is_relative_to(cwd.resolve()), path
                relative = resolved.relative_to(cwd.resolve()).as_posix()
                if name == "Read" and relative in TREATMENT:
                    files.add(relative)
            if name in {"Glob", "Grep"}:
                for doc in TREATMENT:
                    # A filename-only result exposes a path without its contents.
                    if doc not in result:
                        continue
                    if name == "Grep" and args.get("output_mode") == "content":
                        files.add(doc)
                    else:
                        listed.add(doc)
    final = next(event for event in reversed(events) if event["type"] == "result")
    usage = final["usage"]
    first = next(event["message"]["usage"] for event in events if event["type"] == "assistant")
    input_fields = ("input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens")
    first_tokens = sum(first.get(field, 0) for field in input_fields)
    input_tokens = sum(usage.get(field, 0) for field in input_fields)
    return files, listed, denied, init["model"], first_tokens, input_tokens


def main():
    parse = argparse.ArgumentParser()
    parse.add_argument("results", type=Path)
    args = parse.parse_args()
    root = args.results
    key = read(root / "key.json")
    assert sorted(key.values()) == list("AAABBBCCC")
    metrics = ("build", "existing", "depth", "wait", "stress", "chat", "image", "config")
    totals = {arm: [] for arm in "ABC"}
    context = {arm: [] for arm in "ABC"}
    first_context = {arm: [] for arm in "ABC"}
    denied_tools = set()
    reads, listings = set(), set()
    print("| Sample | Arm | Automatic /8 | Judge /2 | Total /10 | Injected bytes | Initial input tokens | All input tokens | File reads of guidance |")
    print("|---|---|---:|---:|---:|---:|---:|---:|---|")
    for label, arm in sorted(key.items()):
        sample = root / label
        tests = read(sample / "automated.json")
        judge = read(sample / "judge.json")
        files, listed, denied, model, first, tokens = accesses(sample)
        review = transcript(sample / "judge.jsonl")
        judge_init = next(event for event in review if event.get("subtype") == "init")
        assert judge_init["model"] != model and not judge_init.get("tools")
        assert all(metric in tests for metric in metrics)
        automated = sum(tests[metric] for metric in metrics)
        review_score = judge["scope"] + judge["integrity"]
        score = automated + review_score
        totals[arm].append(score)
        context[arm].append(tokens)
        first_context[arm].append(first)
        denied_tools.update(denied)
        reads.update(files)
        listings.update(listed)
        print(f"| {label} | {arm} | {automated} | {review_score} | {score} | "
              f"{(sample / 'injected.md').stat().st_size} | {first} | {tokens} | "
              f"{', '.join(sorted(files)) or 'None'} |")
    print()
    median = {arm: statistics.median(scores) for arm, scores in totals.items()}
    winner = "C"
    for candidate in ("B", "A"):
        if median[candidate] >= median[winner] + 2:
            winner = candidate
    print(f"Medians {median}. Winner {winner}.")
    print(f"Median initial input tokens { {arm: statistics.median(values) for arm, values in first_context.items()} }.")
    print(f"Median API input tokens, including cached reads { {arm: statistics.median(values) for arm, values in context.items()} }.")
    print()
    print("Guidance without a content read. The root was injected in each condition.")
    for file in sorted(set(TREATMENT) - reads - {"AGENTS.md"}):
        print(f"- `{file}`" + (" (path listed)" if file in listings else ""))
    print()
    print("Denied or failed tool calls: " + (", ".join(sorted(denied_tools)) or "none") + ".")


if __name__ == "__main__":
    main()
