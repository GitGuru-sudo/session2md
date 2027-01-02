---
name: session2md
description: Export, list, search, archive, audit, and summarize local AI coding sessions with session2md.
---

<!-- session2md -->

# session2md

Use the locally installed session2md CLI to export coding-agent sessions. It reads local session files and makes no network or LLM calls. Exports start with YAML frontmatter and then the `<!-- session2md -->` ownership marker. Redaction is on by default; never disable it unless the user explicitly asks.

## Export and archive

- Run `session2md` to export the newest detected session for the current project.
- Use `session2md --from claude`, `session2md --from codex`, or `session2md --from cursor` to choose a supported tool.
- Run `session2md --all` to export all discovered project sessions.
- Run `session2md --all --merge --out ./archive.md` to create one merged Markdown archive.
- Run `session2md archive [--from <tool>] [--out <dir>] [--since <value>]` to write redacted Markdown and `manifest.json` under `.session2md/archive/` by default.
- Run `session2md archive verify [--out <dir>] [--json]` to check archived file hashes and report missing, modified, or extra files.
- Add `--toc` to include links to user messages in a Markdown export.
- Run `session2md watch [--from <tool>] [--out <path>] [--quiet]` to keep exporting the newest current-project session. It updates incrementally and switches when a newer session starts. Watch does not support `--all`.
- Use `--dry-run` to preview changes. Use `--mkdir` only when creating missing output directories is intended.

## Browse and search

- Run `session2md list` to list indexed sessions, newest first; add `--json` for structured metadata.
- Run `session2md search "query words"` to search indexed Markdown exports.
- Add `--regex` to treat the search query as a regular expression.
- Add `--context <n>` for up to 10 lines before and after each search match.
- Add `--from claude`, `--from codex`, or `--from cursor` to list or search one supported tool.
- Add `--since 7d`, `--since 24h`, `--since 2w`, or `--since YYYY-MM-DD` to filter by session start date.
- Use `--format json` to export a redacted structured JSON session to a `.json` file.

## Retention, audit, and pull request notes

- Run `session2md doctor` to inspect paths and the user-level Claude `cleanupPeriodDays` setting. Doctor does not inspect managed or project settings.
- Run `session2md audit <path...> [--json]` to detect built-in and custom redaction patterns without printing matched text. Audit is read-only and exits `6` when findings are present.
- Configure additive rules in `.session2mdrc.json` under `redact.rules`; custom regexes can be slow if they are badly written.
- Add `--redact-report` after an export or archive to print counts by custom rule name without values.
- Run `session2md pr [--from <tool>] [--out <file>]` to print collapsed Markdown notes with redacted user prompts and tool-call counts. Files are listed only when the session exposes file paths in tool calls.
