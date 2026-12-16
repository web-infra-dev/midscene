import { syncCoreRoadbookTemplateModules } from './roadbook-template-utils.mjs';
const files = syncCoreRoadbookTemplateModules();
console.log(
  `[@midscene/core] Roadbook template synchronized to ${files.length} modules.`,
);
