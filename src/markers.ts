const START = /^<!--\s*docsync:start\s+([A-Za-z0-9_.-]+)\s*-->$/;
const END = /^<!--\s*docsync:end\s*-->$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const HEADING = /^(#{2,6})[ \t]+(.*?)[ \t]*$/;

export class MarkerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MarkerError';
  }
}

export interface Region {
  id: string;
  /** Line index of the start marker. */
  startLine: number;
  /** Line index of the end marker. */
  endLine: number;
}

export interface Heading {
  level: number;
  text: string;
  line: number;
}

export interface ParsedDoc {
  lines: string[];
  eol: string;
  bom: boolean;
  regions: Region[];
  headings: Heading[];
}

/**
 * Parses managed regions and ATX headings. Markers inside fenced or indented code are ignored.
 * Throws MarkerError for malformed, nested, unclosed, or duplicate regions.
 */
export function parseDoc(text: string): ParsedDoc {
  const bom = text.startsWith('\uFEFF');
  const body = bom ? text.slice(1) : text;
  const eol = body.includes('\r\n') ? '\r\n' : '\n';
  const lines = body.split(/\r?\n/);

  const regions: Region[] = [];
  const headings: Heading[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();
  let fence: string | null = null;
  let open: { id: string; line: number } | null = null;

  lines.forEach((raw, index) => {
    const line = raw.replace(/\s+$/, '');
    const fenceMatch = FENCE.exec(line);
    if (fence !== null) {
      if (fenceMatch && fenceMatch[1][0] === fence[0] && fenceMatch[1].length >= fence.length && line.trim() === fenceMatch[1]) {
        fence = null;
      }
      return;
    }
    if (fenceMatch) {
      fence = fenceMatch[1];
      return;
    }
    if (/^( {4}|\t)/.test(line)) {
      return;
    }

    const start = START.exec(line);
    if (start) {
      const id = start[1];
      if (open) {
        errors.push(`line ${index + 1}: region "${id}" starts before region "${open.id}" ends`);
      } else if (seen.has(id)) {
        errors.push(`line ${index + 1}: duplicate region "${id}"`);
      } else {
        seen.add(id);
        open = { id, line: index };
      }
      return;
    }
    if (END.test(line)) {
      if (!open) {
        errors.push(`line ${index + 1}: docsync:end without a matching start`);
      } else {
        regions.push({ id: open.id, startLine: open.line, endLine: index });
        open = null;
      }
      return;
    }
    if (/^<!--.*docsync:/.test(line)) {
      errors.push(`line ${index + 1}: malformed docsync marker`);
      return;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      headings.push({ level: heading[1].length, text: heading[2], line: index });
    }
  });

  if (open) {
    errors.push(`region "${(open as { id: string }).id}" is not closed`);
  }
  if (errors.length > 0) {
    throw new MarkerError(errors.join('; '));
  }
  return { lines, eol, bom, regions, headings };
}
