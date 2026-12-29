# Automated Documentation Sync: Architecture

This document describes the architecture for the Automated Documentation Sync tool. It implements the functional and non-functional requirements in [requirements.md](./requirements.md).

## Overview

The tool is a GitHub Action written in Node.js / TypeScript. It runs on `push` and same-repo `pull_request` events. Fork PRs do not run the tool (NFR-2, EC-8). It reads changed source files, updates the managed regions of the matching Markdown docs, marks missing required sections as `Not Found` inside managed regions, and commits the result with the `GITHUB_TOKEN`.

The central design rule: **all documentation output is computed in memory first and written only after every step succeeds.** This prevents partial commits (EC-4, EC-5).

## Component Diagram

```mermaid
flowchart LR
    EV[GitHub event<br/>push / pull_request] --> ENTRY

    subgraph Action [Docs Sync Action]
        ENTRY[Entrypoint<br/>index.ts] --> CFG[Config loader<br/>config.ts]
        ENTRY --> CHG[Change detector<br/>changes.ts]
        CFG --> MAP[Module mapper<br/>mapping.ts]
        CHG --> MAP
        MAP --> MRK[Marker parser<br/>markers.ts]
        MRK --> GEN[Content generator<br/>generators/]
        GEN --> REN[Doc renderer<br/>render.ts]
        REN --> PUB[Publisher<br/>publish.ts]
        ENTRY --> RPT[Reporter<br/>report.ts]
        PUB --> RPT
        RTY[Retry and timeout<br/>retry.ts] -.-> CHG
        RTY -.-> GEN
        RTY -.-> PUB
    end

    PUB --> REPO[(Repository<br/>docs/*.md + commit)]
    CHG --> GIT[(git diff base...head<br/>full history)]
    CFG --> YML[(docsync.yml)]
    RPT --> SUM[(Job summary<br/>and annotations)]
```

## Data Flow

1. **Trigger.** The workflow runs on `push` and same-repo `pull_request` events, with `paths-ignore: docs/**` (H-7). A `concurrency` group per ref with `cancel-in-progress: false` serializes runs on the same branch (H-5). Fork PRs do not start the write job (H-2, NFR-2).
2. **Load trusted config.** The config loader reads `docsync.yml` and the managed doc list from the base branch, never from the PR head (H-3). It validates module-to-doc mappings, required sections, `sourceExtensions`, and duplicate doc mappings (M-5). A missing or invalid file fails the run with an annotation and writes nothing (M-4, EC-9).
3. **Detect changes.** The workflow checks out with `fetch-depth: 0`. The change detector runs `git diff --name-status base...head` (M-11). For a new branch, the base is the merge base with the default branch. An unreachable base fails the run with a clear error and is never treated as "no changes" (H-4, EC-12). Deleted and renamed files are included (M-3, EC-11). Only files matching `sourceExtensions` are kept. Other changed files are listed in the report (M-15, EC-19). The 50-file cap applies after filtering. Above 50, the run stops and posts a neutral warning annotation, and the check passes (NFR-4, EC-3, M-10). No source changes, or no commits at all, is a no-op. A single commit is compared against the empty tree (EC-1, M-12).
4. **Map to docs.** Each changed source file maps to the doc of its nearest ancestor module that has a config entry (M-6, EC-18). Unmapped files produce a warning and are skipped (FR-3, EC-2).
5. **Parse docs.** The marker parser uses a Markdown-aware scan that ignores fenced and indented code blocks (M-1, EC-15). Nested regions and duplicate IDs are malformed (EC-16). A malformed doc is skipped with a warning (FR-5, EC-6). The parser records the file's line endings and BOM so they can be preserved (M-13, EC-17).
6. **Generate content.** The content generator reads sources at the head commit SHA, using sorted repo-relative paths (M-14). Generated text is escaped so it cannot contain marker-like strings or raw HTML (M-2). The default deterministic generator uses a pinned `typescript` version (FR-5, NFR-7).
7. **Render.** The renderer replaces only managed regions. A required section that is missing or empty inside its managed region is written as `Not Found` (FR-7, EC-7). A required section with no managed region gets a new, tool-owned managed region appended to the doc. Narrative text outside markers is never written to. If a narrative section is missing or empty, the renderer reports the gap and writes nothing (H-1). A configured doc file that does not exist is an error and is not created (EC-10). Bytes outside markers, line endings, and the BOM are preserved (M-13). Manual edits inside managed regions are overwritten on the next run (M-17).
8. **Gate.** All rendered output is held in memory. A fatal error (deadline exceeded, exhausted retries, or a non-retryable API error) stops the run before any write (NFR-5, EC-4, EC-5, EC-20).
9. **Publish.** The publisher starts only if the deadline has not passed. It writes the files, creates one commit with the GitHub Actions bot identity, and pushes with `GITHUB_TOKEN`. A push made with `GITHUB_TOKEN` does not start another workflow run, so no author-based loop guard is needed (FR-8, NFR-6, H-7). If the push is rejected because the branch moved, the run re-fetches and restarts from step 3 with the new head (H-5, EC-13). If the commit or push is rejected by branch protection, signing rules, or a read-only token (for example, Dependabot), the run reports the failure and does not retry (H-6, EC-14). Only network errors, HTTP 429, and 5xx responses are retried, with jittered backoff and `Retry-After` support, within the deadline (EC-5, M-8). Other errors (401, 403, 404, 422) fail immediately (EC-20).
10. **Report.** The reporter runs with `if: always()` so it reports timeouts and failures too (M-9, EC-4). The job summary and annotations list updated docs, `Not Found` sections, narrative gaps, skipped docs, warnings, the file-cap warning, and any write rejection (FR-9). Values are escaped before they are written to the summary (L-4).

## Components

| Component | File | Responsibility | Requirements |
|---|---|---|---|
| Entrypoint | `src/index.ts` | Reads inputs, runs the pipeline in order, checks the 5-minute deadline between files and steps (the job-level `timeout-minutes` is a backstop), sets the exit status | NFR-5, EC-4, M-7 |
| Config loader | `src/config.ts` | Loads and validates `docsync.yml` from the base ref: module-to-doc mapping, required sections, `sourceExtensions`, duplicate mappings. Fails fast when the file is missing or invalid | FR-3, FR-4, H-3, M-4, M-5, M-15 |
| Change detector | `src/changes.ts` | Runs `git diff --name-status` on full history. Handles new-branch and unreachable bases, deletes and renames, and unsupported extensions. Applies the 50-file cap after filtering | FR-2, NFR-4, EC-1, EC-3, EC-11, EC-12, EC-19, H-4, M-3, M-10, M-12 |
| Module mapper | `src/mapping.ts` | Maps each changed source file to the doc of its nearest ancestor module with a config entry; warns on unmapped files | FR-3, EC-2, EC-18, M-6 |
| Marker parser | `src/markers.ts` | Markdown-aware scan of `<!-- docsync:start <id> -->` / `<!-- docsync:end -->` regions. Ignores fenced code. Flags malformed, nested, and duplicate regions. Records line endings and BOM | FR-5, EC-6, EC-15, EC-16, EC-17, M-1, M-13 |
| Content generator | `src/generators/` | Produces region content behind a shared interface, reading sources at the head SHA. Output is escaped. The deterministic implementation ships first and uses a pinned `typescript` version | FR-5, NFR-7, M-2, M-14, OD-1 |
| Doc renderer | `src/render.ts` | Replaces managed regions only. Writes `Not Found` inside managed regions. Creates tool-owned regions for required sections that lack one. Reports narrative gaps without writing. Preserves bytes outside markers | FR-6, FR-7, EC-7, EC-10, H-1, M-13, M-17 |
| Publisher | `src/publish.ts` | Creates one commit with the bot identity and pushes with `GITHUB_TOKEN`. On a rejected push, restarts from change detection at the new head. Retries only transient errors. Does not write to branches it cannot push to | FR-8, NFR-6, EC-5, EC-13, EC-14, EC-20, H-5, H-6, H-7, M-8 |
| Reporter | `src/report.ts` | Writes the job summary and annotations, including on failure. Escapes all values | FR-9, EC-4, M-9, L-4 |
| Retry and deadline | `src/retry.ts` | Shared helper. Retries only network errors, 429, and 5xx with jittered backoff and `Retry-After`. Shares the run's deadline budget | EC-4, EC-5, M-8 |

### Generator interface

```ts
// Sketch only; the final signature is set during implementation.
interface ContentGenerator {
  name: string;
  generate(input: {
    commitSha: string;        // head SHA; all reads come from this commit
    sourceFiles: string[];    // sorted, repo-relative paths
    regionId: string;
    requiredSection: string;
  }): Promise<string | null>; // null means no content, so the renderer writes "Not Found"
}
```

Only the deterministic generator is implemented in the first version. The renderer depends on this interface, not on a specific generator, so OD-1 can be resolved later without changing the rest of the pipeline.

## Repository Layout

```
.github/workflows/docsync.yml       # triggers, paths-ignore, concurrency, permissions, timeouts
.github/workflows/docsync-dist.yml  # rebuilds dist/ and fails if it differs from the committed file (M-16)
src/                                # components listed above
dist/index.js                       # bundled action output (committed)
docsync.yml                         # module-to-doc mapping, required sections, sourceExtensions
docs/                               # managed Markdown docs
```

## Tech Stack

| Concern | Choice | Reason |
|---|---|---|
| Runtime | Node.js 20 LTS | Supported by GitHub Actions runners |
| Language | TypeScript | Typed contracts between components; the TypeScript compiler API is also used by the generator |
| Action wiring | `@actions/core`, `@actions/github` | Official toolkit for inputs, outputs, and job summaries |
| Source analysis | `typescript` compiler API, pinned to an exact version | Reads exports and signatures without secrets or network calls. A pinned version keeps output deterministic (NFR-7, M-14) |
| Config parsing | `yaml` | Parses `docsync.yml` from the base ref; validated by a small schema check |
| Git operations | git CLI on a full-history checkout | Computes `base...head` diffs and creates one commit per run with the bot identity (M-11, H-4) |
| Bundling | `@vercel/ncc` | Produces one `dist/index.js`, so the action needs no `npm install` at runtime. A CI check fails if the committed bundle is stale (M-16) |
| Testing | Vitest with fixture repositories | Covers EC-1 through EC-20, plus CRLF and BOM preservation, code-fence markers, duplicate markers, escaping, generator determinism, and a rejected-push restart |

No secrets are required for the deterministic generator. If the LLM generator is chosen later, its key is stored as a repository secret, is never logged, and is used only in that generator (NFR-3).

## Workflow Permissions

- Triggers: `push` and `pull_request`, with `paths-ignore: docs/**`. The `paths-ignore` filter is a second guard against re-runs, after the `GITHUB_TOKEN` behavior (H-7).
- Concurrency: `group: docsync-${{ github.ref }}` with `cancel-in-progress: false` (H-5).
- Write job: `if: github.event_name == 'push' || github.event.pull_request.head.repo.full_name == github.repository`. Fork PRs do not run it (H-2, NFR-2, EC-8). It has `contents: write`, `timeout-minutes` set as a backstop above the 5-minute tool deadline (M-7), and `fetch-depth: 0` (H-4).
- Dependabot PRs: the token is read-only, so the write job runs in report-only mode and does not attempt a write (H-6, EC-14).
- Config is read from the base ref in the write job (H-3).
- No author-based loop guard and no `[docsync skip]` marker. The run relies on the `GITHUB_TOKEN` push behavior and the `paths-ignore` filter (H-7).
- All other jobs default to `contents: read` (NFR-1).

## Review Resolutions

These resolve the High and Medium findings in [design-review.md](./design-review.md). Items marked **provisional** use the review's recommended default and need your confirmation.

| Finding | Resolution |
|---|---|
| H-1 `Not Found` placement | Provisional. `Not Found` is written only inside managed regions. Narrative gaps are reported, not written. Required sections get tool-owned regions. |
| H-2 Fork report job | Provisional. Removed for v1. Fork PRs do not run the tool. |
| H-3 Trust boundary | Config and the managed doc list come from the base ref. |
| H-4 Diff base | Full-history checkout. Unreachable or all-zero bases are handled explicitly. |
| H-5 Push race | Concurrency group. A rejected push restarts from the new head. |
| H-6 Write target | Commits go to the branch that triggered the run. Protection, signing, and read-only-token rejections are reported, not retried. Dependabot runs in report-only mode. |
| H-7 Loop guard | Push with `GITHUB_TOKEN`, plus `paths-ignore`. No author check and no skip marker. |
| M-1 to M-17 | Resolved in the data flow, component table, and workflow sections above. M-10 (cap) is provisional: a neutral warning, and the check passes. |

## Open Items

1. **OD-1, content generation.** Deterministic is recommended. The renderer and pipeline do not depend on the choice.
2. **Provisional decisions.** H-1, H-2, and M-10 need your confirmation. If you choose differently, the affected steps in the data flow change.
3. **Requirements sync.** [requirements.md](./requirements.md) is not yet updated. FR-1, FR-6, FR-7, NFR-2, NFR-4, EC-3, EC-7, and EC-8 need to match this document. New requirements are needed for EC-9 to EC-20 and for the trust, concurrency, and timeout behavior above.
