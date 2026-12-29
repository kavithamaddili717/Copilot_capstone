import { execFileSync } from 'node:child_process';

export class GitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GitError';
  }
}

/** Runs git without a shell. Throws GitError with stderr when git exits non-zero. */
export function git(args: string[], cwd: string, input?: string): string {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      input,
      stdio: ['pipe', 'pipe', 'pipe'],
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (error) {
    const stderr = (error as { stderr?: string | Buffer }).stderr?.toString().trim() ?? '';
    throw new GitError(`git ${args[0]} failed${stderr ? `: ${stderr}` : ''}`);
  }
}

/** Like git(), but returns null instead of throwing. Use for existence checks. */
export function tryGit(args: string[], cwd: string): string | null {
  try {
    return git(args, cwd);
  } catch {
    return null;
  }
}

/** Returns the full commit SHA for a revision, or null if it is not a commit in this repo. */
export function resolveCommit(rev: string, cwd: string): string | null {
  const sha = tryGit(['rev-parse', '--verify', '--quiet', `${rev}^{commit}`], cwd);
  return sha ? sha.trim() : null;
}

export function hasParents(sha: string, cwd: string): boolean {
  const fields = git(['rev-list', '--parents', '-n', '1', sha], cwd).trim().split(' ');
  return fields.length > 1;
}

export function mergeBase(a: string, b: string, cwd: string): string | null {
  const sha = tryGit(['merge-base', a, b], cwd);
  return sha ? sha.trim() : null;
}

/** SHA of git's empty tree for this repository's object format (SHA-1 or SHA-256). */
export function emptyTreeSha(cwd: string): string {
  return git(['hash-object', '-t', 'tree', '--stdin'], cwd, '').trim();
}
