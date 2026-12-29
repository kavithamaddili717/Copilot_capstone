import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { detectChanges } from './changes.js';
import { readConfigAtRef, type ModuleMapping } from './config.js';
import { generateModule, type SourceFile } from './generator.js';
import { git, resolveCommit, tryGit } from './git.js';
import { findModule } from './mapping.js';
import { renderDoc } from './render.js';
import { MarkerError } from './markers.js';

export interface SyncOptions {
  /** Repository working directory. */
  cwd: string;
  /** Base commit SHA from the event (all zeros for a new branch). */
  base: string;
  /** Head commit or ref of the run. */
  head: string;
  /** Default branch ref used to find a base for new branches. */
  defaultBranchRef?: string;
  /** When false, nothing is written to the working tree. */
  write: boolean;
}

export interface SyncReport {
  status: 'noop' | 'overLimit' | 'pass' | 'updated';
  /** Docs whose content changed. They are written only when write is true. */
  updated: string[];
  warnings: string[];
  errors: string[];
}

function listModuleSources(mapping: ModuleMapping, modules: ModuleMapping[], sourceExtensions: string[], head: string, cwd: string): SourceFile[] {
  const args = ['ls-tree', '-r', '--name-only', '-z', head];
  if (mapping.module !== '') {
    args.push('--', mapping.module);
  }
  const paths = git(args, cwd).split('\0').filter(Boolean);
  return paths
    .filter((path) => sourceExtensions.some((ext) => path.endsWith(ext)))
    .filter((path) => findModule(path, modules) === mapping)
    .map((path) => ({ path, content: git(['show', `${head}:${path}`], cwd) }));
}

/**
 * Runs one documentation sync for the change range base..head. Reads docs and sources from head.
 * Infrastructure errors (bad config, git failures) throw. Per-doc problems are reported in errors.
 */
export function runSync(options: SyncOptions): SyncReport {
  const { cwd, base, head } = options;
  const report: SyncReport = { status: 'pass', updated: [], warnings: [], errors: [] };

  if (resolveCommit(head, cwd) === null) {
    return { ...report, status: 'noop' };
  }

  const config = readConfigAtRef(head, cwd);
  const detection = detectChanges({
    cwd,
    head,
    base,
    defaultBranchRef: options.defaultBranchRef,
    sourceExtensions: config.sourceExtensions,
  });
  if (detection.kind === 'noop') {
    return { ...report, status: 'noop' };
  }
  if (detection.kind === 'overLimit') {
    report.status = 'overLimit';
    report.warnings.push(`${detection.count} source files changed; the limit is ${detection.limit}. No documentation was changed.`);
    return report;
  }

  const affected = new Map<string, ModuleMapping>();
  for (const change of detection.changes) {
    for (const path of [change.path, change.previousPath]) {
      if (path === undefined) {
        continue;
      }
      const mapping = findModule(path, config.modules);
      if (mapping === undefined) {
        report.warnings.push(`${path}: no module mapping; skipped`);
      } else {
        affected.set(mapping.module, mapping);
      }
    }
  }

  for (const mapping of affected.values()) {
    const docText = tryGit(['show', `${head}:${mapping.doc}`], cwd);
    if (docText === null) {
      report.errors.push(`${mapping.doc}: documentation file not found at ${head}; module "${mapping.module || '.'}" skipped`);
      continue;
    }

    let rendered;
    try {
      const files = listModuleSources(mapping, config.modules, config.sourceExtensions, head, cwd);
      rendered = renderDoc(docText, generateModule(mapping.module, files), mapping.requiredSections);
    } catch (error) {
      if (error instanceof MarkerError) {
        report.errors.push(`${mapping.doc}: ${error.message}; doc skipped`);
        continue;
      }
      throw error;
    }

    for (const warning of rendered.warnings) {
      report.warnings.push(`${mapping.doc}: ${warning}`);
    }
    if (rendered.changed) {
      report.updated.push(mapping.doc);
      if (options.write) {
        writeFileSync(join(cwd, mapping.doc), rendered.text, 'utf8');
      }
    }
  }

  report.status = report.updated.length > 0 ? 'updated' : 'pass';
  return report;
}
