# Automated Documentation Sync: Architecture

This document describes the architecture for the Automated Documentation Sync tool. It implements the functional and non-functional requirements in [requirements.md](./requirements.md).

## Overview

The tool is a GitHub Action written in Node.js / TypeScript. It runs on `push` and `pull_request` events. It reads changed source files, updates the managed regions of the matching Markdown docs, marks missing required sections as `Not Found`, and commits the result.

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
    CHG --> GH[(GitHub API)]
    CFG --> YML[(docsync.yml)]
    RPT --> SUM[(Job summary<br/>and annotations)]
```

## Data Flow

1. **Trigger.** A `push` or same-repo `pull_request` event starts the workflow. A fork guard routes fork PRs to a read-only report job (NFR-2, EC-8).
2. **Loop guard.** If the head commit was created by the docs bot or contains `[docsync skip]`, the run exits as a no-op (see Open Items).
3. **Load config.** The config loader reads `docsync.yml`, validates module-to-doc mappings and required sections per doc (FR-3, FR-4).
4. **Detect changes.** The change detector lists files changed between base and head, keeps source files, and stops with a manual-review flag if there are more than 50 (FR-2, NFR-4, EC-3). If nothing changed, the run exits as a no-op (EC-1).
5. **Map to docs.** Each changed source file is mapped to the Markdown doc for its module folder. Unmapped files produce a warning and are skipped (FR-3, EC-2).
6. **Parse docs.** For each target doc, the marker parser reads the managed regions. Malformed or unbalanced markers cause that doc to be skipped with a warning (FR-5, EC-6).
7. **Generate content.** The content generator produces text for each managed region through a common interface. The default is deterministic, based on the TypeScript compiler API (FR-5, NFR-7).
8. **Render.** The renderer replaces only the managed regions. Missing or empty required sections are written as `Not Found` (FR-6, FR-7, EC-7). Text outside markers is copied byte-for-byte.
9. **Gate.** All rendered output is held in memory. Any fatal error (timeout, exhausted retries, unrecoverable generator error) stops the run here with no files written (NFR-5, EC-4, EC-5).
10. **Publish.** Changed docs are staged and committed as one commit per run (FR-8, NFR-6). Git and API calls retry up to 3 times with backoff (EC-5).
11. **Report.** The reporter writes the job summary and annotations: updated docs, `Not Found` sections, warnings, and any timeout or review flags (FR-9).

## Components

| Component | File | Responsibility | Requirements |
|---|---|---|---|
| Entrypoint | `src/index.ts` | Reads inputs, runs the pipeline in order, enforces the overall 5-minute deadline, sets the exit status | NFR-5 |
| Config loader | `src/config.ts` | Loads and validates `docsync.yml`: module-to-doc mapping and required sections | FR-3, FR-4 |
| Change detector | `src/changes.ts` | Lists changed files for the event, filters to source files, applies the 50-file cap | FR-2, NFR-4, EC-1, EC-3 |
| Module mapper | `src/mapping.ts` | Maps each changed source file to its module doc; warns on unmapped files | FR-3, EC-2 |
| Marker parser | `src/markers.ts` | Finds `<!-- docsync:start <id> -->` / `<!-- docsync:end -->` regions; detects malformed markers | FR-5, EC-6 |
| Content generator | `src/generators/` | Produces region content behind a shared interface. Deterministic implementation ships first; an LLM implementation can be added later | FR-5, NFR-7, OD-1 |
| Doc renderer | `src/render.ts` | Replaces managed regions only; writes `Not Found` for missing or empty required sections | FR-6, FR-7, EC-7 |
| Publisher | `src/publish.ts` | Stages changed docs and creates one commit per run; retries transient failures | FR-8, NFR-6, EC-5 |
| Reporter | `src/report.ts` | Writes the job summary and annotations | FR-9 |
| Retry and timeout | `src/retry.ts` | Shared backoff and deadline helper used by the change detector, generator, and publisher | EC-4, EC-5 |

### Generator interface

```ts
// Sketch only; the final signature is set during implementation.
interface ContentGenerator {
  name: string;
  generate(input: {
    sourceFiles: string[];
    regionId: string;
    requiredSection: string;
  }): Promise<string | null>; // null means no content, so the renderer writes "Not Found"
}
```

Only the deterministic generator is implemented in the first version. The renderer depends on this interface, not on a specific generator, so OD-1 can be resolved later without changing the rest of the pipeline.

## Repository Layout

```
.github/workflows/docsync.yml   # triggers, fork guard, job permissions
src/                            # components listed above
dist/index.js                   # bundled action output (committed)
docsync.yml                     # module-to-doc mapping and required sections
docs/                           # managed Markdown docs
```

## Tech Stack

| Concern | Choice | Reason |
|---|---|---|
| Runtime | Node.js 20 LTS | Supported by GitHub Actions runners |
| Language | TypeScript | Typed contracts between components; the TypeScript compiler API is also used by the generator |
| Action wiring | `@actions/core`, `@actions/github` | Official toolkit for inputs, outputs, and job summaries |
| Source analysis | `typescript` compiler API | Reads exports and signatures without secrets or network calls (deterministic, NFR-7) |
| Config parsing | `yaml` | Parses `docsync.yml`; validated by a small schema check |
| Git operations | git CLI on the checked-out repo | Simple way to create a single commit per run |
| Bundling | `@vercel/ncc` | Produces one `dist/index.js`, so the action needs no `npm install` at runtime |
| Testing | Vitest with fixture repositories | Covers EC-1 through EC-8 directly |

No secrets are required for the deterministic generator. If the LLM generator is chosen later, its key is stored as a repository secret, is never logged, and is used only in that generator (NFR-3).

## Workflow Permissions

- Triggers: `push` and `pull_request`, with a `paths` filter so doc-only changes do not re-trigger the workflow.
- Write job: runs only when `github.event.pull_request.head.repo.full_name == github.repository` or for `push`. It has `contents: write`.
- Report job: runs for fork PRs. It has `contents: read` and produces a summary without commits (NFR-2, EC-8).
- All other jobs default to `contents: read` (NFR-1).

## Open Items

1. **Loop guard.** The docs commit is itself a push. The workflow must skip runs whose head commit is authored by the docs bot or contains `[docsync skip]`. Confirm the exact marker and bot identity.
2. **Fork wording.** NFR-2 says fork PRs are "not processed for commits," and EC-8 says "report only." This document treats them as the same behavior: a read-only report with no commit. Confirm.
3. **OD-1, content generation.** Deterministic is recommended. The renderer and pipeline do not depend on the choice.
