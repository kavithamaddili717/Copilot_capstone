# Automated Documentation Sync: Implementation Plan

This plan breaks [architecture.md](./architecture.md) into prioritized, numbered tasks. It implements the requirements in [requirements.md](./requirements.md).

## Priority Levels

- **P0:** Blockers and foundations. Nothing else can start without them.
- **P1:** Core pipeline components.
- **P2:** Integration, workflow, and bundling.
- **P3:** Verification, documentation, and dogfooding.

## Open Decisions Referenced Below

- **OD-1:** Content generation method. Deterministic is recommended.
- **H-1, H-2, M-10:** Provisional decisions in [architecture.md](./architecture.md#review-resolutions). Each needs your confirmation.
- **RS:** [requirements.md](./requirements.md) must be updated to match the architecture (FR-6, FR-7, EC-7, EC-8, plus EC-9 to EC-20).

---

## P0: Foundations

### T-01: Scaffolding the project toolchain
- **Goal:** Create the TypeScript project with build, lint, and test setup, pinning the `typescript` version used by the generator.
- **Files to create/edit:** `package.json`, `tsconfig.json`, `vitest.config.ts`, `.gitignore`, `.editorconfig`, `src/index.ts` (placeholder)
- **Depends on:** None
- **Blocked until:** None

### T-02: Aligning requirements with the architecture
- **Goal:** Update FR-6, FR-7, EC-7, and EC-8 to match the architecture. Add EC-9 to EC-20 and the trust, concurrency, and timeout requirements.
- **Files to create/edit:** `docs/requirements.md`
- **Depends on:** None
- **Blocked until:** You confirm H-1 (`Not Found` only inside managed regions), H-2 (fork report job removed), and M-10 (file cap passes with a warning). Without these, the requirements cannot be finalized.

---

## P1: Core Pipeline

### T-03: Config loader
- **Goal:** Read and validate `docsync.yml` from the base ref. Validate mappings, required sections, `sourceExtensions`, and duplicate doc mappings. Fail fast when the file is missing or invalid (EC-9).
- **Files to create/edit:** `src/config.ts`, `src/config.test.ts`, `docsync.schema.json` (or equivalent validation module)
- **Depends on:** T-01, T-02
- **Blocked until:** RS is complete, so the schema matches the requirements.

### T-04: Change detector
- **Goal:** Run `git diff --name-status base...head` on full history. Handle new branches (merge base with default branch), unreachable bases (fail clearly), deletes and renames, unsupported extensions, the empty-repo and single-commit cases, and the 50-file cap applied after filtering.
- **Files to create/edit:** `src/changes.ts`, `src/git.ts`, `src/changes.test.ts`
- **Depends on:** T-01
- **Blocked until:** M-10 is confirmed, because the cap's behavior depends on it.

### T-05: Retry and deadline helper
- **Goal:** Provide a shared helper that retries only network errors, HTTP 429, and 5xx, with jittered backoff and `Retry-After` support. Enforce the run deadline across all steps.
- **Files to create/edit:** `src/retry.ts`, `src/retry.test.ts`
- **Depends on:** T-01
- **Blocked until:** None

### T-06: Marker parser
- **Goal:** Scan `<!-- docsync:start <id> -->` / `<!-- docsync:end -->` regions with a Markdown-aware scan that ignores fenced and indented code. Flag malformed, nested, and duplicate regions. Record line endings and the BOM.
- **Files to create/edit:** `src/markers.ts`, `src/markers.test.ts`
- **Depends on:** T-01
- **Blocked until:** None

### T-07: Module mapper
- **Goal:** Map each changed source file to the doc of its nearest ancestor module with a config entry. Warn on unmapped files. Error on configured docs that do not exist (EC-10).
- **Files to create/edit:** `src/mapping.ts`, `src/mapping.test.ts`
- **Depends on:** T-03, T-04
- **Blocked until:** None

### T-08: Deterministic content generator
- **Goal:** Implement the `ContentGenerator` interface using the pinned TypeScript compiler API. Read sources at the head SHA, use sorted repo-relative paths, and escape output so it cannot contain marker-like strings or raw HTML.
- **Files to create/edit:** `src/generators/index.ts`, `src/generators/types.ts`, `src/generators/deterministic.ts`, `src/generators/deterministic.test.ts`
- **Depends on:** T-01, T-06
- **Blocked until:** OD-1 is confirmed. If the LLM generator is chosen, this task is replaced by a different plan.

### T-09: Doc renderer
- **Goal:** Replace managed regions only. Write `Not Found` inside managed regions for missing or empty required sections. Create tool-owned regions for required sections that lack one. Report narrative gaps without writing. Preserve bytes outside markers, line endings, and the BOM. Leave a doc unchanged when its markers are malformed.
- **Files to create/edit:** `src/render.ts`, `src/render.test.ts`
- **Depends on:** T-06, T-08
- **Blocked until:** H-1 is confirmed.

### T-10: Publisher
- **Goal:** Create one commit with the bot identity and push with `GITHUB_TOKEN`. On a rejected push because the branch moved, restart from change detection at the new head. On a rejected commit or push (protection, signing, read-only token), report and do not retry. Retry only transient errors through T-05.
- **Files to create/edit:** `src/publish.ts`, `src/publish.test.ts`
- **Depends on:** T-05, T-09
- **Blocked until:** None

### T-11: Reporter
- **Goal:** Write the job summary and annotations for updated docs, `Not Found` sections, narrative gaps, skipped docs, warnings, the file-cap warning, and write rejections. Escape all values. Run correctly on failure.
- **Files to create/edit:** `src/report.ts`, `src/report.test.ts`
- **Depends on:** T-07, T-09, T-10
- **Blocked until:** None

---

## P2: Integration and Workflow

### T-12: Entrypoint orchestration
- **Goal:** Wire the pipeline in order: config, changes, mapping, parse, generate, render, gate, publish, report. Hold all output in memory until the gate. Check the deadline between files and steps. Set the exit status.
- **Files to create/edit:** `src/index.ts`, `src/pipeline.ts`, `src/pipeline.test.ts`
- **Depends on:** T-03, T-04, T-05, T-06, T-07, T-08, T-09, T-10, T-11
- **Blocked until:** None

### T-13: GitHub Actions workflow
- **Goal:** Add the workflow with `push` and same-repo `pull_request` triggers, `paths-ignore: docs/**`, a concurrency group with `cancel-in-progress: false`, `fetch-depth: 0`, `contents: write` only in the write job, `timeout-minutes` as a backstop, `if: always()` on the reporter, and report-only mode for Dependabot.
- **Files to create/edit:** `.github/workflows/docsync.yml`
- **Depends on:** T-12
- **Blocked until:** H-2 is confirmed (fork job removed) and M-10 is confirmed.

### T-14: Bundling and dist freshness check
- **Goal:** Bundle to a single `dist/index.js` with `@vercel/ncc`. Add a CI check that rebuilds and fails if the committed bundle differs.
- **Files to create/edit:** `package.json` (build script), `dist/index.js` (generated), `.github/workflows/docsync-dist.yml`, `action.yml`
- **Depends on:** T-12, T-13
- **Blocked until:** None

---

## P3: Verification, Docs, and Dogfooding

### T-15: Fixture-based integration tests
- **Goal:** Build fixture repositories covering EC-1 to EC-20, CRLF and BOM preservation, code-fence markers, duplicate markers, escaping, generator determinism (run twice, compare), and the rejected-push restart.
- **Files to create/edit:** `test/fixtures/**`, `test/integration/*.test.ts`
- **Depends on:** T-12
- **Blocked until:** None

### T-16: Config and usage documentation
- **Goal:** Document `docsync.yml`, required sections, managed markers, the `Not Found` convention, and the 50-file and 5-minute limits. Add a sample config.
- **Files to create/edit:** `docs/docsync-usage.md`, `docsync.yml` (sample)
- **Depends on:** T-13
- **Blocked until:** None

### T-17: Dogfooding in this repository
- **Goal:** Enable the tool on this repository's `docs/` folder and verify that a source change updates the managed regions and creates one commit.
- **Files to create/edit:** `docsync.yml`, `docs/*.md` (managed regions added by the tool)
- **Depends on:** T-14, T-15
- **Blocked until:** The provisional decisions (H-1, H-2, M-10) are confirmed.

---

## Dependency Summary

| Priority | Tasks | Critical path |
|---|---|---|
| P0 | T-01, T-02 | T-01 is needed by everything. T-02 is needed by T-03 and T-09. |
| P1 | T-03 to T-11 | T-08 feeds T-09, which feeds T-10 and T-12. |
| P2 | T-12, T-13, T-14 | Pipeline, then workflow, then bundle. |
| P3 | T-15, T-16, T-17 | Dogfooding waits for everything. |

T-05, T-06, and T-04 can be built in parallel after T-01.

## Decisions Needed Before Starting

1. **Confirm H-1, H-2, and M-10** (blocks T-02, T-09, T-13, T-17).
2. **Confirm OD-1** (blocks T-08).
3. **Approve RS** (T-02 must be completed before T-03 and T-09 are finalized).
