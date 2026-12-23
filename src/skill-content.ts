export const SKILL_CONTENT = `---
name: session2md
description: Export, list, and search local AI coding sessions as Markdown with session2md.
---

<!-- session2md -->

# session2md

Use the locally installed session2md CLI to export coding-agent sessions. It reads local session files and makes no network or LLM calls. Exports begin with YAML frontmatter, followed immediately by the \`<!-- session2md -->\` ownership marker. Redaction is on by default; do not disable it unless the user explicitly asks.

## Export

- Run session2md to export the newest detected session for the current project.
- Run session2md --from claude or session2md --from codex to choose a supported tool.
- Run session2md --all to export all discovered sessions for the current project.
- Run session2md --all --merge --out ./archive.md to create a merged archive.
- Use --dry-run to preview changes. Use --mkdir only when creating missing output directories is intended.

## Browse exports

- Run session2md list to list indexed sessions, newest first.
- Run session2md list --json for machine-readable session metadata.
- Run session2md search query-words to search indexed Markdown exports.
- Add --from claude or --from codex to list or search one supported tool; add --json for structured output.

Do not claim Gemini CLI, OpenCode, or Cursor export support; their adapters are planned and not verified.
`;
