import { parseArgs } from 'node:util';
import { runSync } from './pipeline.js';

const { values } = parseArgs({
  options: {
    cwd: { type: 'string', default: process.cwd() },
    base: { type: 'string' },
    head: { type: 'string', default: 'HEAD' },
    'default-branch': { type: 'string' },
    write: { type: 'boolean', default: false },
  },
});

if (values.base === undefined) {
  console.error('docsync: --base is required');
  process.exitCode = 2;
} else {
  try {
    const report = runSync({
      cwd: values.cwd,
      base: values.base,
      head: values.head ?? 'HEAD',
      defaultBranchRef: values['default-branch'],
      write: values.write ?? false,
    });
    console.log(JSON.stringify(report, null, 2));
    process.exitCode = report.errors.length > 0 ? 1 : 0;
  } catch (error) {
    console.error(`docsync: ${(error as Error).message}`);
    process.exitCode = 2;
  }
}
