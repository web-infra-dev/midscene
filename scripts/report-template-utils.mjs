import { fileURLToPath } from 'node:url';
import {
  createTemplateModuleManager,
  htmlTemplateMaxBytes,
  validateHtmlDocument,
} from './html-template-utils.mjs';

export const reportTemplateMagicString = 'REPLACE_ME_WITH_REPORT_HTML';
export const reportTemplateMaxBytes = htmlTemplateMaxBytes;
export const reportTemplateModulePaths = {
  cjs: 'lib/report-html-template.js',
  esm: 'es/report-html-template.mjs',
};
export function validateReportHtml(html) {
  validateHtmlDocument(html, {
    label: 'Report',
    magicString: reportTemplateMagicString,
    requireRoot: true,
  });
  if (
    html.includes(
      '<script type="midscene_web_dump" type="application/json" data-group-id="',
    )
  ) {
    throw new Error(
      'Report bundle must not include Agent report HTML generation code.',
    );
  }
  return html;
}
const manager = createTemplateModuleManager({
  label: 'Report',
  generator: '@midscene/report',
  exportName: 'REPORT_HTML_TEMPLATE',
  magicString: reportTemplateMagicString,
  modulePaths: reportTemplateModulePaths,
  templatePath: fileURLToPath(
    new URL('../apps/report/dist/index.html', import.meta.url),
  ),
  validateHtml: validateReportHtml,
});
export const renderReportTemplateModules = manager.render;
export const writeReportTemplateModules = manager.write;
export function syncCoreReportTemplateModules({
  coreDistDir,
  reportTemplatePath,
} = {}) {
  return manager.sync({ coreDistDir, templatePath: reportTemplatePath });
}
export function validateCoreReportTemplateModules(
  coreDistDir,
  { reportTemplatePath } = {},
) {
  return manager.validate(coreDistDir, { templatePath: reportTemplatePath });
}
