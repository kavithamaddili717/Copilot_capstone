import { emptyTreeSha, git, hasParents, mergeBase, resolveCommit } from './git.js';

/** Maximum number of source changes processed in one run (NFR-4). */
export const FILE_CAP = 50;

const ZERO_SHA = /^0+$/;
const SAFE_REV = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;

export class ChangeDetectionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ChangeDetectionError';
  }
}

export type ChangeKind = 'added' | 'modified' | 'deleted' | 'renamed' | 'copied' | 'typeChanged';

export interface FileChange {
  kind: ChangeKind;
  /** Repo-relative path after the change. For deletions, the removed path. */
  path: string;
  /** Repo-relative path before the change. Set for renames and copies. */
  previousPath?: string;
}

export type DetectionResult =
  | { kind: 'noop'; reason: 'no-commits' | 'no-source-changes'; ignored: string[] }
  | { kind: 'overLimit'; count: number; limit: number; ignored: string[] }
  | { kind: 'changes'; baseCommit: string; changes: FileChange[]; ignored: string[] };

export interface DetectOptions {
  cwd: string;
  /** Head commit or ref of the run. */
  head: string;
  /** Base commit SHA from the event. All-zero means a new branch. */
  base: string;
  /** Default branch ref (for example, "origin/main"). Used to find the base for new branches. */
  defaultBranchRef?: string;
  sourceExtensions: string[];
  fileCap?: number;
}

const STATUS_KINDS: Record<string, ChangeKind> = {
  A: 'added',
  M: 'modified',
  D: 'deleted',
  R: 'renamed',
  C: 'copied',
  T: 'typeChanged',
};

function assertSafeRev(rev: string, label: string): void {
  if (!SAFE_REV.test(rev) || rev.includes('..')) {
    throw new ChangeDetectionError(`${label} is not a valid revision: "${rev}"`);
  }
}

/** Locale-independent comparison, so output order does not depend on the runner's locale. */
function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Parses `git diff --name-status -z` output. Paths are NUL-separated, so spaces and tabs are safe. */
function parseNameStatus(output: string): FileChange[] {
  const tokens = output.split('\0');
  if (tokens[tokens.length - 1] === '') {
    tokens.pop();
  }
  const changes: FileChange[] = [];
  for (let i = 0; i < tokens.length; ) {
    const letter = tokens[i++].charAt(0);
    const kind = STATUS_KINDS[letter];
    if (!kind) {
      throw new ChangeDetectionError(`unsupported git change status "${letter}"`);
    }
    if (letter === 'R' || letter === 'C') {
      const previousPath = tokens[i++];
      changes.push({ kind, previousPath, path: tokens[i++] });
    } else {
      changes.push({ kind, path: tokens[i++] });
    }
  }
  return changes;
}

/**
 * Resolves the commit to compare against and the diff arguments.
 * Returns the empty tree for a root commit with no usable base (EC-1, M-12).
 */
function resolveBase(headSha: string, base: string, options: DetectOptions): { baseCommit: string; compareArgs: string[] } {
  const { cwd, defaultBranchRef } = options;
  if (ZERO_SHA.test(base)) {
    if (!hasParents(headSha, cwd)) {
      const tree = emptyTreeSha(cwd);
      return { baseCommit: tree, compareArgs: [tree, headSha] };
    }
    const found = defaultBranchRef ? mergeBase(headSha, defaultBranchRef, cwd) : null;
    if (!found) {
      throw new ChangeDetectionError(
        'Cannot find a base for a new branch: no merge base with the default branch. Fetch the default branch with fetch-depth: 0.',
      );
    }
    return { baseCommit: found, compareArgs: [`${found}...${headSha}`] };
  }

  const baseSha = resolveCommit(base, cwd);
  if (!baseSha) {
    throw new ChangeDetectionError(
      `Base commit ${base} is not available in this checkout. Use fetch-depth: 0 so the base can be compared.`,
    );
  }
  return { baseCommit: baseSha, compareArgs: [`${baseSha}...${headSha}`] };
}

/**
 * Lists the source files changed between the base and head of a run.
 * Renames and deletions are included. Files without a supported extension are returned in `ignored`.
 * Results are sorted by path so output is deterministic (NFR-7).
 */
export function detectChanges(options: DetectOptions): DetectionResult {
  const { cwd, head, base, sourceExtensions } = options;
  const fileCap = options.fileCap ?? FILE_CAP;
  assertSafeRev(head, 'head');
  if (!ZERO_SHA.test(base)) {
    assertSafeRev(base, 'base');
  }
  if (options.defaultBranchRef) {
    assertSafeRev(options.defaultBranchRef, 'defaultBranchRef');
  }

  const headSha = resolveCommit(head, cwd);
  if (!headSha) {
    return { kind: 'noop', reason: 'no-commits', ignored: [] };
  }

  const { baseCommit, compareArgs } = resolveBase(headSha, base, options);
  const output = git(['diff', '--name-status', '-z', '-M', ...compareArgs], cwd);
  const all = parseNameStatus(output);

  const isSource = (path: string) => sourceExtensions.some((ext) => path.endsWith(ext));
  const source: FileChange[] = [];
  const ignored: string[] = [];
  for (const change of all) {
    if (isSource(change.path) || (change.previousPath !== undefined && isSource(change.previousPath))) {
      source.push(change);
    } else {
      ignored.push(change.path);
    }
  }
  ignored.sort();
  source.sort((a, b) => compareStrings(a.path, b.path) || compareStrings(a.previousPath ?? '', b.previousPath ?? ''));

  if (source.length === 0) {
    return { kind: 'noop', reason: 'no-source-changes', ignored };
  }
  if (source.length > fileCap) {
    return { kind: 'overLimit', count: source.length, limit: fileCap, ignored };
  }
  return { kind: 'changes', baseCommit, changes: source, ignored };
}
