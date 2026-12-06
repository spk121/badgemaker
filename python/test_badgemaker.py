"""Tests for badgemaker.py. Run with: python -m unittest discover -s python

The fixture tests read tests/fixtures/cases.json, the same file the JavaScript
tests use, so both implementations must produce byte-identical SVGs.
"""

import base64
import io
import json
import os
import re
import sys
import tempfile
import unittest
from contextlib import redirect_stderr
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import badgemaker  # noqa: E402

FIXTURES = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "tests", "fixtures")


def read(path):
    with open(path, encoding="utf-8", newline="") as f:
        return f.read()


def render(case):
    if case["type"] == "badge":
        return badgemaker.make_badge(case["status"], label=case.get("label", ""), color=case.get("color"))
    text = read(os.path.join(FIXTURES, case["textFile"])) if "textFile" in case else case["text"]
    shown = badgemaker.excerpt(text, case.get("startPattern", ""), case.get("maxLines", 0), case.get("startMatch", "last"))
    fallback = case.get("noMatchText") or case.get("missingText") or "No output"
    return badgemaker.make_text_panel(fallback if shown is None else shown, max_columns=case.get("maxColumns", 200))


class FixtureTests(unittest.TestCase):
    def test_fixtures_match_javascript_output(self):
        with open(os.path.join(FIXTURES, "cases.json"), encoding="utf-8") as f:
            cases = json.load(f)
        self.assertGreater(len(cases), 0)
        for case in cases:
            with self.subTest(case["name"]):
                self.assertEqual(render(case), read(os.path.join(FIXTURES, case["name"] + ".svg")))


class SvgTests(unittest.TestCase):
    def test_colors(self):
        self.assertEqual(badgemaker.resolve_color("success"), "#2ea043")
        self.assertEqual(badgemaker.resolve_color(" Failure "), "#cf222e")
        self.assertEqual(badgemaker.resolve_color("whatever"), "#0969da")
        self.assertEqual(badgemaker.resolve_color("failure", "blue"), "blue")
        self.assertEqual(badgemaker.resolve_color("warning"), "#6b4f00")
        self.assertEqual(badgemaker.resolve_color("unstable"), "#6b4f00")
        for bad in ['red" onload="alert(1)', "url(#evil)"]:
            with self.assertRaises(ValueError):
                badgemaker.resolve_color("x", bad)

    def test_empty_status(self):
        with self.assertRaises(ValueError):
            badgemaker.make_badge("", label="x")

    def test_excerpt(self):
        self.assertEqual(badgemaker.excerpt("a\nb\nc", "b"), "b\nc")
        self.assertIsNone(badgemaker.excerpt("a\nb\nc", "z"))
        self.assertEqual(badgemaker.excerpt("a\nb\nc", max_lines=2), "a\nb")
        self.assertEqual(badgemaker.excerpt("T 1\nx\nT 2\ny", "^T"), "T 2\ny")
        self.assertEqual(badgemaker.excerpt("T 1\nx\nT 2\ny", "^T", 2, "first"), "T 1\nx")
        self.assertEqual(badgemaker.excerpt("a\0b\nc"), "ab\nc")
        with self.assertRaises(ValueError):
            badgemaker.excerpt("x", start_match="middle")

    def test_giant_line_is_clipped(self):
        svg = badgemaker.make_text_panel("x" * 1000000)
        self.assertLess(len(svg), 2000)
        self.assertIn('width="1616"', svg)
        self.assertIn("\u2026</tspan>", svg)
        self.assertIn('width="2416"', badgemaker.make_text_panel("x" * 300, max_columns=0))

    def test_no_control_characters(self):
        svg = badgemaker.make_text_panel("a\u0001b\u001bc")
        self.assertIsNone(re.search("[\u0000-\u0008\u000b\u000c\u000e-\u001f]", svg))


class FakeGitHub:
    """In-memory fake of the REST endpoints the client uses."""

    def __init__(self, branches=None, conflicts=0, ref_failure=None, race_on_ref=False):
        self.state = {b: dict(files) for b, files in (branches or {}).items()}
        self.conflicts = conflicts
        self.ref_failure = ref_failure
        self.race_on_ref = race_on_ref
        self.calls = []
        self.last_tree = None

    @staticmethod
    def sha(s):
        return "sha-" + s.encode().hex()[:12]

    def __call__(self, client, method, route, body=None):
        path_part, _, query = route.partition("?")
        self.calls.append("%s %s" % (method, path_part))
        m = re.match(r"^/repos/o/r/contents/(.+)$", path_part)
        if m:
            from urllib.parse import parse_qs, unquote

            path = "/".join(unquote(s) for s in m.group(1).split("/"))
            if method == "GET":
                files = self.state.get(parse_qs(query)["ref"][0])
                if files is None or path not in files:
                    return 404, {"message": "Not Found"}
                c = files[path]
                b64 = base64.b64encode(c.encode()).decode()
                b64 = "\n".join(b64[i:i + 60] for i in range(0, len(b64), 60))
                return 200, {"sha": self.sha(c), "content": b64}
            if method == "PUT":
                files = self.state.get(body["branch"])
                if files is None:
                    return 404, {"message": "Branch not found"}
                if self.conflicts > 0:
                    self.conflicts -= 1
                    return 409, {"message": "conflict"}
                existed = path in files
                if existed and body.get("sha") != self.sha(files[path]):
                    return 409, {"message": "sha mismatch"}
                files[path] = base64.b64decode(body["content"]).decode()
                return (200 if existed else 201), {}
        m = re.match(r"^/repos/o/r/branches/(.+)$", path_part)
        if m:
            return (200, {}) if m.group(1) in self.state else (404, {"message": "Branch not found"})
        if path_part == "/repos/o/r/git/trees":
            self.last_tree = body["tree"]
            return 201, {"sha": "tree1"}
        if path_part == "/repos/o/r/git/commits":
            assert body["parents"] == []
            return 201, {"sha": "commit1"}
        if path_part == "/repos/o/r/git/refs":
            b = body["ref"][len("refs/heads/"):]
            if self.ref_failure:
                return 422, {"message": self.ref_failure}
            if b in self.state:
                return 422, {"message": "Reference already exists"}
            if self.race_on_ref:
                self.state[b] = {}
                return 422, {"message": "Reference already exists"}
            self.state[b] = {t["path"]: t["content"] for t in self.last_tree}
            return 201, {}
        raise AssertionError("unexpected request %s %s" % (method, route))


class PublishTests(unittest.TestCase):
    def put(self, fake, content, path="master/a.svg"):
        client = badgemaker.GitHubClient("tok", retry_delay=0.001)
        with mock.patch.object(badgemaker.GitHubClient, "request", lambda self, *a: fake(self, *a)):
            return client.put_file("o/r", "badges", path, content, "m")

    def test_creates_orphan_branch(self):
        fake = FakeGitHub()
        self.assertEqual(self.put(fake, "<svg/>"), "created-branch")
        self.assertEqual(fake.state["badges"]["master/a.svg"], "<svg/>")

    def test_handles_branch_created_between_check_and_ref_creation(self):
        fake = FakeGitHub(race_on_ref=True)
        self.assertEqual(self.put(fake, "<svg/>"), "created")
        self.assertEqual(fake.state["badges"]["master/a.svg"], "<svg/>")

    def test_preserves_branch_creation_validation_error(self):
        fake = FakeGitHub(ref_failure="Invalid branch name")
        with self.assertRaisesRegex(badgemaker.PublishError, "Creating branch failed with HTTP 422: Invalid branch name"):
            self.put(fake, "<svg/>")
        self.assertEqual(fake.calls.count("POST /repos/o/r/git/trees"), 1)

    def test_create_update_unchanged(self):
        fake = FakeGitHub({"badges": {}})
        self.assertEqual(self.put(fake, "one"), "created")
        self.assertEqual(self.put(fake, "two"), "updated")
        self.assertEqual(self.put(fake, "two"), "unchanged")

    def test_retries_on_conflict(self):
        fake = FakeGitHub({"badges": {"master/a.svg": "old"}}, conflicts=2)
        self.assertEqual(self.put(fake, "new"), "updated")
        self.assertEqual(len([c for c in fake.calls if c.startswith("PUT")]), 3)

    def test_encodes_paths(self):
        fake = FakeGitHub({"badges": {}})
        self.assertEqual(self.put(fake, "x", "feature x/a b.svg"), "created")
        self.assertIn("PUT /repos/o/r/contents/feature%20x/a%20b.svg", fake.calls)

    def test_permission_error_hint(self):
        client = badgemaker.GitHubClient("tok")
        with mock.patch.object(badgemaker.GitHubClient, "request", lambda self, *a: (403, {"message": "nope"})):
            with self.assertRaisesRegex(badgemaker.PublishError, "HTTP 403.*contents: write"):
                client.put_file("o/r", "badges", "a.svg", "x", "m")

    def test_bad_paths(self):
        for p in ["", "/a.svg", "a/../b.svg", "a//b.svg", "dir/"]:
            with self.assertRaises(ValueError):
                badgemaker.validate_path(p)

    def test_urls(self):
        self.assertEqual(
            badgemaker.file_urls("o/r", "badges", "master/a.svg"),
            {
                "raw": "https://raw.githubusercontent.com/o/r/badges/master/a.svg",
                "blob": "https://github.com/o/r/blob/badges/master/a.svg?raw=true",
            },
        )


class CliTests(unittest.TestCase):
    def run_cli(self, *argv, stdin=""):
        out = io.TextIOWrapper(io.BytesIO(), encoding="utf-8")
        err = io.StringIO()
        with mock.patch.object(sys, "stdin", io.StringIO(stdin)), mock.patch.object(sys, "stdout", out), redirect_stderr(err):
            code = badgemaker.main(list(argv))
            out.flush()
            data = out.buffer.getvalue().decode("utf-8")
        return code, data, err.getvalue()

    def test_badge_to_stdout(self):
        code, out, _ = self.run_cli("badge", "--label", "Ubuntu", "--status", "success")
        self.assertEqual(code, 0)
        self.assertEqual(out, read(os.path.join(FIXTURES, "badge-success.svg")))

    def test_text_from_stdin_and_file(self):
        code, out, _ = self.run_cli("text", stdin=read(os.path.join(FIXTURES, "ascii_face.txt")))
        self.assertEqual(code, 0)
        self.assertEqual(out, read(os.path.join(FIXTURES, "text-ascii-face.svg")))
        with tempfile.TemporaryDirectory() as d:
            dest = os.path.join(d, "out.svg")
            code, _, _ = self.run_cli(
                "text", "--file", os.path.join(FIXTURES, "check-guile.log"),
                "--start-pattern", "^Totals for this test run", "--max-lines", "10", "-o", dest,
            )
            self.assertEqual(code, 0)
            self.assertEqual(read(dest), read(os.path.join(FIXTURES, "text-totals.svg")))

    def test_no_match_text(self):
        code, out, err = self.run_cli(
            "text", "--file", os.path.join(FIXTURES, "check-guile.log"), "--start-pattern", "^No such line",
            "--missing-text", "Complete test failure", "--no-match-text", "Test totals section not found in log",
        )
        self.assertEqual(code, 0)
        self.assertIn("not found", err)
        self.assertEqual(out, read(os.path.join(FIXTURES, "text-no-match-text.svg")))

    def test_missing_file_uses_missing_text(self):
        code, out, err = self.run_cli("text", "--file", "/no/such/file", "--missing-text", "Complete test failure")
        self.assertEqual(code, 0)
        self.assertIn("not found", err)
        self.assertEqual(out, read(os.path.join(FIXTURES, "text-no-match.svg")))

    def test_errors_exit_1(self):
        code, _, err = self.run_cli("badge", "--status", "x", "--color", "bad color!")
        self.assertEqual(code, 1)
        self.assertIn("Invalid color", err)

    def test_publish_needs_token(self):
        env = {k: v for k, v in os.environ.items() if k != "GITHUB_TOKEN"}
        with mock.patch.dict(os.environ, env, clear=True):
            code, _, err = self.run_cli("badge", "--status", "ok", "--publish", "a.svg", "--repo", "o/r")
        self.assertEqual(code, 1)
        self.assertIn("token", err)


if __name__ == "__main__":
    unittest.main()
