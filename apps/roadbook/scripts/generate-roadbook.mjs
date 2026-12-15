import { writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, parse, resolve } from 'node:path';

const require = createRequire(
  new URL('../../../packages/core/package.json', import.meta.url),
);

const [, , report, executionId] = process.argv;
if (!report)
  throw new Error(
    'Usage: node apps/roadbook/scripts/generate-roadbook.mjs <report.html> [executionId]',
  );

const { reportFileToRoadbook } = require('@midscene/core/report');
const input = resolve(report);
const { dir, name } = parse(input);
const output = join(dir, `${name}.story.html`);
const html = await reportFileToRoadbook(input, executionId);
await writeFile(output, html, { flag: 'wx' });
console.log(output);
