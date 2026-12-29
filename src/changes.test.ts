import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ChangeDetectionError, detectChanges } from './changes.js';
import { emptyTreeSha, git, resolveCommit } from './git.js';

const ZERO = '0'.repeat(40);
const EXT = ['.ts'];
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'docsync-changes-'));
  tempDirs.push(dir);
  git(['init'], dir);
  git(['symbolic-ref', 'HEAD', 'refs/heads/main'], dir);
  git(['config', 'user.email', 'test@example.com'], dir);
  git(['config', 'user.name', 'test'], dir);
  git(['config', 'commit.gpgsign', 'false'], dir);
  return dir;
}

/** Writes files (null deletes them), commits everything, and returns the new commit SHA. */
function commit(dir: string, files: Record<string, string | null>, message: string): string {
  for (const [path, content] of Object.entries(files)) {
    const full = join(dir, path);
    if (content === null) {
      rmSync(full, { force: true });
    } else {
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, content);
    }
  }
  git(['add', '-A'], dir);
  git(['commit', '-m', message], dir);
  return resolveCommit('HEAD', dir) as string;
}

describe('detectChanges', () => {
  it('is a no-op for a repository with no commits', () => {
    const dir = makeRepo();
    const result = detectChanges({ cwd: dir, head: 'HEAD', base: ZERO, sourceExtensions: EXT });
    expect(result).toEqual({ kind: 'noop', reason: 'no-commits', ignored: [] });
  });

  it('compares a root commit against the empty tree and ignores unsupported files', () => {
    const dir = makeRepo();
    commit(dir, { 'src/a.ts': 'export const a = 1;', 'README.md': '# hi' }, 'root');
    const result = detectChanges({ cwd: dir, head: 'HEAD', base: ZERO, sourceExtensions: EXT });
    expect(result).toEqual({
      kind: 'changes',
      baseCommit: emptyTreeSha(dir),
      changes: [{ kind: 'added', path: 'src/a.ts' }],
      ignored: ['README.md'],
    });
  });

  it('reports modified, deleted, and renamed source files', () => {
    const dir = makeRepo();
    const first = commit(dir, { 'a.ts': 'a', 'b.ts': 'b', 'c.ts': 'same content for rename detection' }, 'first');
    commit(dir, { 'a.ts': 'changed', 'b.ts': null, 'c.ts': null, 'd.ts': 'same content for rename detection' }, 'second');
    const result = detectChanges({ cwd: dir, head: 'HEAD', base: first, sourceExtensions: EXT });
    expect(result).toMatchObject({
      kind: 'changes',
      baseCommit: first,
      changes: [
        { kind: 'modified', path: 'a.ts' },
        { kind: 'deleted', path: 'b.ts' },
        { kind: 'renamed', path: 'd.ts', previousPath: 'c.ts' },
      ],
    });
  });

  it('uses the merge base with the default branch for a new branch', () => {
    const dir = makeRepo();
    const main = commit(dir, { 'a.ts': 'a' }, 'main');
    git(['checkout', '-b', 'feature'], dir);
    commit(dir, { 'b.ts': 'b' }, 'feature');
    const result = detectChanges({
      cwd: dir,
      head: 'feature',
      base: ZERO,
      defaultBranchRef: 'main',
      sourceExtensions: EXT,
    });
    expect(result).toMatchObject({
      kind: 'changes',
      baseCommit: main,
      changes: [{ kind: 'added', path: 'b.ts' }],
    });
  });

  it('fails clearly when a new branch has no default branch to compare with', () => {
    const dir = makeRepo();
    commit(dir, { 'a.ts': 'a' }, 'first');
    const second = commit(dir, { 'b.ts': 'b' }, 'second');
    expect(() => detectChanges({ cwd: dir, head: second, base: ZERO, sourceExtensions: EXT })).toThrow(
      ChangeDetectionError,
    );
  });

  it('fails instead of reporting no changes when the base commit is unreachable', () => {
    const dir = makeRepo();
    commit(dir, { 'a.ts': 'a' }, 'first');
    expect(() =>
      detectChanges({ cwd: dir, head: 'HEAD', base: '1'.repeat(40), sourceExtensions: EXT }),
    ).toThrow(/not available/);
  });

  it('returns overLimit above the cap and changes at the cap', () => {
    const dir = makeRepo();
    const first = commit(dir, { 'a.ts': 'a' }, 'first');
    commit(dir, { 'x1.ts': '1', 'x2.ts': '2', 'x3.ts': '3' }, 'second');
    const options = { cwd: dir, head: 'HEAD', base: first, sourceExtensions: EXT };
    expect(detectChanges({ ...options, fileCap: 2 })).toEqual({ kind: 'overLimit', count: 3, limit: 2, ignored: [] });
    expect(detectChanges({ ...options, fileCap: 3 })).toMatchObject({ kind: 'changes' });
  });

  it('is a no-op when only unsupported files changed', () => {
    const dir = makeRepo();
    const first = commit(dir, { 'a.ts': 'a' }, 'first');
    commit(dir, { 'notes.md': 'notes' }, 'second');
    const result = detectChanges({ cwd: dir, head: 'HEAD', base: first, sourceExtensions: EXT });
    expect(result).toEqual({ kind: 'noop', reason: 'no-source-changes', ignored: ['notes.md'] });
  });
});
