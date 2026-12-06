#!/usr/bin/env python3
"""badgemaker: make SVG status badges and text panels, and publish them to a
branch of a GitHub repository so a README can display them.

This is the command-line counterpart of the badgemaker GitHub Action
(src/*.js). It needs only the Python standard library (3.8+). The SVG output
is byte-identical to the action's; tests/fixtures/cases.json checks that.

Commands:

  badgemaker.py badge --label MSYS --status success > msys.svg
  badgemaker.py text --file check-guile.log --start-pattern "^Totals" -o check.svg
  badgemaker.py publish msys.svg --path master/msys.svg

`badge` and `text` also accept --publish PATH to generate and publish in one
step. Publishing reads the token from GITHUB_TOKEN (or --token-env NAME) and
the repository from GITHUB_REPOSITORY (or --repo).
"""

import argparse
import base64
import json
import math
import os
import random
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

# --------------------------------------------------------------------------
# SVG generation (port of src/svg.js; keep the two in step)

BADGE_HEIGHT = 24
BADGE_PADDING = 10
BADGE_FONT_SIZE = 12

PANEL_LINE_HEIGHT = 16
PANEL_PADDING = 8
PANEL_CHAR_WIDTH = 8
PANEL_FONT_SIZE = 13
TAB_WIDTH = 4

STATUS_COLORS = {
    "success": "#2ea043",
    "passing": "#2ea043",
    "passed": "#2ea043",
    "pass": "#2ea043",
    "ok": "#2ea043",
    "failure": "#cf222e",
    "failing": "#cf222e",
    "failed": "#cf222e",
    "fail": "#cf222e",
    "error": "#cf222e",
    "warning": "#6b4f00",
    "unstable": "#6b4f00",
    "cancelled": "#6e7781",
    "canceled": "#6e7781",
    "skipped": "#6e7781",
    "unknown": "#6e7781",
}
DEFAULT_COLOR = "#0969da"

NARROW = set("!'.:;Iijl|")
MEDIUM = set(" (),/[]`frt-")
WIDE = set("mwMW@%")


def _char_width(ch):
    if ch in NARROW:
        return 3.5
    if ch in MEDIUM:
        return 5
    if ch in WIDE:
        return 11
    if "A" <= ch <= "Z":
        return 8.5
    if "a" <= ch <= "z":
        return 7
    if "0" <= ch <= "9":
        return 7
    return 7.5


def text_width(text):
    return int(math.ceil(sum(_char_width(ch) for ch in text)))


_INVALID_XML = re.compile("[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f￾￿]")


def _strip_invalid(text):
    return _INVALID_XML.sub("", text)


def escape_xml(text):
    return (
        _strip_invalid(str(text))
        .replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace('"', "&quot;")
        .replace("'", "&apos;")
    )


_COLOR_RE = re.compile(r"^(#[0-9a-fA-F]{3,8}|[a-zA-Z]{1,30}|(rgb|hsl)a?\([0-9.,%\s]{1,60}\))$")


def resolve_color(status, color=None):
    if color is not None and str(color).strip() != "":
        c = str(color).strip()
        if not _COLOR_RE.match(c):
            raise ValueError("Invalid color: %r (use a name, #hex, rgb() or hsl())" % c)
        return c
    return STATUS_COLORS.get(str(status or "").strip().lower(), DEFAULT_COLOR)


def _text_element(x, width, text):
    return (
        '  <text x="%d" y="17" textLength="%d" lengthAdjust="spacingAndGlyphs"'
        ' font-family="Verdana,DejaVu Sans,sans-serif" font-size="%d" fill="#fff"'
        ' style="filter: drop-shadow(1px 1px 1px rgba(0,0,0,0.3));">%s</text>\n'
        % (x, width, BADGE_FONT_SIZE, escape_xml(text))
    )


def make_badge(status, label="", color=None):
    """A two-part badge: white-on-black label, white-on-color status.
    With an empty label, only the status part is drawn."""
    label = _strip_invalid(label or "")
    status = _strip_invalid(status or "")
    if status == "":
        raise ValueError("status must not be empty")
    fill = resolve_color(status, color)

    label_text = 0 if label == "" else text_width(label)
    status_text = text_width(status)
    label_width = 0 if label == "" else label_text + 2 * BADGE_PADDING
    status_width = status_text + 2 * BADGE_PADDING
    total = label_width + status_width
    title = status if label == "" else "%s: %s" % (label, status)

    svg = (
        '<svg xmlns="http://www.w3.org/2000/svg" width="%d" height="%d"'
        ' role="img" aria-label="%s">\n' % (total, BADGE_HEIGHT, escape_xml(title))
        + "  <title>%s</title>\n" % escape_xml(title)
        + "  <defs>\n"
        '    <linearGradient id="labelGradient" x1="0" y1="0" x2="0" y2="1">\n'
        '      <stop offset="0%" stop-color="#444"/>\n'
        '      <stop offset="100%" stop-color="#000"/>\n'
        "    </linearGradient>\n"
        '    <linearGradient id="statusGradient" x1="0" y1="0" x2="0" y2="1">\n'
        + '      <stop offset="0%%" stop-color="%s" stop-opacity="0.8"/>\n' % escape_xml(fill)
        + '      <stop offset="100%%" stop-color="%s"/>\n' % escape_xml(fill)
        + "    </linearGradient>\n"
        "  </defs>\n"
    )
    if label != "":
        svg += (
            '  <rect x="0" y="0" width="%d" height="%d" fill="url(#labelGradient)"/>\n'
            % (label_width, BADGE_HEIGHT)
            + _text_element(BADGE_PADDING, label_text, label)
        )
    svg += (
        '  <rect x="%d" y="0" width="%d" height="%d" fill="url(#statusGradient)"/>\n'
        % (label_width, status_width, BADGE_HEIGHT)
        + _text_element(label_width + BADGE_PADDING, status_text, status)
        + "</svg>\n"
    )
    return svg


def _expand_tabs(line):
    out = []
    col = 0
    for ch in line:
        if ch == "\t":
            n = TAB_WIDTH - (col % TAB_WIDTH)
            out.append(" " * n)
            col += n
        else:
            out.append(ch)
            col += 1
    return "".join(out)


def _split_lines(text):
    return (text or "").replace("\r\n", "\n").replace("\r", "\n").split("\n")


def excerpt(text, start_pattern="", max_lines=0, start_match="last"):
    """Pick the part of a log worth showing. With start_pattern (a regular
    expression), begin at the first or last matching line (start_match);
    return None if nothing matches. max_lines > 0 caps the number of lines."""
    if start_match not in ("first", "last"):
        raise ValueError('start-match must be "first" or "last", got %r' % start_match)
    # NUL bytes turn up in logs from some Windows toolchains; drop them first.
    lines = _split_lines((text or "").replace("\0", ""))
    if start_pattern:
        rx = re.compile(start_pattern)
        found = -1
        for i, line in enumerate(lines):
            if rx.search(line):
                found = i
                if start_match == "first":
                    break
        if found < 0:
            return None
        lines = lines[found:]
    if max_lines > 0:
        lines = lines[:max_lines]
    return "\n".join(lines)


def _clip(line, max_columns):
    if max_columns > 0 and len(line) > max_columns:
        return line[: max(max_columns - 1, 0)] + "\u2026"
    return line


def make_text_panel(text, max_columns=200):
    """Preformatted text, white-on-black, in a monospace font. Lines longer
    than max_columns (if > 0) are cut short and end with an ellipsis, so that
    a runaway log line cannot produce an enormous image."""
    lines = [_clip(_expand_tabs(_strip_invalid(l)).rstrip(" "), max_columns) for l in _split_lines(text)]
    while lines and lines[0] == "":
        lines.pop(0)
    while lines and lines[-1] == "":
        lines.pop()
    if not lines:
        lines = [""]

    longest = max(len(l) for l in lines)  # lines is never empty
    width = longest * PANEL_CHAR_WIDTH + 2 * PANEL_PADDING
    height = len(lines) * PANEL_LINE_HEIGHT + 2 * PANEL_PADDING

    svg = (
        '<svg xmlns="http://www.w3.org/2000/svg" width="%d" height="%d">\n' % (width, height)
        + '  <rect width="%d" height="%d" rx="4" ry="4" fill="#000"/>\n' % (width, height)
        + '  <text font-family="DejaVu Sans Mono,Consolas,Menlo,monospace" font-size="%d"'
        ' fill="#fff">\n' % PANEL_FONT_SIZE
    )
    for i, line in enumerate(lines):
        y = PANEL_PADDING + (i + 1) * PANEL_LINE_HEIGHT
        svg += '    <tspan x="%d" y="%d" xml:space="preserve" style="white-space: pre;">%s</tspan>\n' % (PANEL_PADDING, y, escape_xml(line))
    svg += "  </text>\n</svg>\n"
    return svg


# --------------------------------------------------------------------------
# Publishing (port of src/github.js)

MAX_ATTEMPTS = 6


class PublishError(Exception):
    pass


def validate_path(path):
    p = str(path or "")
    if p == "" or p.startswith("/") or p.endswith("/") or any(s in ("", ".", "..") for s in p.split("/")):
        raise ValueError("Invalid path in branch: %r" % p)
    return p


def _encode_path(path):
    return "/".join(urllib.parse.quote(s, safe="") for s in path.split("/"))


class GitHubClient:
    def __init__(self, token, api_url="https://api.github.com", retry_delay=1.0):
        if not token:
            raise PublishError("A GitHub token is required to publish (set GITHUB_TOKEN)")
        self.token = token
        self.api_url = api_url.rstrip("/")
        self.retry_delay = retry_delay

    def request(self, method, route, body=None):
        """Returns (status, parsed JSON or text)."""
        data = json.dumps(body).encode("utf-8") if body is not None else None
        req = urllib.request.Request(self.api_url + route, data=data, method=method)
        req.add_header("Accept", "application/vnd.github+json")
        req.add_header("Authorization", "Bearer " + self.token)
        req.add_header("X-GitHub-Api-Version", "2022-11-28")
        req.add_header("User-Agent", "badgemaker")
        if data is not None:
            req.add_header("Content-Type", "application/json")
        try:
            with urllib.request.urlopen(req, timeout=60) as res:
                status, raw = res.status, res.read()
        except urllib.error.HTTPError as e:
            status, raw = e.code, e.read()
        text = raw.decode("utf-8", "replace")
        try:
            return status, (json.loads(text) if text else None)
        except ValueError:
            return status, text

    @staticmethod
    def _fail(what, status, data):
        msg = data.get("message") if isinstance(data, dict) and "message" in data else json.dumps(data)
        hint = ""
        if status in (403, 404):
            hint = (
                " (does the token have contents: write permission on this repository? "
                'Add "permissions: contents: write" to the job, or use a token that can '
                "write to the target repository.)"
            )
        return PublishError("%s failed with HTTP %d: %s%s" % (what, status, msg, hint))

    def create_orphan_branch(self, repo, branch, path, content, message):
        st, tree = self.request(
            "POST", "/repos/%s/git/trees" % repo,
            {"tree": [{"path": path, "mode": "100644", "type": "blob", "content": content}]},
        )
        if st != 201:
            raise self._fail("Creating tree", st, tree)
        st, commit = self.request(
            "POST", "/repos/%s/git/commits" % repo,
            {"message": message, "tree": tree["sha"], "parents": []},
        )
        if st != 201:
            raise self._fail("Creating commit", st, commit)
        st, ref = self.request(
            "POST", "/repos/%s/git/refs" % repo,
            {"ref": "refs/heads/" + branch, "sha": commit["sha"]},
        )
        if st == 201:
            return True
        if st == 422:
            bst, _ = self.request(
                "GET", "/repos/%s/branches/%s" % (repo, urllib.parse.quote(branch, safe=""))
            )
            if bst == 200:  # someone else created the branch first
                return False
        raise self._fail("Creating branch", st, ref)

    def put_file(self, repo, branch, path, content, message):
        """Returns 'unchanged', 'created-branch', 'created' or 'updated'."""
        validate_path(path)
        route = "/repos/%s/contents/%s" % (repo, _encode_path(path))
        ref = "?ref=" + urllib.parse.quote(branch, safe="")

        for attempt in range(1, MAX_ATTEMPTS + 1):
            sha = None
            st, got = self.request("GET", route + ref)
            if st == 200:
                if isinstance(got, list):
                    raise PublishError("%s is a directory in branch %s" % (path, branch))
                current = base64.b64decode("".join(str(got.get("content") or "").split())).decode("utf-8", "replace")
                if current == content:
                    return "unchanged"
                sha = got["sha"]
            elif st == 404:
                bst, br = self.request("GET", "/repos/%s/branches/%s" % (repo, urllib.parse.quote(branch, safe="")))
                if bst == 404:
                    if self.create_orphan_branch(repo, branch, path, content, message):
                        return "created-branch"
                    continue  # lost the race to create it; try again as an update
                if bst != 200:
                    raise self._fail("Reading branch %s" % branch, bst, br)
            else:
                raise self._fail("Reading %s" % path, st, got)

            body = {
                "message": message,
                "content": base64.b64encode(content.encode("utf-8")).decode("ascii"),
                "branch": branch,
            }
            if sha:
                body["sha"] = sha
            st, put = self.request("PUT", route, body)
            if st == 200:
                return "updated"
            if st == 201:
                return "created"
            # 409/422: a parallel job pushed first. Back off and retry.
            if st not in (409, 422):
                raise self._fail("Writing %s" % path, st, put)
            time.sleep(self.retry_delay * attempt + random.random() * self.retry_delay)
        raise PublishError("Gave up writing %s after %d attempts (too many concurrent updates?)" % (path, MAX_ATTEMPTS))


def file_urls(repo, branch, path, server_url="https://github.com"):
    p = _encode_path(path)
    b = _encode_path(branch)
    server_url = server_url.rstrip("/")
    if server_url == "https://github.com":
        raw = "https://raw.githubusercontent.com/%s/%s/%s" % (repo, b, p)
    else:
        raw = "%s/%s/raw/%s/%s" % (server_url, repo, b, p)
    return {"raw": raw, "blob": "%s/%s/blob/%s/%s?raw=true" % (server_url, repo, b, p)}


def publish(content, path, repo=None, branch="badges", message=None, token=None, api_url=None):
    repo = repo or os.environ.get("GITHUB_REPOSITORY", "")
    if not re.match(r"^[^/\s]+/[^/\s]+$", repo):
        raise PublishError("Invalid repository %r (use --repo OWNER/NAME or set GITHUB_REPOSITORY)" % repo)
    path = validate_path(path.strip("/"))
    client = GitHubClient(token, api_url or os.environ.get("GITHUB_API_URL", "https://api.github.com"))
    result = client.put_file(repo, branch, path, content, message or "Update %s" % path)
    urls = file_urls(repo, branch, path, os.environ.get("GITHUB_SERVER_URL", "https://github.com"))
    return result, urls


# --------------------------------------------------------------------------
# Command line


def _read_text(path):
    with open(path, encoding="utf-8", errors="replace", newline="") as f:
        return f.read()


def _add_publish_args(p, required):
    if required:
        p.add_argument("--path", required=True, help="path of the file in the branch, e.g. master/msys.svg")
    else:
        p.add_argument("--publish", metavar="PATH", help="also publish to this path in the branch, e.g. master/msys.svg")
    p.add_argument("--repo", help="OWNER/NAME (default: $GITHUB_REPOSITORY)")
    p.add_argument("--branch", default="badges", help="branch to commit to (default: badges; created if missing)")
    p.add_argument("--message", help="commit message")
    p.add_argument("--token-env", default="GITHUB_TOKEN", help="environment variable holding the token (default: GITHUB_TOKEN)")


def _do_publish(args, svg, path):
    result, urls = publish(
        svg, path, repo=args.repo, branch=args.branch, message=args.message,
        token=os.environ.get(args.token_env, ""),
    )
    print("%s: %s" % (result, urls["raw"]), file=sys.stderr)


def main(argv=None):
    parser = argparse.ArgumentParser(prog="badgemaker", description=__doc__.split("\n\n")[0])
    sub = parser.add_subparsers(dest="command", required=True)

    pb = sub.add_parser("badge", help="make a label/status badge")
    pb.add_argument("--label", default="", help="left text, white on black (may be empty)")
    pb.add_argument("--status", required=True, help="right text; success/failure/... pick a color")
    pb.add_argument("--color", help="right color: a name, #hex, rgb() or hsl()")
    pb.add_argument("-o", "--output", help="write the SVG here instead of stdout")
    _add_publish_args(pb, required=False)

    pt = sub.add_parser("text", help="make a panel of preformatted text")
    pt.add_argument("--file", help="read text from this file (default: stdin)")
    pt.add_argument("--start-pattern", default="", help="regex; start at a matching line")
    pt.add_argument("--start-match", choices=("first", "last"), default="last",
                    help="which matching line to start at (default: last)")
    pt.add_argument("--max-lines", type=int, default=50, help="show at most this many lines (0: no limit; default 50)")
    pt.add_argument("--max-columns", type=int, default=200,
                    help="cut lines longer than this, ending them with an ellipsis (0: no limit; default 200)")
    pt.add_argument("--missing-text", default="No output", help="shown if --file does not exist")
    pt.add_argument("--no-match-text", help="shown if --start-pattern matches nothing (default: --missing-text)")
    pt.add_argument("-o", "--output", help="write the SVG here instead of stdout")
    _add_publish_args(pt, required=False)

    pp = sub.add_parser("publish", help="commit an existing SVG file to a branch")
    pp.add_argument("file", help="the SVG file")
    _add_publish_args(pp, required=True)

    args = parser.parse_args(argv)
    try:
        if args.command == "publish":
            _do_publish(args, _read_text(args.file), args.path)
            return 0

        if args.command == "badge":
            svg = make_badge(args.status, label=args.label, color=args.color)
        else:
            if args.max_lines < 0 or args.max_columns < 0:
                raise ValueError("--max-lines and --max-columns must be >= 0")
            no_match = args.missing_text if args.no_match_text is None else args.no_match_text
            if args.file and not os.path.isfile(args.file):
                print("warning: %s not found; using --missing-text" % args.file, file=sys.stderr)
                shown = args.missing_text
            else:
                text = _read_text(args.file) if args.file else sys.stdin.read()
                shown = excerpt(text, args.start_pattern, args.max_lines, args.start_match)
                if shown is None:
                    print("warning: start pattern not found; using --no-match-text", file=sys.stderr)
                    shown = no_match
            svg = make_text_panel(shown, max_columns=args.max_columns)

        if args.output:
            with open(args.output, "w", encoding="utf-8", newline="\n") as f:
                f.write(svg)
        else:
            sys.stdout.buffer.write(svg.encode("utf-8"))
            sys.stdout.flush()
        if args.publish:
            _do_publish(args, svg, args.publish)
        return 0
    except (ValueError, PublishError, OSError, re.error) as e:
        print("badgemaker: error: %s" % e, file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
