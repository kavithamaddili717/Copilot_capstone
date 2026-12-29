# Changelog

All notable changes to this project are documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added

- Config parser for `docsync.yml` with strict validation of source extensions, module-to-doc mappings, and required sections.
- Change detection from a `base..head` git range. It handles root commits, new branches (merge base with the default branch), and a cap of 50 source files per run.
- Managed region parser for `docsync:start` / `docsync:end` markers. It ignores markers inside code fences and inline code, and rejects malformed, nested, and duplicate regions.
- Deterministic generator that lists each module's files and exports using the TypeScript compiler API.
- Renderer that updates only managed regions, writes `Not Found` for missing required sections, and never changes narrative text. CRLF line endings and BOM are preserved.
- Pipeline and CLI (`--base`, `--head`, `--default-branch`, `--write`). Without `--write`, nothing is written.
- Unit and integration tests (28 tests) covering config, change detection, normal sync, missing files, empty repositories, and missing fields.
- Design documents: requirements, architecture, design review, and implementation plan under `docs/`.

### Changed

- `typescript` is pinned to 5.9.3 and is a runtime dependency. TypeScript 7.1.2 does not provide the compiler API the generator uses.
- `@types/node` is pinned to 22.20.8 to satisfy the `vitest` peer range.
