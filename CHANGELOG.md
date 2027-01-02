# Changelog

## [0.4.0](https://github.com/GitGuru-sudo/session2md/compare/v0.3.1...v0.4.0) (2027-01-02)


### Features

* add additive custom redaction rules ([598dada](https://github.com/GitGuru-sudo/session2md/commit/598dada688d34c45572b81acd867e7f9d350f5bd))
* add pull request session notes ([3a86817](https://github.com/GitGuru-sudo/session2md/commit/3a86817e1b32b5b2fb067595fd08f390fc3b3933))
* add regex and context search ([0a85ecb](https://github.com/GitGuru-sudo/session2md/commit/0a85ecb275c503f329a7429873fff936ef3a93ae))
* add Safe Archive v0.4.0 features ([dc8f98f](https://github.com/GitGuru-sudo/session2md/commit/dc8f98fba2e0f843ca80706cc24e8e8bf6f64eb4))
* add safe session archive and verification ([5ccecfe](https://github.com/GitGuru-sudo/session2md/commit/5ccecfee602b388d7ccaa80578c69a306ad3fa1d))
* report transcript retention in doctor ([e3aebe1](https://github.com/GitGuru-sudo/session2md/commit/e3aebe164d9a9b30aed57a0f7b3c8bf5a78453cc))
* scan files for redaction findings ([16ba4ff](https://github.com/GitGuru-sudo/session2md/commit/16ba4ff699b9334b0692732511bdc8aa1eff2244))

## [0.3.1](https://github.com/GitGuru-sudo/session2md/compare/v0.3.0...v0.3.1) (2027-01-01)


### Bug Fixes

* **test:** make since cutoff independent of current date ([8de40ba](https://github.com/GitGuru-sudo/session2md/commit/8de40ba9d769344dd0d917b4e35a5dbd08fbad05))

## [0.3.0](https://github.com/GitGuru-sudo/session2md/compare/v0.2.0...v0.3.0) (2026-12-23)


### Features

* add filters and output options ([9f70a17](https://github.com/GitGuru-sudo/session2md/commit/9f70a1785eec099be5a4d5b2d5529c0f46ac2f8f))
* add table of contents to exports ([91df847](https://github.com/GitGuru-sudo/session2md/commit/91df847867115dfe9cf6097068d8dc3fbe3210dc))
* prepare session2md v0.3.0 ([7cae6e9](https://github.com/GitGuru-sudo/session2md/commit/7cae6e958d04228437e062c92dd850855c0a93fe))
* support Cursor agent transcripts ([689f408](https://github.com/GitGuru-sudo/session2md/commit/689f4082789ceea1754a12ef5d465708858f744c))
* sync Claude plugin release version ([5e300fe](https://github.com/GitGuru-sudo/session2md/commit/5e300fe691385813707f0d8eca2a652c5345c1a4))
* watch the latest session ([5dc97d2](https://github.com/GitGuru-sudo/session2md/commit/5dc97d23cc72f4dccb63d8bf2c54aa37ac3ccd93))


### Bug Fixes

* await watch process shutdown in test ([dfa7939](https://github.com/GitGuru-sudo/session2md/commit/dfa7939ae8ba5ae2c587c1ded5c7aabaafab503f))
* normalize embedded skill line endings ([3fc351e](https://github.com/GitGuru-sudo/session2md/commit/3fc351efaf009b4bfe957259274e53f584324ae9))
* put frontmatter before generated marker ([2a33526](https://github.com/GitGuru-sudo/session2md/commit/2a33526584f6bc9f5a492eebb9168a5c2fb2c95e))
* satisfy CI formatting checks ([3cdf426](https://github.com/GitGuru-sudo/session2md/commit/3cdf4268685abbe2c5ac5f3b212e32e6ffa303f7))

## [0.2.0](https://github.com/GitGuru-sudo/session2md/compare/v0.1.1...v0.2.0) (2026-12-23)


### Features

* add indexed session list and search ([9c27721](https://github.com/GitGuru-sudo/session2md/commit/9c27721a8b78bf67302725cfd43045481eef5255))
* add session frontmatter and bump cache schema ([a0f8584](https://github.com/GitGuru-sudo/session2md/commit/a0f858442df21b46aec7cc9bf3d6bdd9484c466d))
* install bundled session2md skill ([3ea5a7d](https://github.com/GitGuru-sudo/session2md/commit/3ea5a7d00bbc3ebf6816a26ae79555b8cb1ffc53))
* limit adapter completions to verified formats ([1a57825](https://github.com/GitGuru-sudo/session2md/commit/1a578255b962d2f0b9c42e25a1c6a938e7074ae1))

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
