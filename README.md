# badgemaker

[![CI](https://raw.githubusercontent.com/spk121/badgemaker/badges/master/ci.svg)](https://github.com/spk121/badgemaker/actions/workflows/ci.yml)

badgemaker makes CI badges that say more than "passing": one badge per
platform, custom labels and colors, or a panel showing the totals from a test
log. It commits the SVGs to a branch of your repository (by default an orphan
branch called `badges`), and your README links to them.

It comes in two forms that produce identical SVGs:

- **A GitHub Action** (`action.yml`, `src/`), written in JavaScript with no
  dependencies. It runs on every GitHub-hosted runner — Linux, macOS and
  Windows, including MSYS2 and Cygwin jobs — because the runner brings its own
  Node.js. Nothing needs to be installed.
- **A Python script** (`python/badgemaker.py`), standard library only, for
  other CI systems or for running by hand.

![Ubuntu success](tests/fixtures/badge-success.svg)
![MinGW failure](tests/fixtures/badge-failure.svg)
![tests](tests/fixtures/badge-unicode.svg)

## Quick start (GitHub Action)

```yaml
jobs:
  build:
    runs-on: windows-latest
    permissions:
      contents: write          # lets the default token push the badges branch
    steps:
      - uses: actions/checkout@v4

      - name: Build
        id: build
        run: make

      - name: Badge
        if: always()           # make a badge even when the build fails
        uses: spk121/badgemaker@v1
        with:
          label: Windows
          status: ${{ steps.build.outcome }}
          filename: windows.svg
```

Then, in your README:

```markdown
![Windows](https://raw.githubusercontent.com/OWNER/REPO/badges/master/windows.svg)
```

The badge is committed as `master/windows.svg` in the `badges` branch: by
default the directory is the name of the branch being built, so each branch
gets its own badges. The step summary of each run shows the exact Markdown to
paste.

Status keywords pick a color automatically: `success`/`passing`/`ok` are
green, `failure`/`failed`/`error` are red, `warning`/`unstable` are yellow,
`cancelled`/`skipped` are grey, and anything else is blue. `steps.<id>.outcome`,
`job.status` and `needs.<job>.result` can be passed straight in.

### A panel from a test log

This is the recipe guile-portability used: `make check` in older versions
of guile wrote `check-guile.log`, which ends with a block of totals.

```yaml
      - name: Test
        id: check
        run: make check

      - name: Test totals
        if: always()
        uses: spk121/badgemaker@v1
        with:
          type: text
          text-file: guile/check-guile.log
          start-pattern: '^Totals for this test run'
          max-lines: 10
          missing-text: Complete test failure
          no-match-text: Test totals section not found in log
          filename: windows-check.svg
```

![test totals](tests/fixtures/text-totals-last.svg)

Projects using Automake's test harness print a `Testsuite summary` block
instead. To show the last one, use `start-pattern: '^# TOTAL:'` and
`max-lines: 7`. Newer versions of Guile work this way and run two suites;
guile-build's `.github/scripts/test-summary.sh` turns both into one table.

- If the pattern matches more than once (a log with a re-run, say), the
  panel starts at the **last** match; set `start-match: first` to change that.
- `missing-text` is shown when the log does not exist at all, usually because
  the build failed before the tests ran. `no-match-text` is shown when the log
  exists but has no totals, usually because the test run crashed.
- NUL bytes, which some Windows toolchains leave in logs, are removed.
- Lines longer than `max-columns` (200) are cut short, so a log that
  unexpectedly comes through as one enormous line still makes a small image.

### Matrix builds

Parallel jobs can publish at the same time; the action retries if another job
pushed first.

```yaml
    strategy:
      matrix:
        sys: [MINGW64, UCRT64, CLANG64]
    steps:
      # ...
      - uses: spk121/badgemaker@v1
        if: always()
        with:
          label: ${{ matrix.sys }}
          status: ${{ steps.build.outcome }}
          filename: ${{ matrix.sys }}.svg
```

### Pull requests

Pull requests from forks get a read-only token, so publishing fails there. Skip
the step with `if: always() && github.event_name != 'pull_request'`, or set
`publish: false` to only generate the SVG.

### Private repositories

`raw.githubusercontent.com` links do not render in a private repository's
README. Use the `blob` form, which GitHub authorizes for each viewer:

```markdown
![Windows](https://github.com/OWNER/REPO/blob/badges/master/windows.svg?raw=true)
```

### Publishing to another repository

Set `repository: OWNER/badges` and pass a token that can write to it (a
fine-grained personal access token with *Contents: read and write* on that
repository, stored as a secret): `token: ${{ secrets.BADGE_TOKEN }}`. The
default token can only write to the repository running the workflow.

### Inputs

| Input | Default | |
|---|---|---|
| `type` | `badge` | `badge` or `text` |
| `label` | | (badge) left text, white on black; empty for a status-only badge |
| `status` | | (badge) right text |
| `color` | from `status` | (badge) a color name, `#hex`, `rgb()` or `hsl()` |
| `text` | | (text) the text to show |
| `text-file` | | (text) read the text from this file |
| `start-pattern` | | (text) regular expression: start at a matching line |
| `start-match` | `last` | (text) `first` or `last`: which match to start at |
| `max-lines` | `50` | (text) at most this many lines; `0` for no limit |
| `max-columns` | `200` | (text) cut longer lines, ending them with `…`; `0` for no limit |
| `missing-text` | `No output` | (text) shown if `text-file` does not exist |
| `no-match-text` | `missing-text` | (text) shown if `start-pattern` matches nothing |
| `filename` | | file name in the branch, e.g. `msys.svg`; required when publishing |
| `directory` | `${{ github.ref_name }}` | directory in the branch |
| `branch` | `badges` | branch to commit to; created as an orphan branch if missing |
| `repository` | `${{ github.repository }}` | repository to commit to |
| `token` | `${{ github.token }}` | token used to commit |
| `commit-message` | automatic | |
| `publish` | `true` | `false` to only generate the SVG |
| `output-file` | | also write the SVG to this local file |

Outputs: `svg`, `result` (`created`, `updated`, `unchanged` or
`created-branch`), `path`, `url`, `blob-url` and `markdown`.

## Python script

`python/badgemaker.py` needs Python 3.8 or later and nothing else. Copy it
anywhere, or run it from a checkout of this repository.

```bash
python badgemaker.py badge --label Cygwin --status success > cygwin.svg
python badgemaker.py badge --label coverage --status 87% --color '#fe7d37' -o coverage.svg
python badgemaker.py text --file check-guile.log --start-pattern '^Totals' --max-lines 10 -o check.svg
make check 2>&1 | tail -n 20 | python badgemaker.py text -o tail.svg
```

To publish, set `GITHUB_TOKEN` to a token that can write to the repository,
and either publish an existing file or add `--publish PATH` when generating:

```bash
python badgemaker.py publish cygwin.svg --repo OWNER/REPO --path master/cygwin.svg
python badgemaker.py badge --label Cygwin --status failure --publish master/cygwin.svg
```

`--repo` defaults to `$GITHUB_REPOSITORY` and `--branch` to `badges`. Run
`python badgemaker.py <command> --help` for every option.

## Development

```bash
npm test
```

runs the JavaScript tests (`node --test "tests/*.test.js"`) and the Python
tests (`python -m unittest discover -s python`). Both check the same fixtures,
`tests/fixtures/cases.json` and the `.svg` files beside it, so the two
implementations cannot drift apart. After an intentional change to the SVG
output, run `npm run update-fixtures`, make the same change in
`python/badgemaker.py`, and run `npm test`.

There is no build step: the action runs `src/main.js` directly.

## History

This project used to be called Verbose Waffle, a set of shell, PowerShell and
Perl scripts that pushed badges to a separate `badges` repository through a git
submodule. The action replaces all of them, and writes to a branch of your own
repository so no personal access token is needed.

## License

See [LICENSE](LICENSE).
