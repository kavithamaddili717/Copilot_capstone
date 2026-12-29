import { execFileSync } from 'node:child_process';
import { posix } from 'node:path';
import { parse } from 'yaml';

export const CONFIG_FILE = 'docsync.yml';

const TOP_LEVEL_KEYS = ['sourceExtensions', 'modules'];
const MODULE_KEYS = ['module', 'doc', 'requiredSections'];
const EXTENSION_PATTERN = /^\.[A-Za-z0-9]+$/;

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

export interface ModuleMapping {
  /** Repo-relative module folder with "/" separators. "" means the repository root. */
  module: string;
  /** Repo-relative path of the Markdown document for this module. */
  doc: string;
  requiredSections: string[];
}

export interface DocsyncConfig {
  sourceExtensions: string[];
  modules: ModuleMapping[];
}

type Mapping = Record<string, unknown>;

function isMapping(value: unknown): value is Mapping {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function checkKeys(value: Mapping, allowed: string[], where: string): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) {
      throw new ConfigError(`${where}: unknown key "${key}"`);
    }
  }
}

function normalizeRelativePath(raw: unknown, where: string): string {
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new ConfigError(`${where}: must be a non-empty string`);
  }
  if (raw.includes('\\') || raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) {
    throw new ConfigError(`${where}: must be a relative path using "/" separators`);
  }
  if (raw.split('/').includes('..')) {
    throw new ConfigError(`${where}: must not contain ".." segments`);
  }
  const normalized = posix.normalize(raw).replace(/\/+$/, '');
  return normalized === '.' ? '' : normalized;
}

function parseSourceExtensions(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new ConfigError(`${CONFIG_FILE}: sourceExtensions must be a non-empty list`);
  }
  const seen = new Set<string>();
  return raw.map((item, index) => {
    const where = `sourceExtensions[${index}]`;
    if (typeof item !== 'string' || !EXTENSION_PATTERN.test(item)) {
      throw new ConfigError(`${where}: must look like ".ts"`);
    }
    if (seen.has(item)) {
      throw new ConfigError(`${where}: duplicate extension "${item}"`);
    }
    seen.add(item);
    return item;
  });
}

function parseRequiredSections(raw: unknown, where: string): string[] {
  if (raw === undefined) {
    return [];
  }
  if (!Array.isArray(raw)) {
    throw new ConfigError(`${where}: requiredSections must be a list`);
  }
  const seen = new Set<string>();
  return raw.map((item, index) => {
    const itemWhere = `${where}.requiredSections[${index}]`;
    if (typeof item !== 'string' || item.trim() === '' || /[\r\n]/.test(item)) {
      throw new ConfigError(`${itemWhere}: must be a single-line, non-empty string`);
    }
    const name = item.trim();
    if (seen.has(name)) {
      throw new ConfigError(`${itemWhere}: duplicate section "${name}"`);
    }
    seen.add(name);
    return name;
  });
}

function parseModule(raw: unknown, index: number): ModuleMapping {
  const where = `modules[${index}]`;
  if (!isMapping(raw)) {
    throw new ConfigError(`${where}: must be a mapping`);
  }
  checkKeys(raw, MODULE_KEYS, where);
  const doc = normalizeRelativePath(raw.doc, `${where}.doc`);
  if (!doc.endsWith('.md')) {
    throw new ConfigError(`${where}.doc: must be a Markdown file ending in ".md"`);
  }
  return {
    module: normalizeRelativePath(raw.module ?? '.', `${where}.module`),
    doc,
    requiredSections: parseRequiredSections(raw.requiredSections, where),
  };
}

/** Parses and validates the text of `docsync.yml`. Throws ConfigError on any problem. */
export function parseConfig(text: string): DocsyncConfig {
  let data: unknown;
  try {
    data = parse(text);
  } catch (error) {
    throw new ConfigError(`${CONFIG_FILE}: invalid YAML: ${(error as Error).message}`);
  }
  if (!isMapping(data)) {
    throw new ConfigError(`${CONFIG_FILE}: top level must be a mapping`);
  }
  checkKeys(data, TOP_LEVEL_KEYS, CONFIG_FILE);

  const sourceExtensions = parseSourceExtensions(data.sourceExtensions);
  if (!Array.isArray(data.modules) || data.modules.length === 0) {
    throw new ConfigError(`${CONFIG_FILE}: modules must be a non-empty list`);
  }
  const modules = data.modules.map((item, index) => parseModule(item, index));

  const modulePaths = new Set<string>();
  const docPaths = new Set<string>();
  for (const mapping of modules) {
    if (modulePaths.has(mapping.module)) {
      throw new ConfigError(`${CONFIG_FILE}: duplicate module mapping for "${mapping.module || '.'}"`);
    }
    if (docPaths.has(mapping.doc)) {
      throw new ConfigError(`${CONFIG_FILE}: more than one module maps to doc "${mapping.doc}"`);
    }
    modulePaths.add(mapping.module);
    docPaths.add(mapping.doc);
  }

  return { sourceExtensions, modules };
}

/**
 * Reads `docsync.yml` from a git ref (for example, the base SHA of a pull request).
 * The config is never read from the working tree, so PR head changes cannot alter it (FR-10).
 */
export function readConfigAtRef(ref: string, cwd: string): DocsyncConfig {
  let text: string;
  try {
    text = execFileSync('git', ['show', `${ref}:${CONFIG_FILE}`], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    throw new ConfigError(`${CONFIG_FILE} is missing or unreadable at ${ref}`);
  }
  return parseConfig(text);
}
