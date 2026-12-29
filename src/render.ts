import { parseDoc } from './markers.js';

export const NOT_FOUND = 'Not Found';

export interface RenderResult {
  text: string;
  changed: boolean;
  warnings: string[];
}

/**
 * Rewrites managed regions in a doc. Required sections without generated content get Not Found.
 * Bytes outside managed regions are kept. A required heading with no managed region is reported
 * and left alone (narrative section). A required heading that is absent gets a new managed region.
 * Throws MarkerError when the doc has malformed markers.
 */
export function renderDoc(text: string, generated: Map<string, string>, requiredSections: string[]): RenderResult {
  const doc = parseDoc(text);
  const warnings: string[] = [];

  const valueFor = (name: string): string[] => {
    const value = generated.get(name);
    if (value === undefined || value.trim() === '' || value.includes('docsync:')) {
      if (value !== undefined && value.includes('docsync:')) {
        warnings.push(`section "${name}" content contained a docsync marker; written as ${NOT_FOUND}`);
      }
      return [NOT_FOUND];
    }
    return value.split('\n');
  };

  const regionIds = new Set(doc.regions.map((region) => region.id));
  const lines = [...doc.lines];

  const replacements = doc.regions
    .filter((region) => generated.has(region.id) || requiredSections.includes(region.id))
    .sort((a, b) => b.startLine - a.startLine);
  for (const region of replacements) {
    lines.splice(region.startLine + 1, region.endLine - region.startLine - 1, ...valueFor(region.id));
  }

  const appended: string[] = [];
  for (const name of requiredSections) {
    if (regionIds.has(name)) {
      continue;
    }
    if (doc.headings.some((heading) => heading.text === name)) {
      warnings.push(`section "${name}" has no managed region; not written`);
      continue;
    }
    appended.push('', `## ${name}`, `<!-- docsync:start ${name} -->`, ...valueFor(name), '<!-- docsync:end -->');
  }

  if (appended.length > 0) {
    const endsWithNewline = lines.length > 0 && lines[lines.length - 1] === '';
    if (endsWithNewline) {
      lines.pop();
    }
    lines.push(...appended);
    if (endsWithNewline) {
      lines.push('');
    }
  }

  const output = (doc.bom ? '\uFEFF' : '') + lines.join(doc.eol);
  return { text: output, changed: output !== text, warnings };
}
