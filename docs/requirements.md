# Automated Documentation Sync: Requirements

## User Story

As a developer, whenever code changes are pushed or a pull request is opened, I want an Automated Documentation Sync tool to inspect the changed source files, update the corresponding Markdown documentation, and flag any missing required sections as `Not Found` without overwriting manually written narrative sections.

## Scope and Assumptions

- The tool runs as a GitHub Action implemented in Node.js / TypeScript.
- Documentation is organized one Markdown file per source module (folder).
- The repository currently contains no source code. Requirements below apply to the tool and to the docs it maintains.

## Open Decisions

- **OD-1: Content generation method.** Not decided. Options are:
  - Deterministic: derive content from the TypeScript compiler API (exports, signatures) and write it into marked regions.
  - LLM-assisted: send the diff to a model to draft marked regions. This requires a secret and an external data path.
  - Until decided, no requirement in this document depends on the choice.

## Functional Requirements

- **FR-1: Trigger on change.** The tool runs on `push` and `pull_request` events for branches in the same repository.
- **FR-2: Changed-file detection.** The tool identifies source files changed in the triggering push or pull request.
- **FR-3: Module mapping.** Each changed source file maps to the Markdown document for its containing module folder. The mapping is defined by the project's configuration.
- **FR-4: Required sections.** Required sections for each document are listed in the mapping configuration.
- **FR-5: Managed regions.** Auto-generated content is written only between `<!-- docsync:start <id> -->` and `<!-- docsync:end -->` markers.
- **FR-6: Narrative protection.** Content outside managed markers is never modified, added, removed, or reordered by the tool.
- **FR-7: Missing sections.** When a required section is absent or has no content, the tool writes `Not Found` in that section. It does not guess content, following the project rule in `.github/copilot-instructions.md`.
- **FR-8: Single commit.** The tool commits all documentation updates from one run as a single commit per push.
- **FR-9: Run report.** Each run reports the documents updated, the sections marked `Not Found`, and any warnings.

## Non-Functional Requirements

- **NFR-1: Least privilege (security).** The workflow requests only the permissions it needs. Read access is used for analysis. Write access is limited to committing documentation.
- **NFR-2: Trust boundary (security).** Pull requests from forks do not receive write access and are not processed for commits. Forked-PR handling is out of scope for this version.
- **NFR-3: No secret exposure (security).** API keys, tokens, and secrets are never printed, logged, or committed, in line with `.github/copilot-instructions.md`.
- **NFR-4: Changeset limit (performance).** A single run processes at most 50 changed files.
- **NFR-5: Run timeout (performance).** A single run is limited to 5 minutes.
- **NFR-6: Commit frequency (performance).** A single run creates at most one documentation commit per push.
- **NFR-7: Determinism (reliability).** Given the same source and configuration, the tool produces the same documentation output.

## Edge Cases

| ID | Condition | Required behavior |
|----|-----------|-------------------|
| EC-1 | Empty repository, or no changed source files | Exit successfully as a no-op. No commit is created. |
| EC-2 | Changed file has no mapped document | Emit a warning. Do not create a document automatically. |
| EC-3 | Changeset exceeds 50 files | Do not process the files. Flag the run for manual review. |
| EC-4 | Run exceeds 5 minutes | Stop the run, report the timeout, and make no partial commit. |
| EC-5 | GitHub API or other external API error | Retry up to 3 times with backoff. If all retries fail, fail the job and make no partial commit. |
| EC-6 | Malformed or unbalanced docsync markers | Skip that document, emit a warning, and leave the file unchanged. |
| EC-7 | Required section missing from a document | Write `Not Found` in that section (FR-7). |
| EC-8 | Pull request from a fork | Do not write or commit. Report only (NFR-2). |
