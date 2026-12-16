import { fileURLToPath } from 'node:url';
import { validateCoreRoadbookTemplateModules } from './roadbook-template-utils.mjs';
validateCoreRoadbookTemplateModules(
  fileURLToPath(new URL('../packages/core/dist', import.meta.url)),
);
console.log('[@midscene/core] Roadbook template modules are valid.');
