"""Render the registered scorecard and guidance access audit from the JSONL logs."""

import argparse
import json
from pathlib import Path
import re
import statistics

from run import TREATMENT


def read(path):
    return json.loads(path.read_text())


def transcript(path):
    return [json.loads(line) for line in path.read_text().splitlines()]


def result_paths(name, args, event, block):
    detail = event.get("tool_use_result")
    detail = detail if isinstance(detail, dict) else {}
    content = block.get("content", "")
    if isinstance(content, list):
        content = "\n".join(item["text"] for item in content if item.get("type") == "text")
    if name == "Grep" and args.get("output_mode") == "content":
        for line in detail.get("content", content).splitlines():
            if re.match(r"^\d+[:-]", line) and args.get("path"):
                yield args["path"]
                continue
            match = re.match(r"^(.+?\.mdx?)(?=:\d+(?::|$)|-\d+-|:)", line)
            if match:
                yield match.group(1)
    else:
        yield from detail.get("filenames", content.splitlines())


def guidance_path(cwd, path):
    resolved = (cwd / path).resolve()
    if resolved.is_relative_to(cwd):
        return resolved.relative_to(cwd).as_posix()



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
    cwd = Path(init["cwd"]).resolve()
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
            if block.get("is_error"):
                denied.add(name)
                continue
            assert name in {"Read", "Grep", "Glob", "Edit", "Write"}, name
            path = args.get("file_path", args.get("path"))
            if path:
                relative = guidance_path(cwd, path)
                assert relative is not None, path
                if name == "Read" and relative in TREATMENT:
                    files.add(relative)
            if name in {"Glob", "Grep"}:
                target = files if name == "Grep" and args.get("output_mode") == "content" else listed
                for path in result_paths(name, args, event, block):
                    relative = guidance_path(cwd, path)
                    if relative in TREATMENT:
                        target.add(relative)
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
    if sorted(key.values()) != list("AAABBBCCC"):
        parse.error("expected three replicates per arm")
    required = ("automated.json", "judge.json", "implementation.jsonl", "judge.jsonl", "injected.md")
    incomplete = [label for label in sorted(key)
                  if any(not (root / label / file).is_file() for file in required)]
    if incomplete:
        parse.error(f"incomplete samples: {', '.join(incomplete)}. See {root / 'failures.json'}.")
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
