# Automated Documentation Sync: Requirements

## User Story

As a developer, whenever code changes are pushed or a pull request is opened, I want an Automated Documentation Sync tool to inspect the changed source files, update the corresponding Markdown documentation, and flag any missing required sections as `Not Found` without overwriting manually written narrative sections.

## Scope and Assumptions

- The tool runs as a GitHub Action implemented in Node.js / TypeScript.
- Documentation is organized one Markdown file per source module (folder).
- The repository currently contains no source code. Requirements below apply to the tool and to the docs it maintains.

## Open Decisions

- **OD-1: Content generation method.** Not decided. Options are:
  - Deterministic: derive content from the TypeScript compiler API (exports, signatures) and write it into marked regions. This is the recommended option.
  - LLM-assisted: send the diff to a model to draft marked regions. This requires a secret and an external data path.
  - Until decided, no requirement in this document depends on the choice.
- **Confirmed decisions (from the design review):**
  - H-1: `Not Found` is written only inside managed regions. Narrative gaps are reported, not written.
  - H-2: No fork report job in v1. Fork PRs do not run the write job.
  - M-10: Above 50 source files, the run posts a neutral warning and passes. No docs are written.
- **Open decision: check result on rejected writes (H-6).** Whether a rejected write fails or passes the check is not yet decided. This document requires only that the failure is reported and not retried.

## Functional Requirements

- **FR-1: Trigger on change.** The tool runs on `push` and `pull_request` events for branches in the same repository. Pushes to `docs/**` only do not trigger it.
- **FR-2: Changed-file detection.** The tool identifies source files changed in the triggering push or pull request using `git diff --name-status base...head` on a full-history checkout. Added, modified, deleted, and renamed files are included. For a new branch, the base is the merge base with the default branch. Only files matching the configured `sourceExtensions` are processed.
- **FR-3: Module mapping.** Each changed source file maps to the Markdown document of its nearest ancestor module that has a configuration entry. The mapping is defined by the project's configuration.
- **FR-4: Required sections.** Required sections for each document are listed in the mapping configuration.
- **FR-5: Managed regions.** Auto-generated content is written only between `<!-- docsync:start <id> -->` and `<!-- docsync:end -->` markers. Generated text is escaped so it cannot contain marker-like strings or raw HTML. Manual edits inside managed regions are overwritten on the next run.
- **FR-6: Narrative protection.** Content outside managed markers is never modified, added, removed, or reordered by the tool. Bytes outside markers, line endings, and any UTF-8 BOM are preserved.
- **FR-7: Missing sections.** When a required section has no managed region, the tool creates a tool-owned managed region for it in the document. When a required section's managed region is empty, the tool writes `Not Found` inside that region. The tool does not guess content, following the project rule in `.github/copilot-instructions.md`. If a required narrative section (outside markers) is absent or empty, the tool reports the gap and writes nothing into it.
- **FR-8: Single commit.** The tool commits all documentation updates from one run as a single commit per push, with the GitHub Actions bot identity, and pushes with `GITHUB_TOKEN`. If the push is rejected because the branch moved, the run re-fetches and regenerates from the new head before committing again. If the commit or push is rejected by branch protection, signing rules, or a read-only token, the run reports the failure and does not retry.
- **FR-9: Run report.** Each run reports the documents updated, the sections marked `Not Found`, narrative gaps, skipped documents, warnings, the file-cap warning, and any rejected write. The report is written even when the run fails or times out.
- **FR-10: Trusted configuration.** The mapping configuration (`docsync.yml`) and the list of managed documents are read from the base branch, not from the pull request head. A missing or invalid configuration fails the run with an annotation and writes nothing.

## Non-Functional Requirements

- **NFR-1: Least privilege (security).** The workflow requests only the permissions it needs. Read access is used for analysis. Write access is limited to committing documentation. Runs with a read-only token (for example, Dependabot) do not attempt a write.
- **NFR-2: Trust boundary (security).** Pull requests from forks do not run the write job and receive no write access. No fork report job exists in v1. Configuration is read from the base branch (FR-10), so a pull request cannot change the write targets.
- **NFR-3: No secret exposure (security).** API keys, tokens, and secrets are never printed, logged, or committed, in line with `.github/copilot-instructions.md`. Values written to the job summary are escaped.
- **NFR-4: Changeset limit (performance).** The 50-file limit applies to source files after filtering. Above 50, the run writes no documents, posts a neutral warning annotation, and passes.
- **NFR-5: Run timeout (performance).** The tool's own work is limited to 5 minutes. The deadline is checked between files and steps. The job has a `timeout-minutes` backstop above the 5-minute budget. Checkout time is not counted against the budget.
- **NFR-6: Commit frequency (performance).** A single run creates at most one documentation commit per push. Output is computed in memory and written only after every step succeeds.
- **NFR-7: Determinism (reliability).** Given the same source and configuration, the tool produces the same documentation output. The `typescript` version is pinned, inputs are sorted, and paths are repository-relative.
- **NFR-8: Concurrency safety (reliability).** Runs for the same ref are serialized. A run never publishes documentation generated from a stale head.
- **NFR-9: Retry policy (reliability).** Only network errors, HTTP 429, and 5xx responses are retried. Retries use jittered backoff, honor `Retry-After`, and stay within the run's deadline. The maximum is 3 retries. Other errors fail immediately.

## Edge Cases

| ID | Condition | Required behavior |
|----|-----------|-------------------|
| EC-1 | Empty repository, no commits, or no changed source files | Exit successfully as a no-op. No commit is created. A single commit is compared against the empty tree. |
| EC-2 | Changed file has no mapped document | Emit a warning. Do not create a document automatically. |
| EC-3 | Changeset exceeds 50 source files after filtering | Write no documents. Post a neutral warning annotation. The check passes (NFR-4). |
| EC-4 | Run exceeds the 5-minute budget | Stop the run before any write, report the timeout, and make no partial commit. The report still runs (FR-9). |
| EC-5 | Transient API error (network, 429, 5xx) | Retry up to 3 times with jittered backoff and `Retry-After` support. If all retries fail, fail the job and make no partial commit (NFR-9). |
| EC-6 | Malformed docsync markers (unbalanced, nested, or duplicate IDs) | Skip that document, emit a warning, and leave the file unchanged. |
| EC-7 | Required section missing or empty | No managed region: create a tool-owned region. Empty managed region: write `Not Found` (FR-7). Narrative section: report the gap, write nothing. |
| EC-8 | Pull request from a fork | Do not run the write job. No report job in v1 (NFR-2). |
| EC-9 | `docsync.yml` missing, unparseable, schema-invalid, or has duplicate doc mappings | Fail with a clear annotation. Write nothing (FR-10). |
| EC-10 | Configured doc file does not exist | Report an error for that entry. Do not create the file. |
| EC-11 | Source file deleted or renamed | Regenerate affected regions from remaining sources. Renames are a delete plus an add. Warn when a module has no sources left. |
| EC-12 | Shallow checkout, unreachable base SHA, or all-zero base (new branch) | Compute the diff against the correct base, or fail clearly. An unreachable base is never treated as "no changes." |
| EC-13 | Push rejected because the branch moved | Re-fetch, regenerate from the new head, and recommit. Do not retry the push alone (FR-8, NFR-8). |
| EC-14 | Commit or push rejected by branch protection, signing rules, or a read-only token (for example, Dependabot) | Report the failure in the job summary and annotations. Do not retry. |
| EC-15 | Marker inside a fenced or indented code block, or marker-like text in generated content | Ignore markers inside code blocks. Escape marker-like text in generated content (FR-5). |
| EC-16 | Nested regions or duplicate region IDs | Treat as malformed (EC-6). Skip that document with a warning. |
| EC-17 | CRLF line endings or a UTF-8 BOM | Preserve both exactly (FR-6). |
| EC-18 | Nested module folders | Map to the nearest ancestor module with a config entry (FR-3). |
| EC-19 | Changed files with an unsupported extension | Ignore them for documentation and list them in the report. |
| EC-20 | Non-retryable API error (401, 403, 404, 422) | Fail immediately without retrying. Make no partial commit. |
