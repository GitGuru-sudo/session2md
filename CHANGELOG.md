# Changelog

## [0.1.1](https://github.com/GitGuru-sudo/session2md/compare/v0.1.0...v0.1.1) (2026-12-18)


### Bug Fixes

* honor early environment hooks and retry Windows lock creation ([#6](https://github.com/GitGuru-sudo/session2md/issues/6)) ([9c2fdc8](https://github.com/GitGuru-sudo/session2md/commit/9c2fdc8a47e4fd7ad19497b05de5a12b738ed6bb))
* protect source aliases and silence failing CLI hooks ([#4](https://github.com/GitGuru-sudo/session2md/issues/4)) ([80641d9](https://github.com/GitGuru-sudo/session2md/commit/80641d902b25064c7a098e6edbf6039f12253a6a))
* publish approved releases and report the package version ([#7](https://github.com/GitGuru-sudo/session2md/issues/7)) ([8a76f69](https://github.com/GitGuru-sudo/session2md/commit/8a76f69cbebad78ba6aeb5bde9e3ed9f039af15f))

## 0.1.0

- Export project conversations from Claude Code and Codex to Markdown.
- Preserve prose and code, summarize tool calls as one line, and redact secrets by default.
- Provide session listing, batch archives, typed API, configuration, and safe output handling.
- Cache exports incrementally with byte offsets and hashes, atomic writes, and process locks.
- Install slash commands and automatic export hooks, with diagnostics and rotating error logs.
- Include shell completions, cross-platform CI, release automation, and npm provenance publishing.

Gemini CLI, OpenCode, and Cursor remain adapter stubs in this release.
