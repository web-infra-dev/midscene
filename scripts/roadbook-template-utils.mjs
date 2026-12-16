import { fileURLToPath } from 'node:url';
import {
  createTemplateModuleManager,
  htmlTemplateMaxBytes,
  validateHtmlDocument,
} from './html-template-utils.mjs';

export const roadbookTemplateMagicString = 'REPLACE_ME_WITH_ROADBOOK_HTML';
export const roadbookTemplateMaxBytes = htmlTemplateMaxBytes;
export const roadbookTemplateModulePaths = {
  cjs: 'lib/roadbook/html-template.js',
  esm: 'es/roadbook/html-template.mjs',
};
export function validateRoadbookHtml(html) {
  validateHtmlDocument(html, {
    label: 'Roadbook',
    magicString: roadbookTemplateMagicString,
  });
  if (
    html.split('<!-- STORY_DATA -->').length !== 2 ||
    html.split('<!-- STORY_TITLE -->').length !== 3 ||
    html.includes('<!-- STORY_JSON_VIEW -->')
  ) {
    throw new Error(
      'Invalid Roadbook template data/title entries or unresolved JSON viewer.',
    );
  }
  return html;
}
const manager = createTemplateModuleManager({
  label: 'Roadbook',
  generator: '@midscene/roadbook',
  exportName: 'ROADBOOK_HTML_TEMPLATE',
  magicString: roadbookTemplateMagicString,
  modulePaths: roadbookTemplateModulePaths,
  templatePath: fileURLToPath(
    new URL('../apps/roadbook/dist/template.html', import.meta.url),
  ),
  validateHtml: validateRoadbookHtml,
});
export const renderRoadbookTemplateModules = manager.render;
export const writeRoadbookTemplateModules = manager.write;
export function syncCoreRoadbookTemplateModules({
  coreDistDir,
  roadbookTemplatePath,
} = {}) {
  return manager.sync({ coreDistDir, templatePath: roadbookTemplatePath });
}
export function validateCoreRoadbookTemplateModules(
  coreDistDir,
  { roadbookTemplatePath } = {},
) {
  return manager.validate(coreDistDir, { templatePath: roadbookTemplatePath });
}
