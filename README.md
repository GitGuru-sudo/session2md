# session2md

**Keep the conversation that built your code.**

Export local **Claude Code**, **Codex CLI**, and verified **Cursor** sessions into readable Markdown, with prose, user messages, and concise tool calls. No API keys. No network requests. No model calls.
[![CI](https://github.com/GitGuru-sudo/session2md/actions/workflows/ci.yml/badge.svg)](https://github.com/GitGuru-sudo/session2md/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/session2md.svg)](https://www.npmjs.com/package/session2md)
[![license](https://img.shields.io/npm/l/session2md.svg)](LICENSE)
[![node](https://img.shields.io/node/v/session2md.svg)](package.json)

> **Live site →** [**www.session2md.xyz**](https://www.session2md.xyz/) — an interactive walkthrough with the 3D transcript view, redaction demo, and reader notes.
>
> **Guides:** [Claude Code to Markdown](https://www.session2md.xyz/claude-code-to-markdown) · [Codex to Markdown](https://www.session2md.xyz/codex-to-markdown) · [Cursor to Markdown](https://www.session2md.xyz/cursor-to-markdown) · [Redact secrets](https://www.session2md.xyz/redact-secrets-from-ai-transcripts) · [Export all sessions](https://www.session2md.xyz/export-all-ai-coding-sessions) · [CLI docs](https://www.session2md.xyz/docs)

---

## Contents

- [Why session2md?](#why-session2md)
- [Install](#install)
- [Quick start](#quick-start)
- [What it produces](#what-it-produces)
- [Choose what to save](#choose-what-to-save)
- [Safe archive and retention](#safe-archive-and-retention)
- [Watch](#watch)
- [Index, list, and search](#index-list-and-search)
- [Audit](#audit)
- [Privacy and file safety](#privacy-and-file-safety)
- [Incremental exports](#incremental-exports)
- [Table of contents](#table-of-contents)
- [Configuration](#configuration)
- [Custom redaction rules](#custom-redaction-rules)
- [Pull request notes](#pull-request-notes)
- [Supported tools](#supported-tools)
- [Slash commands and automatic saves](#slash-commands-and-automatic-saves)
- [Programmatic API](#programmatic-api)
- [Troubleshooting and development](#troubleshooting-and-development)

---

## Why session2md?

When a coding assistant hits a usage limit, session2md helps keep the local conversation history available for later reference. It preserves the work that led to a change, uses zero runtime dependencies, and reads and writes locally without network calls.

Some agents delete old transcripts by default. session2md archives readable, redacted Markdown so those conversations can be kept for later reference.
## Install

Requires **Node.js 22.5 or newer**.

```sh
npm i -g session2md
```

## Quick start

Run the command from the project whose conversation you want to save. Auto-detection picks the newest matching supported session.

```sh
npx session2md                         # Run without a global install
session2md                            # Latest project conversation -> CONVERSATION.md
session2md --from cursor              # Choose a verified Cursor session
session2md --all                      # Every project session + a linked index
session2md --all --merge --out day.md # One searchable Markdown archive
```

Already have an export? The second run resumes from where it left off — see [Incremental exports](#incremental-exports).

### From source

```sh
npm ci
npm run build
node dist/cli.js --help
node dist/cli.js --from codex
```

Both `session2md` and its `document` alias are available locally after:

```sh
npm link
document
```

## What it produces

Prose and tool calls appear together. Internal events, thinking blocks, and raw tool output stay out of the transcript, so the result reads like the conversation you'd want to keep:

```md
---
generator: session2md
tool: "claude"
date: "2026-06-01T12:34:56.000Z"
cwd: "/work/example"
branch: "main"
messages: 2
redacted: true
---
<!-- session2md -->

## User

Find why the build is failing.

## Assistant

I'll inspect the compiler settings first.

[tool: Read - tsconfig.json]
```

Intentional whitespace inside message text — including code blocks — is preserved. Malformed complete records are skipped and reported on stderr; an unfinished final record is deferred until its terminating newline arrives.

## Choose what to save

| Command | Result |
| --- | --- |
| `document` | Latest project session in `CONVERSATION.md` |
| `session2md --from claude` | Latest Claude Code session |
| `session2md --from codex` | Latest Codex CLI session |
| `session2md --from cursor` | Latest verified Cursor session |
| `session2md list --json` | Indexed exports as JSON, newest first |
| `session2md search 'build error' --from claude` | Search indexed Markdown exports |
| `session2md --since 7d --all` | Export sessions started in the last seven days |
| `session2md --out notes/chat.md --mkdir` | Create missing parents and export |
| `session2md --all` | Individual exports and `index.md` in `.session2md/exports/` |
| `session2md --all --out notes --mkdir` | Individual exports and manifest in `notes/` |
| `session2md --all --merge --out archive.md` | All project conversations in one file |
| `session2md --stdout` | Print Markdown without writing an export or updating cache |
| `session2md --copy` | Copy an export to the clipboard when available; otherwise warn and keep the file |
| `session2md --format json --out conversation.json` | Write a redacted structured JSON session |
| `session2md --toc` | Add links to user messages in the Markdown export |
| `session2md --dry-run --json` | Preview without creating or modifying files |
| `session2md doctor --json` | Tool detection, resolved configuration, Node version, cache path |
| `session2md archive` | Redacted Markdown archive and `manifest.json` in `.session2md/archive/` |
| `session2md archive verify --json` | Verify archived file hashes, missing files, and extras |
| `session2md audit . --json` | Find built-in and configured secret patterns without printing matches |
| `session2md search 'build.*error' --regex --context 2` | Regex search with two nearby lines |
| `session2md pr` | Collapsed, redacted PR notes from the latest project session |
| `session2md cache clear` | Clear cached export metadata |

`--since` also filters `list` and `search` by session start date. `--stdout` with `--all` requires `--merge`. A custom missing output parent requires `--mkdir`; default `.session2md/` directories are created automatically. Existing generated files are replaced; handwritten files require `--force`.

Generated Markdown starts with YAML frontmatter, followed immediately by the `<!-- session2md -->` ownership marker. The date is the session start time; branch appears only inside a Git repository. Merged archives use one archive-level frontmatter block followed by session sections.

## Safe archive and retention

`session2md doctor` reads only the user-level Claude `settings.json` in `CLAUDE_CONFIG_DIR` (default `~/.claude`). It reports `cleanupPeriodDays`; when unset it explains the 30-day default and that Claude Code deletes older transcripts at startup. It never edits settings and says managed/project settings are not inspected. It suggests a large value such as `3650`; recent versions reject `0`. Doctor also reports the Codex session count and oldest session file date without making retention claims.

`session2md archive [--from <tool>] [--out <dir>] [--since <value>]` writes redacted Markdown with frontmatter into `.session2md/archive/` by default. It reuses the incremental export cache and session index. `manifest.json` records each session's source and export metadata, SHA-256, archive time, and whether the source is missing. If a source later disappears, its archived Markdown is kept and the manifest marks it `sourceMissing: true`; unchanged sources do not rewrite their export.

Run `session2md archive verify [--out <dir>] [--json]` to recompute every listed export hash and report missing, modified, or extra archive files. It is read-only and exits `1` when it finds an issue.

```md
---
generator: session2md
tool: "claude"
date: "2026-06-01T12:34:56.000Z"
cwd: "/work/example"
branch: "main"
messages: 2
redacted: true
---
<!-- session2md -->

## User

Please inspect the build.
```

### Table of contents

`--toc` adds a `Contents` list after the generated marker, with one link per user message. Titles are whitespace-collapsed, limited to 80 characters, and redacted before they are written. The option is off by default. Changing it forces a full export rebuild.
## Index, list, and search

Running `session2md --all` maintains `.session2md/index.json` alongside the default exports. With `--all --out <directory>`, the index is written to `<directory>/index.json`. Entries record each session's tool, redacted title, cwd, start time, message count, source path and modification metadata, and export path. Unchanged sources (same modification time and size) are skipped; missing exports are recreated. A corrupt index is rebuilt with a warning.

`session2md list` shows indexed sessions newest first; add `--json` for structured output. `session2md search <query>` performs a case-insensitive substring search in indexed Markdown exports and prints each file, line number, and snippet. `--regex` treats the query as a regular expression; invalid expressions exit `2`. `--context <n>` prints up to 10 lines before and after each match. `--since <value>` filters sessions by start date. Add `--from claude`, `--from codex`, or `--from cursor` to filter either command. Search exits with code `3` when there are no matches. Run `--all` to refresh the index after new sessions are found.

## Audit

`session2md audit <path...> [--json]` scans `.md`, `.json`, `.jsonl`, and `.txt` files, including files under directories. It skips symlinks and files larger than 8 MB with a warning. Findings show the file, line, rule label, and match length; matched text and its prefix are never printed. Audit exits `0` when clean, `6` when it finds matches, `2` for bad usage, and `5` for permission errors. It never changes the scanned files.

## Watch

`session2md watch` continuously exports only the newest session for the current project. Use `--from <tool>` to select a supported tool and `--out <path>` to choose the output file; the default is `CONVERSATION.md`. Source changes are debounced, and the incremental cache is reused. When a newer session starts, watch switches to it and prints one switch line. `--quiet` suppresses update lines. `watch --all` exits with code `2`; watch does not export all sessions.
## Privacy and file safety

**Secret redaction is on by default**, including inside tool commands. It covers private keys, bearer tokens, JWTs, common provider credentials, and environment-style secret assignments. Pattern matching cannot catch every possible secret — review a transcript before sharing it. `--no-redact` preserves original values.

Exports use exclusive temporary files, file sync, atomic replacement, and private `0600` permissions where the OS supports POSIX modes. Existing symlink outputs and non-regular files are rejected. Session discovery skips symlinks and Claude subagent directories.

An explicit CLI `--out` can use absolute paths, `..`, or `~`. Output paths from configuration, environment variables, and the programmatic API stay inside the working directory after resolving existing parent symlinks. Hook output stays inside the project in every case. `--mkdir` permits missing parents; `--force` permits replacing unmarked files. Neither flag bypasses path or file-type checks.

The CLI warns when an export inside a Git repository is not ignored. In an interactive terminal it offers to append export paths to `.gitignore` (default: no). JSON, quiet, dry-run, and hook modes never prompt. You can also add private exports yourself:

```gitignore
CONVERSATION.md
.session2md/
```

The cache contains paths, counters, offsets, and hashes — never conversation text. `--quiet` suppresses informational output and warnings. Errors remain visible, and `--json` keeps diagnostics on stderr.

## Incremental exports

After the first export, subsequent runs resume at the last complete JSONL byte offset. A hash of the preceding 4 KB verifies the session boundary, and a hash of the Markdown verifies the output. Truncation, changed boundary bytes, missing or edited output, adapter schema changes, and changed redaction settings trigger a full rebuild.

Unchanged output is not rewritten. Newly appended records preserve adjacent-message deduplication across the cache boundary. Cache updates and exports are locked; a dead process's lock can be reclaimed, while live owners are never displaced merely because their lock is old. `SIGINT` and `SIGTERM` remove owned locks and temporary files.

`--no-cache` bypasses cache reads and writes. `cache clear` removes cache metadata without deleting exports. Cache failures leave a successful export intact and produce a warning.

Session input and Markdown output are streamed in bounded batches, including merged archives. Single records are capped at 8 MB; oversized corrupt records are counted and skipped. Incremental runs read only new session records and stream the existing Markdown into the atomic replacement file. The 4 KB boundary check is designed for append-only session logs; arbitrary edits earlier in the source require `--no-cache`.

## Configuration

Precedence: **CLI flags → `SESSION2MD_*` environment → project `.session2mdrc.json` → `~/.config/session2md/config.json` → defaults.**

```json
{
  "from": "auto",
  "out": "CONVERSATION.md",
  "noRedact": false,
  "noCache": false
}
```

All flags have environment equivalents, such as `SESSION2MD_FROM`, `SESSION2MD_DRY_RUN`, `SESSION2MD_NO_CACHE`, and `SESSION2MD_NO_REDACT`. Boolean environment values accept `1`, `true`, `yes`, or `on`. Both `SESSION2MD_NO_CACHE` and `SESSION2MD_NOCACHE` work. `DEBUG=session2md` or `--debug` enables stack traces.

## Custom redaction rules

Custom rules are additive to the built-in rules and apply to exports, archives, audit, and watch. Configure rules in `.session2mdrc.json`:

```json
{
  "redact": {
    "rules": [
      { "name": "internal-id", "pattern": "ACME-[0-9]{6}", "flags": "g" }
    ]
  }
}
```

Rule names use letters, digits, and dashes; patterns are limited to 300 characters and flags use `g` and/or `i`. Custom regexes are user-supplied, and a badly written pattern can be slow. Changing rules triggers a full export rebuild. `--redact-report` prints counts per custom rule name without matched values.

## Pull request notes

`session2md pr [--from <tool>] [--out <file>]` prints a deterministic Markdown block inside a collapsed `<details>` element. It contains numbered user prompts truncated to 120 characters after redaction and tool-call counts by name. It includes a “Files touched” list only when the selected session exposes explicit file paths in tool calls; otherwise the section is omitted and the CLI reports that omission on stderr. It reads local session data and makes no LLM, network, or git writes.

### Supported tools

| Tool | Status | Location override |
| --- | --- | --- |
| Claude Code | Supported | `CLAUDE_CONFIG_DIR` (default `~/.claude`) |
| Codex CLI | Supported | `CODEX_HOME` (default `~/.codex`) |
| Gemini CLI | Planned | `GEMINI_CLI_HOME` |
| OpenCode | Planned | `XDG_DATA_HOME` |
| Cursor | Supported | `~/.cursor/projects/<project>/agent-transcripts/` |

## Slash commands and automatic saves

```sh
session2md install --dry-run
session2md install
session2md install-hooks --dry-run
session2md install-hooks
```

Use `--from claude` or `--from codex` to install for one tool. `install` writes Claude's `commands/document.md`, Codex's `prompts/document.md`, and the session2md skill under the Claude home. Invoke `/document` in Claude or `/prompts:document` in Codex after restarting the host. Codex custom prompts are deprecated. The slash command asks the running agent to execute the local CLI; direct `document` and automatic hooks also work without model usage.

`install-hooks` merges command handlers into Claude's `Stop` and `SessionEnd` settings and sets Codex's top-level `notify` string array in `config.toml`. Claude uses the exec form (`command` plus `args`), invoking Node directly without shell quoting or npm shims. Existing handlers and settings are preserved. An existing Codex notifier is retained and invoked with the original event payload. The installer edits only that TOML assignment and refuses ambiguous syntax before writing. Both installers are idempotent, reject symlink targets, and save a `.session2md.bak` copy before the first change to an existing file. Personal files require `--force` to replace.
Hooks consume the event's working directory and save `.session2md/last.md` with caching enabled. They emit no output, always return 0, and log failures in the OS cache directory's `session2md/hook.log`. The log redacts secrets, caps each line, and rotates at 64 KB into one `hook.log.1` backup. Run `doctor` to inspect paths, readability, resolved settings, adapter versions, and the last ten hook log lines. Hook latency depends on session and disk size; startup and small incremental exports target 300 ms.

To remove integration, delete the generated command files and remove only session2md's handlers/notify command from host settings. Review the `.session2md.bak` files if you need the original values.

The installer itself makes no network requests.
## Programmatic API

```ts
import { exportSession, exportSessions, listSessions } from 'session2md';

const latest = await exportSession({ cwd: process.cwd(), from: 'codex' });
console.log(latest.outPath, latest.messageCount, latest.redactedCount);

const archive = await exportSessions({ cwd: process.cwd() });
const sessions = await listSessions({ cwd: process.cwd(), from: 'auto' });
```

Results separate valid ignored records (`skippedLines`), malformed records (`unparseableLines`), and redactions (`redactedCount`). `cached` indicates that an earlier export was reused. Batch exports return `exports[]`, `outPath`, and `warnings`.

## Troubleshooting and development

Use `session2md doctor`, then `session2md list --from claude`, `--from codex`, or `--from cursor` to check indexed exports. Output directories must exist unless `--mkdir` is set.
**Exit codes**

| Code | Meaning |
| --- | --- |
| `0` | Success |
| `1` | Other failure |
| `2` | Bad usage |
| `3` | No matching session |
| `4` | Corrupt / unsupported format |
| `5` | Permission error |
| `6` | Audit findings present |

Shell completions: `session2md completion bash`, `zsh`, or `fish`. Source the generated script with your shell's normal completion setup.

### Local development

Tests use Node's built-in TypeScript support (Node 22.18+ or 24+):

```sh
npm run check
npm run lint
npm test
npm run test:coverage
npm pack --dry-run
```

Tests use temporary session/cache directories, restore environment variables, and include deterministic corrupt-record fuzzing. Coverage enforces an 85% minimum for statements, functions, and lines. CI runs Node 22 and 24 on Windows, macOS, and Linux.

### Releasing

Release Please maintains one version and changelog PR from conventional commits. Merge any number of regular PRs into `main` to accumulate changes; these merges do not publish to npm. When ready, review and merge the release PR. Release Please creates the version tag and GitHub release, then calls the publish workflow directly using its release outputs. This works with the default GitHub token and does not require a separate GitHub PAT.

Configure the repository's `NPM_TOKEN` Actions secret with a publish token scoped to `session2md`. The publish workflow builds the release tag, verifies that the tag and CLI version match `package.json`, reruns validation, and publishes with npm provenance. It also supports GitHub releases published manually. Publishing is serialized per release tag. No registry publish happens during local development or when an ordinary PR is merged.

---

**[Live site](https://www.session2md.xyz/)** · **[npm](https://www.npmjs.com/package/session2md)** · **[Issues](https://github.com/GitGuru-sudo/session2md/issues)** · **[Changelog](https://github.com/GitGuru-sudo/session2md/blob/main/CHANGELOG.md)**

MIT licensed. See [LICENSE](LICENSE).
