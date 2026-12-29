import { describe, expect, it } from 'vitest';
import { ConfigError, parseConfig } from './config.js';

const VALID = `
sourceExtensions: [.ts, .js]
modules:
  - module: src/auth
    doc: docs/auth.md
    requiredSections: [Overview, Exports]
  - module: ./src/
    doc: docs/src.md
`;

describe('parseConfig', () => {
  it('parses a valid config and normalizes module paths', () => {
    const config = parseConfig(VALID);
    expect(config.sourceExtensions).toEqual(['.ts', '.js']);
    expect(config.modules).toEqual([
      { module: 'src/auth', doc: 'docs/auth.md', requiredSections: ['Overview', 'Exports'] },
      { module: 'src', doc: 'docs/src.md', requiredSections: [] },
    ]);
  });

  it.each([
    ['invalid YAML', 'modules: [\n'],
    ['empty file', ''],
    ['unknown top-level key', `${VALID}\nversion: 2\n`],
    ['missing modules', 'sourceExtensions: [.ts]\n'],
    ['extension without dot', 'sourceExtensions: [ts]\nmodules:\n  - {module: src, doc: docs/src.md}\n'],
    ['doc not Markdown', 'sourceExtensions: [.ts]\nmodules:\n  - {module: src, doc: docs/src.txt}\n'],
    ['absolute doc path', 'sourceExtensions: [.ts]\nmodules:\n  - {module: src, doc: /etc/src.md}\n'],
    ['parent segment in module', 'sourceExtensions: [.ts]\nmodules:\n  - {module: ../src, doc: docs/src.md}\n'],
    ['backslash path', 'sourceExtensions: [.ts]\nmodules:\n  - {module: src\\auth, doc: docs/auth.md}\n'],
    ['duplicate doc mapping', 'sourceExtensions: [.ts]\nmodules:\n  - {module: src/a, doc: docs/x.md}\n  - {module: src/b, doc: docs/x.md}\n'],
    ['duplicate module mapping', 'sourceExtensions: [.ts]\nmodules:\n  - {module: src/a, doc: docs/a.md}\n  - {module: src/a/, doc: docs/b.md}\n'],
    ['duplicate required section', 'sourceExtensions: [.ts]\nmodules:\n  - {module: src, doc: docs/src.md, requiredSections: [Exports, Exports]}\n'],
    ['unknown module key', 'sourceExtensions: [.ts]\nmodules:\n  - {module: src, doc: docs/src.md, extra: 1}\n'],
  ])('rejects %s', (_name, text) => {
    expect(() => parseConfig(text)).toThrow(ConfigError);
  });
});
