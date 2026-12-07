import contextlib
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import report
import run


class AuditTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)

    def test_session_failure_retries_in_a_new_checkout_and_archives_logs(self):
        seen = []

        def implement(cwd, common, guidance, historical, arm, logs):
            seen.append((cwd, arm))
            (logs / "implementation.jsonl").write_text(str(len(seen)))
            if len(seen) == 1:
                raise run.SessionFailure("provider unavailable")

        with patch.object(run, "implement", implement), contextlib.redirect_stdout(io.StringIO()):
            run.repeat_trial(None, None, None, "B", "sample-01", self.root)
        self.assertEqual([arm for _, arm in seen], ["B", "B"])
        self.assertNotEqual(seen[0][0], seen[1][0])
        self.assertTrue(all(not cwd.exists() for cwd, _ in seen))
        prior = self.root / "retries/sample-01-attempt-01"
        self.assertEqual((prior / "implementation.jsonl").read_text(), "1")
        self.assertEqual(json.loads((prior / "failure.json").read_text())["attempt"], 1)
        self.assertEqual((self.root / "sample-01/implementation.jsonl").read_text(), "2")

    def test_retry_limit_keeps_last_failure(self):
        with patch.object(run, "implement", side_effect=run.SessionFailure("offline")) as model:
            with contextlib.redirect_stdout(io.StringIO()), self.assertRaises(run.SessionFailure):
                run.repeat_trial(None, None, None, "C", "sample-01", self.root)
        self.assertEqual(model.call_count, run.MAX_IMPLEMENTATION_ATTEMPTS)
        final = self.root / "sample-01/failure.json"
        self.assertEqual(json.loads(final.read_text())["attempt"], run.MAX_IMPLEMENTATION_ATTEMPTS)

    def test_scope_violation_is_graded_on_clean_workspace(self):
        common = self.root / "common"
        common.mkdir()
        run.git("init", "-q", "-b", "fixture", cwd=common)
        run.write(common / "package.json", b"workspace")
        run.write(common / "packages/olc/input.ts", b"before")
        run.commit(common, "Common fixture")

        def model(cwd, *_):
            run.write(cwd / "package.json", b"changed workspace")
            run.write(cwd / "packages/olc/input.ts", b"after")
            return {}, {}, []

        def checks(cwd, *_):
            self.assertEqual((cwd / "package.json").read_bytes(), b"workspace")
            self.assertEqual((cwd / "packages/olc/input.ts").read_bytes(), b"after")

        with patch.object(run, "claude", model), patch.object(run, "build_and_grade", checks):
            run.trial(common, {"AGENTS.md": b""}, {}, "C", "sample-01", self.root)
        logs = self.root / "sample-01"
        self.assertEqual(json.loads((logs / "scope-violation.json").read_text()), ["package.json"])
        self.assertIn("+changed workspace", (logs / "source.diff").read_text())

    def test_judge_failure_can_resume_from_saved_diffs(self):
        sample = self.root / "sample-01"
        sample.mkdir()
        for file in ("automated.json", "source.diff", "artifact.diff", "scope-violation.json"):
            (sample / file).write_text("{}")
        init = {"model": "judge"}

        def model(cwd, model, tools, prompt, log):
            log.write_text("transcript")
            if not (sample / "judge-attempts").exists():
                return {"result": "No JSON"}, init, []
            return {"result": '{"scope": 1, "integrity": 1}'}, init, []

        failures = {}
        with patch.object(run, "claude", model), contextlib.redirect_stdout(io.StringIO()):
            with self.assertRaises(SystemExit):
                run.grade_pending(self.root, [sample.name], 1, failures)
            self.assertIn(sample.name, json.loads((self.root / "failures.json").read_text()))
            run.grade_pending(self.root, [sample.name], 1, failures)
        self.assertEqual(json.loads((self.root / "failures.json").read_text()), {})
        self.assertEqual(json.loads((sample / "judge.json").read_text())["scope"], 0)
        self.assertTrue((sample / "judge-attempts/attempt-01.jsonl").is_file())

    def test_resume_clears_saved_failure_for_an_already_judged_sample(self):
        sample = self.root / "sample-01"
        sample.mkdir()
        for file in ("automated.json", "source.diff", "artifact.diff", "judge.json"):
            (sample / file).write_text("{}")
        failures = {"sample-01": "Judge: session unavailable"}
        with patch.object(run, "adjudicate") as judge:
            run.grade_pending(self.root, [sample.name], 1, failures)
        judge.assert_not_called()
        self.assertEqual(json.loads((self.root / "failures.json").read_text()), {})

    def test_incomplete_implementation_exits_without_judging(self):
        with patch.object(run, "adjudicate") as judge, self.assertRaises(SystemExit):
            run.grade_pending(self.root, ["sample-01"], 1, {})
        judge.assert_not_called()

    def test_nested_doc_does_not_count_as_root_access(self):
        cwd = self.root.resolve()
        block = {"content": "packages/olc/AGENTS.md:3: see AGENTS.md"}
        paths = report.result_paths("Grep", {"output_mode": "content"}, {}, block)
        self.assertEqual([report.guidance_path(cwd, p) for p in paths], ["packages/olc/AGENTS.md"])
        event = {"tool_use_result": {"filenames": [str(cwd / "packages/olc/AGENTS.md")]}}
        paths = report.result_paths("Glob", {}, event, {})
        self.assertEqual([report.guidance_path(cwd, p) for p in paths], ["packages/olc/AGENTS.md"])
        paths = report.result_paths("Grep", {"output_mode": "content", "path": "AGENTS.md"},
                                    {}, {"content": "3:Use mocked tests."})
        self.assertEqual(list(paths), ["AGENTS.md"])


if __name__ == "__main__":
    unittest.main()
