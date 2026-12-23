---
name: session2md
description: Export, list, and search local AI coding sessions as Markdown with session2md.
---

<!-- session2md -->

# session2md

Use the locally installed session2md CLI to export coding-agent sessions. It reads local session files and makes no network or LLM calls. Exports start with YAML frontmatter and then the `<!-- session2md -->` ownership marker. Redaction is on by default; never disable it unless the user explicitly asks.

## Export

- Run `session2md` to export the newest detected session for the current project.
- Use `session2md --from claude`, `session2md --from codex`, or `session2md --from cursor` to choose a supported tool.
- Run `session2md --all` to export all discovered project sessions.
- Run `session2md --all --merge --out ./archive.md` to create one merged archive.
- Add `--toc` to include links to user messages in a Markdown export.
- Run `session2md watch [--from <tool>] [--out <path>] [--quiet]` to keep exporting the newest current-project session. It updates incrementally and switches when a newer session starts. Watch does not support `--all`.
- Use `--dry-run` to preview changes. Use `--mkdir` only when creating missing output directories is intended.

## Browse exports

- Run `session2md list` to list indexed sessions, newest first; add `--json` for structured metadata.
- Run `session2md search "query words"` to search indexed Markdown exports.
- Add `--from claude`, `--from codex`, or `--from cursor` to list or search one supported tool.
- Add `--since 7d`, `--since 24h`, `--since 2w`, or `--since YYYY-MM-DD` to filter by session start date.
- Use `--format json` to export a redacted structured JSON session to a `.json` file.

Gemini CLI and OpenCode adapters are planned and unverified. Do not claim they are supported.
