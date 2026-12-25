#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateCoreReportTemplateModules } from './report-template-utils.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const coreDistDir = path.resolve(__dirname, '../packages/core/dist');
const reportTemplatePath = path.resolve(
  __dirname,
  '../apps/report/dist/index.html',
);

validateCoreReportTemplateModules(coreDistDir, { reportTemplatePath });

// Guard viewer bundle compression and midscene-action schema marker against regression.
const templateHtml = fs.readFileSync(reportTemplatePath, 'utf8');
const templateBytes = Buffer.byteLength(templateHtml, 'utf8');
if (
  !templateHtml.includes(
    'type="application/x-midscene-bundle" data-encoding="gzip-base64"',
  )
) {
  throw new Error(
    `Report template at ${reportTemplatePath} is missing the gzip-compressed inline viewer bundle.`,
  );
}
if (
  !templateHtml.includes(
    'name="midscene-report-schema" content="midscene_web_dump midscene_test_run_dump"',
  )
) {
  throw new Error(
    `Report template at ${reportTemplatePath} is missing the midscene-report-schema meta marker.`,
  );
}

console.log(
  `[@midscene/core] Report template modules are valid (${(templateBytes / 1024).toFixed(1)} KB).`,
);
