import ts from 'typescript';

export interface SourceFile {
  /** Repo-relative path with "/" separators. */
  path: string;
  content: string;
}

const SCRIPT_KINDS: Record<string, ts.ScriptKind> = {
  '.ts': ts.ScriptKind.TS,
  '.mts': ts.ScriptKind.TS,
  '.cts': ts.ScriptKind.TS,
  '.tsx': ts.ScriptKind.TSX,
  '.js': ts.ScriptKind.JS,
  '.mjs': ts.ScriptKind.JS,
  '.cjs': ts.ScriptKind.JS,
};

function extensionOf(path: string): string {
  const dot = path.lastIndexOf('.');
  return dot === -1 ? '' : path.slice(dot);
}

/** Lists names exported by top-level statements. Re-exports of named bindings are included. */
export function exportNames(path: string, content: string): string[] {
  const kind = SCRIPT_KINDS[extensionOf(path)];
  if (kind === undefined) {
    return [];
  }
  const sourceFile = ts.createSourceFile(path, content, ts.ScriptTarget.Latest, true, kind);
  const names: string[] = [];
  for (const statement of sourceFile.statements) {
    const modifiers = ts.canHaveModifiers(statement) ? ts.getModifiers(statement) : undefined;
    const exported = modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ?? false;
    const isDefault = modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword) ?? false;

    if (ts.isExportDeclaration(statement) && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
      for (const element of statement.exportClause.elements) {
        names.push(element.name.text);
      }
    } else if (ts.isExportAssignment(statement)) {
      names.push('default');
    } else if (exported && ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name)) {
          names.push(declaration.name.text);
        }
      }
    } else if (
      exported &&
      (ts.isFunctionDeclaration(statement) ||
        ts.isClassDeclaration(statement) ||
        ts.isInterfaceDeclaration(statement) ||
        ts.isTypeAliasDeclaration(statement) ||
        ts.isEnumDeclaration(statement))
    ) {
      names.push(isDefault || !statement.name ? 'default' : statement.name.text);
    }
  }
  return names;
}

/**
 * Builds generated content for each section of a module doc.
 * Keys are section names ("Files", "Exports"). Empty sections are omitted so the renderer writes Not Found.
 */
export function generateModule(moduleDir: string, files: SourceFile[]): Map<string, string> {
  const sections = new Map<string, string>();
  const relative = (path: string) => (moduleDir === '' ? path : path.slice(moduleDir.length + 1));
  const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  if (sorted.length > 0) {
    sections.set('Files', sorted.map((file) => `- \`${relative(file.path)}\``).join('\n'));
  }

  const exports: string[] = [];
  for (const file of sorted) {
    for (const name of exportNames(file.path, file.content)) {
      exports.push(`- \`${name}\` (\`${relative(file.path)}\`)`);
    }
  }
  if (exports.length > 0) {
    sections.set('Exports', exports.join('\n'));
  }
  return sections;
}
