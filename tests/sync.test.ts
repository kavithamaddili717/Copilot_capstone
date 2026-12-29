import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runSync } from '../src/pipeline.js';

const CONFIG = [
  'sourceExtensions:',
  '  - .ts',
  'modules:',
  '  - module: src/billing',
  '    doc: docs/billing.md',
  '    requiredSections:',
  '      - Exports',
  '      - Usage',
  '',
].join('\n');

const DOC = [
  '# Billing',
  '',
  'Hand-written introduction. Keep this text.',
  '',
  '## Exports',
  '<!-- docsync:start Exports -->',
  'stale entry',
  '<!-- docsync:end -->',
  '',
  '## Notes',
  'Human notes that must survive.',
  '',
].join('\n');

let cwd: string;

function git(...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

function write(rel: string, text: string): void {
  mkdirSync(dirname(join(cwd, rel)), { recursive: true });
  writeFileSync(join(cwd, rel), text, 'utf8');
}

function commit(message: string): string {
  git('add', '-A');
  git('-c', 'user.name=test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', message);
  return git('rev-parse', 'HEAD');
}

function read(rel: string): string {
  return readFileSync(join(cwd, rel), 'utf8');
}

function initRepo(): void {
  git('init', '-q');
  git('symbolic-ref', 'HEAD', 'refs/heads/main');
  git('config', 'core.autocrlf', 'false');
}

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'docsync-test-'));
});

afterEach(() => {
  rmSync(cwd, { recursive: true, force: true });
});

describe('normal doc sync', () => {
  it('updates managed regions from changed sources and keeps narrative text', () => {
    initRepo();
    write('docsync.yml', CONFIG);
    write('docs/billing.md', DOC);
    write('src/billing/invoice.ts', 'export function createInvoice() {}\n');
    const base = commit('base');

    write('src/billing/tax.ts', 'export const TAX_RATE = 0.2;\nexport function applyTax() {}\n');
    commit('add tax');

    const report = runSync({ cwd, base, head: 'HEAD', write: true });

    expect(report.status).toBe('updated');
    expect(report.errors).toEqual([]);
    const doc = read('docs/billing.md');
    expect(doc).toContain('`createInvoice`');
    expect(doc).toContain('`TAX_RATE`');
    expect(doc).toContain('`applyTax`');
    expect(doc).toContain('Hand-written introduction. Keep this text.');
    expect(doc).toContain('Human notes that must survive.');
    expect(doc).not.toContain('stale entry');
  });
});

describe('missing files', () => {
  it('reports a module whose doc is absent at head and does not write anything', () => {
    initRepo();
    write('docsync.yml', CONFIG);
    write('src/billing/invoice.ts', 'export function createInvoice() {}\n');
    const base = commit('base');

    write('src/billing/tax.ts', 'export const TAX_RATE = 0.2;\n');
    commit('add tax');

    const report = runSync({ cwd, base, head: 'HEAD', write: true });

    expect(report.errors).toEqual(['docs/billing.md: documentation file not found at HEAD; module "src/billing" skipped']);
    expect(report.updated).toEqual([]);
  });

  it('writes Not Found when every source file in a module is deleted', () => {
    initRepo();
    write('docsync.yml', CONFIG);
    write('docs/billing.md', DOC);
    write('src/billing/invoice.ts', 'export function createInvoice() {}\n');
    const base = commit('base');

    rmSync(join(cwd, 'src/billing/invoice.ts'));
    commit('remove invoice');

    const report = runSync({ cwd, base, head: 'HEAD', write: true });

    expect(report.errors).toEqual([]);
    expect(read('docs/billing.md')).toContain('<!-- docsync:start Exports -->\nNot Found\n<!-- docsync:end -->');
  });
});

describe('empty repository', () => {
  it('is a noop when there are no commits', () => {
    initRepo();

    const report = runSync({ cwd, base: '0'.repeat(40), head: 'HEAD', write: true });

    expect(report).toEqual({ status: 'noop', updated: [], warnings: [], errors: [] });
  });
});

describe('missing fields', () => {
  it('writes Not Found for a required section with no content and appends a missing section', () => {
    initRepo();
    write('docsync.yml', CONFIG);
    write('docs/billing.md', DOC);
    write('src/billing/invoice.ts', 'export function createInvoice() {}\n');
    const base = commit('base');

    write('src/billing/invoice.ts', 'const internal = 1;\n');
    commit('no exports');

    const report = runSync({ cwd, base, head: 'HEAD', write: true });

    const doc = read('docs/billing.md');
    expect(report.errors).toEqual([]);
    expect(doc).toContain('<!-- docsync:start Exports -->\nNot Found\n<!-- docsync:end -->');
    expect(doc).toContain('## Usage\n<!-- docsync:start Usage -->\nNot Found\n<!-- docsync:end -->');
    expect(doc).toContain('Human notes that must survive.');
  });

  it('does not write a required heading that exists without a managed region', () => {
    initRepo();
    write('docsync.yml', CONFIG);
    write('docs/billing.md', `${DOC}\n## Usage\nWritten by a person.\n`);
    write('src/billing/invoice.ts', 'export function createInvoice() {}\n');
    const base = commit('base');

    write('src/billing/tax.ts', 'export const TAX_RATE = 0.2;\n');
    commit('add tax');

    const report = runSync({ cwd, base, head: 'HEAD', write: true });

    expect(report.warnings).toContain('docs/billing.md: section "Usage" has no managed region; not written');
    expect(read('docs/billing.md')).toContain('## Usage\nWritten by a person.\n');
  });
});
