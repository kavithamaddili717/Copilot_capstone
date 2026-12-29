# Automated Documentation Sync: Design Review

This review checks [architecture.md](./architecture.md) against [requirements.md](./requirements.md). It lists risks, failure modes, missing edge cases, and recommended fixes.

Severity:
- **High:** conflicts with a requirement, a security exposure, or a likely failure in normal use.
- **Medium:** a likely failure in a known scenario, or an ambiguity that will cause inconsistent implementation.
- **Low:** clarity or hygiene issues.

## Summary

The architecture is sound at the component level. It keeps all output in memory until the end, and the component split is clean. However, the review found **one hard requirement conflict** (FR-6 vs. FR-7), **a scope conflict** (the fork report job vs. NFR-2), and **a trust-boundary gap** (the config and tool are read from the PR head). These need decisions before implementation. The remaining findings are operational gaps: diff base handling, push races, timeouts, and marker parsing.

## Findings

### High

| ID | Area | Finding | Requirements | Recommended fix |
|----|------|---------|--------------|-----------------|
| H-1 | Narrative protection | FR-7 requires writing `Not Found` into a missing or empty required section. If that section is manually written narrative (outside markers), writing into it violates FR-6, which forbids adding content outside managed markers. The architecture's renderer does both, so it cannot satisfy both rules. | FR-6, FR-7, EC-7 | Decide the rule. Recommended: each required section is a managed region the tool creates and owns, and `Not Found` goes only inside managed regions. For narrative sections (outside markers), the tool reports them as missing in the run report but never writes into them. Update FR-7 and EC-7 to match. |
| H-2 | Scope | The architecture adds a read-only report job for fork PRs. NFR-2 says fork handling is "out of scope for this version," and FR-1 limits triggers to same-repo branches. EC-8 says "report only," which is a different behavior. | FR-1, NFR-2, EC-8 | Choose one. Recommended: drop the fork report job for v1 and have fork PRs skip the workflow, with a one-line note in the run docs. If a report is needed, add it as a new FR with its own requirements. |
| H-3 | Trust boundary | For `pull_request` events, the checkout uses the PR merge commit. That means `docsync.yml` and the tool's own code come from the PR head. A same-repo contributor can change the config to write into any path, or change the generator, and then run it with `contents: write`. | NFR-1, NFR-2 | Load `docsync.yml` from the base branch (`git show <base-sha>:docsync.yml` or a separate base checkout). Restrict writes to files matching the managed doc list from base config. Decide whether the tool code comes from base or head, and document the choice. |
| H-4 | Diff base | `actions/checkout` defaults to `fetch-depth: 1`, so `base...head` cannot be computed. A new branch has an all-zero base SHA. A force-push may leave the base SHA unreachable. The architecture does not address any of this. | FR-2, EC-1 | Use `fetch-depth: 0` for the write job, or fetch the base SHA explicitly. Handle the all-zero base as "compare against the default branch merge base." Treat an unreachable base as a fatal error with a clear message, not as "no changes." |
| H-5 | Concurrency | Two pushes to the same branch in quick succession can race. The second push's commit will be non-fast-forward. The architecture says "retry transient failures" but does not say what is retried. Retrying the push alone would publish docs generated from a stale head. | FR-8, NFR-6, EC-5 | Add a workflow `concurrency` group per ref with `cancel-in-progress: false`. On push rejection, re-fetch, regenerate from the new head, and recommit. Do not retry only the push. |
| H-6 | Write target | Docs are committed to the PR head branch. This fails silently or noisily in several cases: protected branches that block bot pushes, Dependabot PRs (read-only token and no secrets), and branches with signed-commit rules. Writing to a PR branch also changes the PR while it is under review. | FR-8, NFR-1, EC-8 | Define the behavior when the write is rejected: the run reports the failure and exits without retrying, and the outcome is visible in the job summary. Document that PR-branch commits are the chosen write target, and state how Dependabot and protected branches are handled. Also set commit author identity and signing requirements explicitly. |
| H-7 | Loop guard | The loop guard checks commit author identity or the `[docsync skip]` message. Author identity is not authenticated, so a commit with a bot-like name can skip the check. Any contributor can also add `[docsync skip]` to bypass documentation sync. The loop guard is unnecessary if the commit is pushed with `GITHUB_TOKEN`, because GitHub does not start new workflow runs from `GITHUB_TOKEN` pushes. | FR-1, NFR-1 | Push with `GITHUB_TOKEN`, and rely on that behavior to stop recursion. Add a `paths-ignore` for `docs/**` as a second guard. Remove the author-based check. If the skip marker stays, document it as an intentional bypass. |

### Medium

| ID | Area | Finding | Requirements | Recommended fix |
|----|------|---------|--------------|-----------------|
| M-1 | Marker parsing | The marker parser does not handle markers inside fenced code blocks (for example, documentation that shows the marker syntax), nested markers, or duplicate region IDs. Any of these can produce wrong regions or corrupt a doc. | FR-5, EC-6 | Parse Markdown with a tokenizer that ignores fenced and indented code. Reject nested regions and duplicate IDs as malformed (EC-6). |
| M-2 | Injection | Generated text comes from source code (JSDoc, signatures, names). It can contain `<!-- docsync:end -->`, raw HTML, or table pipes. Any of these can break the region structure or inject markup. | FR-5, FR-6, NFR-3 | Escape generated content. Reject or escape any marker-like string in generator output. Add a test where a JSDoc comment contains the end marker. |
| M-3 | Deleted and renamed files | The change detector and mapper do not say what happens when a source file is deleted or renamed, or when a module folder ends up with no source files. Stale docs can keep describing removed exports. | FR-2, FR-3, EC-2 | Define the behavior: deleted sources cause their regions to be regenerated from the remaining sources, and empty modules produce `Not Found` in managed regions plus a warning. Renames are treated as delete plus add. |
| M-4 | Config errors | No edge case covers a missing, unparseable, or schema-invalid `docsync.yml`. This is a likely first-run failure. | FR-3, FR-4 | Add EC-9: missing or invalid config fails the run with a clear annotation and writes nothing. |
| M-5 | Config consistency | No edge case covers a config entry that points to a doc file that does not exist, or two modules that map to the same doc. | FR-3, EC-2 | Add EC-10: a configured doc that does not exist is reported as an error. Duplicate mappings fail config validation. |
| M-6 | Nested modules | The mapping rule does not cover nested folders. For `src/a/b/c.ts`, it is unclear whether the doc is `src/a/b`, `src/a`, or `src`. | FR-3 | Define the rule as "nearest ancestor module with a config entry," and test it. |
| M-7 | Timeout | JavaScript is single-threaded. A long synchronous TypeScript compile can block the deadline check. The architecture sets no `timeout-minutes` on the job. It also does not say whether checkout, install, and the diff count toward the 5 minutes. | NFR-5, EC-4 | Set `timeout-minutes` at the job level as a hard backstop. Define the 5-minute budget as covering the tool's own work, not checkout. Check the deadline between files so long compiles are bounded by per-file work. |
| M-8 | Retry policy | Retries are applied to "transient failures" but the architecture does not say which errors count. Retrying 401, 403, 404, or 422 wastes the time budget. Retries also must honor `Retry-After` and rate limits. | EC-5, NFR-5 | Retry only network errors, 429, and 5xx, with jittered backoff and `Retry-After` support. Count retries inside the 5-minute deadline. Other errors fail immediately. |
| M-9 | Reporting on failure | EC-4 requires that a timeout is reported. The architecture does not say the reporter runs after failure. If the reporter is skipped on error, the report is lost. | FR-9, EC-4 | Run the reporter with `if: always()`, and make the report content depend on the run state. |
| M-10 | Change cap | It is unclear whether the 50-file cap counts all changed files or only source files after filtering. It is also unclear whether a capped run fails the check or passes with a warning, and how the "manual review" flag is shown (label, issue, or annotation). | NFR-4, EC-3, FR-9 | Count source files after filtering. Decide the status: recommended is a neutral-warning annotation with the run passing. Specify where the flag appears. |
| M-11 | Diff source | The diagram shows the change detector using the GitHub API, but the data flow says base...head, which implies git. The list-files API is paginated, has a result cap, and does not apply to push events. | FR-2 | Use `git diff --name-status` for all events. Use the API only for PR metadata if needed. Fix the diagram. |
| M-12 | Empty repository | EC-1 says "empty repository," but the architecture does not define behavior for a repo with no commits, or with a single commit and no base. Checkout and diff both behave differently in these cases. | EC-1 | Specify: no commits means no-op. A single commit means compare against the empty tree. Add a fixture test for each. |
| M-13 | Line endings and BOM | This repository is on Windows, and `.github/copilot-instructions.md` begins with a UTF-8 BOM. The marker parser and renderer could break CRLF files or drop the BOM. Byte-for-byte preservation is stated but not tested. | FR-6 | Detect and preserve line endings and the BOM. Add CRLF and BOM fixtures. Set `.gitattributes` for generated docs if needed. |
| M-14 | Determinism | NFR-7 depends on the TypeScript version, `tsconfig` and lib settings, and file ordering. File system order and absolute paths can leak into output. | NFR-7 | Pin the `typescript` version. Sort inputs. Use repo-relative paths only. Add a test that runs the generator twice and compares output. |
| M-15 | Source scope | "Source files" is undefined. The TypeScript compiler API parses only TypeScript and JavaScript. The architecture does not say what happens to other languages. | FR-2, FR-3 | Add a config field `sourceExtensions`. Changed files with other extensions are ignored and listed in the report. |
| M-16 | Committed bundle | `dist/index.js` is committed. It can drift from `src/`, which is a supply-chain and correctness risk. | NFR-1, NFR-7 | Add a CI check that rebuilds `dist/` and fails if it differs from the committed file. |
| M-17 | Human edits in managed regions | A human can edit a managed region in the same PR that the tool regenerates. The result is a merge conflict or a silently overwritten edit. | FR-5, FR-6 | Define the behavior: managed regions are tool-owned, and manual edits inside them are overwritten on the next run. Document this in the docs. |

### Low

| ID | Area | Finding | Recommended fix |
|----|------|---------|-----------------|
| L-1 | Runtime | The architecture chooses Node.js 20. GitHub Actions is moving to a newer Node runtime for actions. | Check the supported `runs.using` value at implementation time and use the current one. |
| L-2 | Generator interface | `sourceFiles` is a list of paths. It does not say whether the generator reads the working tree or the commit SHA. | Pass the head SHA and read file contents from that commit, so the output is tied to a known input. |
| L-3 | Diagram | The Mermaid diagram omits the gate step and the write and report job split. | Add a gate node and label the jobs. |
| L-4 | Logging | The reporter prints source-derived names and file paths. Those can include unexpected text. | Escape values in the job summary. Never print environment values. |
| L-5 | Test plan | The architecture lists Vitest fixtures for EC-1 to EC-8 only. The findings above add cases that need tests. | Add fixtures for H-1, H-4, H-5, M-1, M-2, M-13, and M-14. |

## Missing edge cases to add

| ID | Condition | Required behavior |
|----|-----------|-------------------|
| EC-9 | `docsync.yml` missing, unparseable, or schema-invalid | Fail with a clear annotation. Write nothing. |
| EC-10 | Config maps to a doc file that does not exist | Report an error for that entry. Do not create the file. |
| EC-11 | Source file deleted or renamed | Regenerate affected regions from remaining sources. Warn when a module has no sources left. |
| EC-12 | Shallow checkout, unreachable base SHA, or all-zero base (new branch) | Compute the diff against the correct base, or fail clearly if it cannot be computed. |
| EC-13 | Push rejected because the branch moved | Re-fetch, regenerate from the new head, and recommit. Do not retry the push alone. |
| EC-14 | Commit rejected by branch protection, signing rules, or a read-only token (Dependabot) | Report the failure, write nothing, and do not retry. |
| EC-15 | Marker inside a fenced code block, or in generated text | Ignore it in the code block. Escape it in generated text. |
| EC-16 | Duplicate region IDs or nested regions | Treat as malformed (EC-6). Skip that doc with a warning. |
| EC-17 | CRLF line endings or a UTF-8 BOM | Preserve both exactly. |
| EC-18 | Nested module folders | Map to the nearest ancestor with a config entry. |
| EC-19 | Changed files with an unsupported extension | Ignore them and list them in the report. |
| EC-20 | Non-retryable API error (401, 403, 404, 422) | Fail immediately without retrying. |

## Recommended changes to the architecture

1. Resolve H-1 by updating FR-7 and EC-7, and specify that the renderer writes only inside managed regions.
2. Remove the fork report job, or move it to a separate requirement (H-2).
3. Read config and the list of managed docs from the base branch (H-3).
4. Set `fetch-depth: 0` in the write job, add a `concurrency` group, and add a regenerate-on-race loop (H-4, H-5).
5. Push with `GITHUB_TOKEN`, add `paths-ignore: docs/**`, and remove the author-based loop guard (H-7).
6. Add `timeout-minutes`, `if: always()` on the reporter, and a retry policy limited to transient errors (M-7, M-8, M-9).
7. Replace the API-based change detector with `git diff` in the diagram (M-11).
8. Add the new edge cases EC-9 to EC-20 to [requirements.md](./requirements.md).

## Decisions needed from you

1. **H-1:** Should `Not Found` be written only inside managed regions, with narrative gaps reported and not written? Recommended: yes.
2. **H-2:** Drop the fork report job for v1? Recommended: yes.
3. **H-6:** If the PR-branch write is rejected, should the run fail the check or pass with a warning? Recommended: pass with a warning, so a documentation sync problem doesn't block merges.
4. **M-10:** Should a run that hits the 50-file cap pass with a warning, or fail? Recommended: pass with a warning.

No files other than this review were changed.
