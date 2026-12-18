# Core plan verification

The implementation follows the three requested phases. The output-path rules and
`--all` behavior follow the confirmed decisions at the end of `audit.md`, including
the approved `--merge`, `--mkdir`, and `--force` flags.

| Phase | Delivered | Verification |
| --- | --- | --- |
| 1 | Strict TypeScript, ESM, Node >=22.5, zero runtime dependencies, both bins, pure core, errors/config, Claude/Codex adapters, typed API, export/list CLI | Original commit `324c3d5`; audit regressions checked before Phase 2 checkpoint |
| 2 | OS cache, offsets/tail and output hashes, incremental reads, atomic private writes, process locks, shutdown cleanup, partial records, fuzzing | Commit `68f7463`; 103 passing tests, 96.68% lines at checkpoint; bounded rendering added during final audit |
| 3 | Slash commands, Stop/SessionEnd/notify installation, rotating hook errors, doctor, cache clear, completions, README, CI, release/publish workflows and changelog | Installer/hook tests, snapshots, heap-constrained export, offline tarball installation and CLI/API smoke checks |

## Requirement checks

- [x] `document` and `session2md` point to the same shebang entrypoint.
- [x] Default newest session is scoped to cwd; auto detection compares supported tools.
- [x] Requested flags, batch exports, machine-readable output, completions and diagnostics.
- [x] All five adapter modules and registry; Gemini/OpenCode/Cursor intentionally remain stubs as Phase 1 specifies.
- [x] User/assistant text, code whitespace and paths retained; thinking, injected environment, system/developer and tool output skipped; concise tool calls rendered.
- [x] Config precedence: flags, environment, project config, user config, defaults.
- [x] Separate errors/counters, stderr diagnostics, opt-in stacks, signal cleanup.
- [x] Input/output streaming, bounded records and batches; complete-record byte offsets.
- [x] Append-only source reads, tail verification, invalidation, and unchanged-output reuse.
- [x] fsync plus same-directory atomic rename, mode 0600, symlink/path/overwrite checks.
- [x] Redaction for message text and tools; no network clients, LLM calls or telemetry.
- [x] Gitignore warning with an optional interactive append offer; noninteractive modes never prompt.
- [x] Idempotent documented installers preserve unrelated settings, back up existing files and retain Codex's previous notifier.
- [x] Hook event cwd, silent exit 0, bounded rotated log, doctor log tail.
- [x] Synthetic fixtures, Markdown snapshot, corrupt JSONL fuzzing, per-pattern redaction tests and 85% coverage gate.
- [x] Node 22/24 on Ubuntu/macOS/Windows CI, package allowlist check, release provenance with NPM_TOKEN, Release Please and CHANGELOG.
- [x] npm package files limited to dist plus npm's automatic README, LICENSE and package.json inclusions.

## Additional local verification

- Final suite: 120 tests passed; 97.25% statement/line coverage and 100% functions.
  TypeScript, ESLint with zero warnings, Prettier and package allowlist checks passed.
- Exported a 515.9 MB synthetic conversation with Node limited to a 48 MB heap.
- Seven small installed-hook runner invocations: median 264 ms on this Windows machine.
- Installed the generated tarball offline in a temporary consumer; both bin shims
  reported 0.1.0 and the programmatic API imported correctly.
- No real session content is included in fixtures or commits. Real session headers
  were inspected only for schema keys before adapter verification.

## Manual verification after checkout

1. Phase 1: build, run `node dist/cli.js --from claude` or `--from codex` in a real
   project, and compare prose/code with its source transcript.
2. Phase 2: append another turn, export again, and check `--verbose` reports cache
   reuse. Run `--no-cache --out comparison.md` to compare a complete rebuild.
3. Phase 3: run installer dry runs, then install for the host you use. Restart the
   host, invoke `/document` or `/prompts:document`, complete a turn, and inspect
   `.session2md/last.md` and `session2md doctor`.
4. Run the GitHub matrix. This workspace's checks run on Windows; remote CI and
   live host behavior cannot be fully established by synthetic fixtures.
5. Configure `NPM_TOKEN`. Optionally configure `RELEASE_PLEASE_TOKEN` to allow a
   bot-created release to trigger publishing; otherwise publish the release
   manually. Publishing itself is performed by the release workflow.

## Known format constraints

Codex custom prompts are deprecated but still documented; the requested legacy
prompt location is used. TOML edits support notify's documented string array and
refuse ambiguous syntax. The 4 KB tail check assumes append-only logs; use
`--no-cache` after arbitrary historical source edits. Hook latency depends on the
machine and conversation size; the measured result is for small incremental runs.
