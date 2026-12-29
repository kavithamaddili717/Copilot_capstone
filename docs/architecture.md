# Automated Documentation Sync: Architecture

This document describes the architecture for the Automated Documentation Sync tool. It implements the functional and non-functional requirements in [requirements.md](./requirements.md).

## Overview

The tool is a GitHub Action written in Node.js / TypeScript. It runs on `push` and same-repo `pull_request` events. Fork PRs do not run the tool (NFR-2, EC-8). It reads changed source files, updates the managed regions of the matching Markdown docs, marks missing required sections as `Not Found` inside managed regions, and commits the result with the `GITHUB_TOKEN`.

The tool is split into two workflows so that code from a pull request never runs with write access:

- **Check workflow** (`docsync-check.yml`): read-only. Computes the rendered docs and uploads them as an artifact. It never pushes.
- **Publish workflow** (`docsync-publish.yml`): triggered by `workflow_run` after a successful check. It runs the default-branch version of the tool, has `contents: write`, and applies only the validated artifact files.

The central design rule: **all documentation output is computed in memory first and written only after every step succeeds.** This prevents partial commits (EC-4, EC-5). One exception is defined in step 5: a per-doc content error skips only that doc, and the rest of the run still completes. Infrastructure errors abort the whole run.

## Component Diagram

```mermaid
flowchart LR
    EV[GitHub event<br/>push / pull_request] --> CHK

    subgraph Check [Check workflow, read-only token]
        CHK[Entrypoint<br/>index.ts] --> CFG[Config loader<br/>config.ts]
        CHK --> CHG[Change detector<br/>changes.ts]
        CFG --> MAP[Module mapper<br/>mapping.ts]
        CHG --> MAP
        MAP --> MRK[Marker parser<br/>markers.ts]
        MRK --> GEN[Content generator<br/>generators/]
        GEN --> REN[Doc renderer<br/>render.ts]
        REN --> GATE{Gate<br/>no fatal error}
    end

    GATE -->|upload artifact<br/>rendered files + manifest| ART[(Artifact)]
    ART -->|workflow_run| PUBW

    subgraph Publish [Publish workflow, write token, base-branch code]
        PUBW[Validator<br/>manifest and paths] --> PUB[Publisher<br/>publish.ts]
        PUB --> RPT[Reporter<br/>report.ts]
    end

    PUB --> REPO[(Repository<br/>docs/*.md + commit)]
    CHG --> GIT[(git diff base...head<br/>full history)]
    CFG --> YML[(docsync.yml at base)]
    RPT --> SUM[(Job summary<br/>and annotations)]
```

## Data Flow

1. **Trigger.** `docsync-check.yml` runs on `push` (tags ignored) and `pull_request`. The workflow has no `paths-ignore`, so it always reports a check result. Docs-only changes end as a no-op (NM-10). `concurrency` uses `group: docsync-check-${{ github.event.pull_request.head.ref || github.ref_name }}` with `cancel-in-progress: false` (H-5, NH-3). Fork PRs are skipped with `if: github.event_name == 'push' || github.event.pull_request.head.repo.full_name == github.repository` (H-2, NFR-2, EC-8).
2. **Resolve inputs per event.** For `pull_request`, the base is `pull_request.base.sha` and the head is `pull_request.head.sha` (NH-2). For `push`, the base is `github.event.before` and the head is `github.sha`. If `before` is all zeros, the base is handled as a new branch (step 3). Config is read from the base commit with `git show <base>:docsync.yml`, never from the working tree (H-3, NM-11). The tool also fetches the default branch explicitly with `git fetch origin +refs/heads/<default>:refs/remotes/origin/<default>`. If that fetch fails, the run stops with a clear error. Config loading validates module-to-doc mappings, required sections, `sourceExtensions`, and duplicate doc mappings (M-5). A missing or invalid config fails the run with an annotation and writes nothing (M-4, EC-9).
3. **Detect changes.** The check workflow checks out with `fetch-depth: 0` and `persist-credentials: false` (NM-7). The change detector runs `git diff --name-status -z -M base...head` with argv arrays, never through a shell (NM-8, NM-3). Two-path rows (`R`, `C`) are parsed explicitly, so both old and new paths are read. For a new branch, the base is the merge base with the default branch. An unreachable base fails the run with a clear error and is never treated as "no changes" (H-4, EC-12). A single commit on an existing branch is compared with its parent (`before`), not the empty tree (I-4). Only a root commit (no parent) is compared with the empty tree (EC-1, M-12). Deleted and renamed files are included (M-3, EC-11). Only files matching `sourceExtensions` are kept (old or new path for renames). Other changed files are listed in the report (M-15, EC-19). The 50-file cap applies after filtering. Above 50, the run stops and posts a neutral warning annotation, and the check passes (NFR-4, EC-3, M-10). No source changes, or no commits at all, is a no-op.
4. **Map to docs.** Each changed source file maps to the doc of its nearest ancestor module that has a config entry (M-6, EC-18). Unmapped files produce a warning and are skipped (FR-3, EC-2).
5. **Parse docs.** The marker parser reads each doc at the head commit (the docs the PR is changing). It ignores markers inside fenced code, indented code blocks, and inline code spans (M-1, NM-1, EC-15). A marker counts only when it is a standalone HTML comment line. Nested regions and duplicate IDs are malformed (EC-16). A malformed doc is skipped with a warning, and the other docs still render (FR-5, EC-6). This is the only per-doc skip; all other infrastructure errors abort the run (see step 8). The parser records line endings and BOM so they can be preserved (M-13, EC-17).
6. **Generate content.** The content generator reads sources at the head commit SHA using `git ls-tree -r --name-only <head>` filtered to the module path, sorted, and repo-relative (NH-5, M-14). It is given the module's full file set, not only the changed files. Changed files decide which docs to regenerate. Symlinks and non-blob entries (mode 120000, submodules) are rejected. Blobs are read with `git show <head>:<path>` (NM-8). Generated text cannot contain the substring `docsync:`. If generated text does, that region is written as `Not Found` and a warning is reported (NM-2). Signatures are rendered inside code spans or fences. The default deterministic generator uses a pinned `typescript` version (FR-5, NFR-7).
7. **Render.** The renderer replaces only managed regions. A required section that is missing or empty inside its managed region is written as `Not Found` (FR-7, EC-7). A "section" is a Markdown ATX heading (levels 2 to 6) whose text equals the configured section name after trimming, matched case-sensitively. If the heading is absent, a new tool-owned managed region is appended to the doc. If the heading is present but has no managed region, the renderer reports a narrative gap and writes nothing (I-7, H-1, FR-6). Narrative text outside markers is never written to. A configured doc file that does not exist is an error and is not created (EC-10). Bytes outside markers, line endings, and the BOM are preserved (M-13). Manual edits inside managed regions are overwritten on the next run (M-17). If the rendered output is byte-identical to the head version, no commit is made and the report states "no changes" (NM-4, NFR-6).
8. **Gate.** All rendered output is held in memory. The check workflow writes files only to a staging directory. An infrastructure error (deadline exceeded, exhausted retries, or a non-retryable API error) fails the check and uploads no artifact (NFR-5, EC-4, EC-5, EC-20). The job exits successfully only if the artifact is produced. The gate is the only path to the artifact.
9. **Publish.** `docsync-publish.yml` runs on `workflow_run` with `types: [completed]` and `contents: write`. It runs only if the check workflow concluded `success`, the triggering event was `push` or a same-repo `pull_request`, and the actor is not `dependabot[bot]` (H-6, I-2). Dependabot runs are report-only: the publisher reports the rendered result and does not push. The publish job checks out the **default branch** (base code) with `persist-credentials: false`. It downloads the artifact and validates the manifest. Only files under configured managed doc paths are allowed. Symlinks, absolute paths, and `..` segments are rejected (NH-1, NM-8). The publisher writes the validated files and creates one commit with the GitHub Actions bot identity. It pushes to `workflow_run.head_branch` using the token passed through `http.extraheader` in an environment variable, not in the URL (NM-7). Before pushing, the publisher checks that the branch head still equals `workflow_run.head_sha`. If it does not, the run reports "stale" and exits without writing. The newer run for the new head handles the update, so no restart loop exists (NH-4, NM-5). A push made with `GITHUB_TOKEN` does not start another workflow run, so no author-based loop guard is needed (FR-8, NFR-6, H-7). Git push failures are classified from exit code and stderr. Non-fast-forward is "stale" (step above). Protection, signing, and permission rejections are reported and not retried (H-6, EC-14). Network errors, HTTP 429, and 5xx responses are retried up to 3 attempts total, with jittered backoff and `Retry-After` support, within the deadline (EC-5, M-8, I-8). Other errors fail immediately (EC-20). Every git command has a timeout of `min(remaining deadline, 60s)` (NM-6). Stderr is redacted of the token before it reaches the report (NM-7).
10. **Report.** The reporter runs in both workflows with `if: always()` so it reports timeouts and failures too (M-9, EC-4). The job summary and annotations list updated docs, `Not Found` sections, narrative gaps, skipped docs, warnings, the file-cap warning, "stale" and "no changes" outcomes, and any write rejection (FR-9). Values are escaped before they are written to the summary (L-4). Untrusted values (branch names, file paths, stderr) are passed through `env:`, never interpolated into `run:` scripts (NM-8).

## Components

| Component | File | Responsibility | Requirements |
|---|---|---|---|
| Check entrypoint | `src/index.ts` | Reads inputs, resolves base and head per event, runs the check pipeline in order, checks the 5-minute deadline between files and steps, uploads the artifact, sets the exit status. Read-only | NFR-5, EC-4, M-7, NH-2 |
| Publish entrypoint | `src/publish-main.ts` | Runs from `workflow_run` with the default-branch code. Validates the artifact manifest, applies files, commits, and pushes | NH-1, NH-4, NM-5 |
| Config loader | `src/config.ts` | Loads and validates `docsync.yml` from the base commit (`git show`). Validates module-to-doc mapping, required sections, `sourceExtensions`, and duplicate mappings. Fails fast when the file is missing or invalid | FR-3, FR-4, H-3, M-4, M-5, M-15, NM-11 |
| Change detector | `src/changes.ts` | Runs `git diff --name-status -z -M` on full history. Parses two-path rows. Handles new-branch, root-commit, and unreachable bases, deletes and renames, and unsupported extensions. Applies the 50-file cap after filtering | FR-2, NFR-4, EC-1, EC-3, EC-11, EC-12, EC-19, H-4, I-4, M-3, M-10, M-12, NM-3 |
| Module mapper | `src/mapping.ts` | Maps each changed source file to the doc of its nearest ancestor module with a config entry; warns on unmapped files | FR-3, EC-2, EC-18, M-6 |
| Marker parser | `src/markers.ts` | Markdown-aware scan of `<!-- docsync:start <id> -->` / `<!-- docsync:end -->` regions. Ignores fenced code, indented code, and inline code. Flags malformed, nested, and duplicate regions. Records line endings and BOM | FR-5, EC-6, EC-15, EC-16, EC-17, M-1, M-13, NM-1 |
| Content generator | `src/generators/` | Produces region content behind a shared interface, reading the full module file set at the head SHA. Output is checked for `docsync:` and escaped. The deterministic implementation ships first and uses a pinned `typescript` version | FR-5, NFR-7, M-2, M-14, NH-5, NM-2, NM-8, OD-1 |
| Doc renderer | `src/render.ts` | Replaces managed regions only. Writes `Not Found` inside managed regions. Creates tool-owned regions only when the section heading is absent. Reports narrative gaps without writing. Preserves bytes outside markers. Skips the commit when output is unchanged | FR-6, FR-7, EC-7, EC-10, H-1, I-7, M-13, M-17, NM-4 |
| Artifact validator | `src/artifact.ts` | Validates the manifest from the check run: head SHA, branch, and file list. Allows only managed doc paths. Rejects symlinks, absolute paths, and `..` | NH-1, NM-8 |
| Publisher | `src/publish.ts` | Creates one commit with the bot identity and pushes to the triggering branch with `GITHUB_TOKEN`. Reports "stale" when the head moved and does not restart. Classifies git errors from exit code and stderr. Retries only transient errors, up to 3 attempts. Does not push for Dependabot | FR-8, NFR-6, EC-5, EC-13, EC-14, EC-20, H-5, H-6, H-7, I-8, NH-4, NM-5, NM-7 |
| Reporter | `src/report.ts` | Writes the job summary and annotations, including on failure. Escapes all values | FR-9, EC-4, M-9, L-4 |
| Retry and deadline | `src/retry.ts` | Shared helper. Retries only network errors, 429, and 5xx with jittered backoff and `Retry-After`. Shares the run's deadline budget. Gives each git call a timeout of `min(remaining, 60s)` | EC-4, EC-5, M-8, NM-6 |


### Generator interface

```ts
// Sketch only; the final signature is set during implementation.
interface ContentGenerator {
  name: string;
  generate(input: {
    commitSha: string;        // head SHA; all reads come from this commit
    sourceFiles: string[];    // full module file set at commitSha, sorted, repo-relative (not only changed files)
    regionId: string;
    requiredSection: string;
  }): Promise<string | null>; // null means no content, so the renderer writes "Not Found"
}
```

Only the deterministic generator is implemented in the first version. The renderer depends on this interface, not on a specific generator, so OD-1 can be resolved later without changing the rest of the pipeline.

## Repository Layout

```
.github/workflows/docsync-check.yml    # read-only: push and pull_request, computes docs, uploads artifact
.github/workflows/docsync-publish.yml  # workflow_run: contents: write, default-branch code, validated files only
.github/workflows/docsync-dist.yml     # rebuilds dist/ and fails if it differs from the committed file (M-16)
src/                                   # components listed above
dist/index.js                          # bundled action output (committed)
docsync.yml                            # module-to-doc mapping, required sections, sourceExtensions
docs/                                  # managed Markdown docs (paths come from docsync.yml)
```

## Tech Stack

| Concern | Choice | Reason |
|---|---|---|
| Runtime | Node.js 20 LTS | Supported by GitHub Actions runners |
| Language | TypeScript | Typed contracts between components; the TypeScript compiler API is also used by the generator |
| Action wiring | `@actions/core`, `@actions/github` | Official toolkit for inputs, outputs, and job summaries |
| Source analysis | `typescript` compiler API, pinned to an exact version | Reads exports and signatures without secrets or network calls. A pinned version keeps output deterministic (NFR-7, M-14) |
| Config parsing | `yaml` | Parses `docsync.yml` from the base commit (`git show`); validated by a small schema check |
| Git operations | git CLI on a full-history checkout | Computes `base...head` diffs and creates one commit per run with the bot identity (M-11, H-4) |
| Bundling | `@vercel/ncc` | Produces one `dist/index.js`, so the action needs no `npm install` at runtime. A CI check fails if the committed bundle is stale (M-16) |
| Testing | Vitest with fixture repositories | Covers EC-1 through EC-20, plus CRLF and BOM preservation, code-fence and inline-code markers, duplicate markers, escaping, generator determinism, stale-head handling, and the unchanged-output no-op |

No secrets are required for the deterministic generator. If the LLM generator is chosen later, its key is stored as a repository secret, is never logged, and is used only in that generator (NFR-3).

## Workflow Permissions

- Top level of every workflow: `permissions: {}` (NM-9). Permissions are granted per job only.
- **`docsync-check.yml`**: triggers `push` (tags ignored) and `pull_request`. No `paths-ignore` (NM-10). Job permissions `contents: read`. Checkout uses `persist-credentials: false` and `fetch-depth: 0`. Concurrency: `group: docsync-check-${{ github.event.pull_request.head.ref || github.ref_name }}`, `cancel-in-progress: false` (H-5, NH-3). Uses `timeout-minutes: 10` as a backstop above the 5-minute tool deadline (M-7, I-11). Uploads the artifact with the manifest (head SHA, head branch, file list with content hashes).
- **Code source for the check job.** For `pull_request`, the job checks out `pull_request.base.sha` for code and reads the head only as git data (NH-1). For `push`, it checks out `github.sha`. Push requires write access, and the job has no write token and no secrets.
- **`docsync-publish.yml`**: triggers `workflow_run` on `docsync-check`, `types: [completed]`. Job permissions `contents: write`, with `timeout-minutes: 10`. Concurrency: `group: docsync-publish-${{ github.event.workflow_run.head_branch }}`, `cancel-in-progress: false` (NH-3). Conditions: `github.event.workflow_run.conclusion == 'success'`, the triggering event is `push` or a same-repo `pull_request`, and the actor is not `dependabot[bot]` (H-2, H-6, I-2). Fork PRs never reach this job.
- Publish checks out the **default branch** (base code) and never executes code from the PR head (NH-1). It downloads the artifact as data and validates it (step 9).
- Dependabot runs are report-only: the publish job posts the summary and does not push (H-6, I-2, EC-14).
- Config is read from the base commit in the check job (H-3). Publish does not read config from the head.
- No author-based loop guard and no skip marker. The run relies on the `GITHUB_TOKEN` push behavior, so the publish push does not trigger another run (H-7).
- `docsync-dist.yml`: `contents: read`, rebuilds `dist/` and fails on drift (M-16, NM-9).
- Workflows never interpolate branch names or other PR-controlled values into `run:`. They pass them through `env:` (NM-8).

## Review Resolutions

These resolve the High and Medium findings from the design review. Items marked **provisional** use the recommended default and need your confirmation.

| Finding | Resolution |
|---|---|
| H-1 `Not Found` placement | Confirmed. `Not Found` is written only inside managed regions. Narrative gaps are reported, not written (step 7). |
| H-2 Fork report job | Confirmed. Removed for v1. Fork PRs do not run the tool (steps 1, 9). |
| H-3 Trust boundary | Config comes from the base commit. Code for PR checks comes from the base SHA. Publish runs default-branch code and never executes PR code (NH-1, steps 2, 9). |
| H-4 Diff base | Full-history checkout. Unreachable bases fail the run. New branches use the merge base with the default branch (step 3). |
| H-5 Push race | Check and publish have branch-keyed concurrency groups. A moved head is reported as "stale" and not restarted (steps 1, 9). |
| H-6 Write target and failure policy | **Still open (provisional).** Recommended default: a protection, signing, or permission rejection is reported with a warning and the check passes. Dependabot runs are report-only (steps 9, Workflow Permissions). See Open Items. |
| H-7 Loop guard | Push with `GITHUB_TOKEN`, which does not trigger another run. `paths-ignore` removed so the check always reports (NM-10). |
| NH-1 to NH-5 | Fixed by the two-workflow split, per-event inputs, branch-keyed concurrency, classified git errors, and full-module generator input (steps 2, 6, 9, Workflow Permissions). |
| NH-6 | Fixed. H-6 is open and not marked resolved. Dependabot behavior is defined. |
| M-1 to M-17, NM-1 to NM-12 | Each is resolved in the data flow, component table, or workflow section. M-10 (cap) is confirmed: a neutral warning, and the check passes. |
| I-4, I-7, I-8, I-11 | Single-commit base, section location rule, 3-attempt retry cap, and timeout values are defined in steps 3, 7, 9, and Workflow Permissions. |

## Open Items

1. **OD-1, content generation.** Deterministic is recommended. The renderer and pipeline do not depend on the choice.
2. **H-6, failure policy.** Should a rejected write (protection, signing, or permission) fail or pass the check? Recommended: pass with a warning (provisional).
3. **Per-doc exception.** Step 5 and step 8 define one exception to all-or-nothing writes: a malformed or failed doc is skipped, and the rest are written. [requirements.md](./requirements.md) must be updated to match (NFR-6 and EC-6).
4. **Requirements sync.** [requirements.md](./requirements.md) still describes the single-workflow design in places. It needs alignment with the check and publish split. It is not yet updated.
