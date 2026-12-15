import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import {
  syncCoreRoadbookTemplateModules,
  validateRoadbookHtml,
} from '../../../scripts/roadbook-template-utils.mjs';
import { buildStoryViewerTemplate } from './build-story-viewer.mjs';

const output = new URL('../dist/', import.meta.url);
await mkdir(output, { recursive: true });
await writeFile(
  new URL('template.html', output),
  validateRoadbookHtml(await buildStoryViewerTemplate()),
);
console.log(
  `Roadbook template: ${fileURLToPath(new URL('template.html', output))}`,
);

syncCoreRoadbookTemplateModules();
