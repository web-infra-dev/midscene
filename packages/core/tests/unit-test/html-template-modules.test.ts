import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from '@rstest/core';
import { htmlTemplateMaxBytes } from '../../../../scripts/html-template-utils.mjs';
import {
  renderReportTemplateModules,
  reportTemplateMagicString,
  reportTemplateModulePaths,
  syncCoreReportTemplateModules,
  validateCoreReportTemplateModules,
  validateReportHtml,
} from '../../../../scripts/report-template-utils.mjs';
import {
  renderRoadbookTemplateModules,
  roadbookTemplateMagicString,
  roadbookTemplateModulePaths,
  syncCoreRoadbookTemplateModules,
  validateCoreRoadbookTemplateModules,
  validateRoadbookHtml,
} from '../../../../scripts/roadbook-template-utils.mjs';

const fixtures = [
  {
    name: 'Report',
    exportName: 'REPORT_HTML_TEMPLATE',
    html: '<!doctype html><html><body><div id="root"></div></body></html>',
    magic: reportTemplateMagicString,
    paths: reportTemplateModulePaths,
    render: renderReportTemplateModules,
    check: validateReportHtml,
    sync: (dir: string, file: string) =>
      syncCoreReportTemplateModules({
        coreDistDir: dir,
        reportTemplatePath: file,
      }),
    validate: (dir: string, file: string) =>
      validateCoreReportTemplateModules(dir, { reportTemplatePath: file }),
    app: 'report',
  },
  {
    name: 'Roadbook',
    exportName: 'ROADBOOK_HTML_TEMPLATE',
    html: '<!doctype html><html><head><title><!-- STORY_TITLE --></title></head><body><h1><!-- STORY_TITLE --></h1><!-- STORY_DATA --></body></html>',
    magic: roadbookTemplateMagicString,
    paths: roadbookTemplateModulePaths,
    render: renderRoadbookTemplateModules,
    check: validateRoadbookHtml,
    sync: (dir: string, file: string) =>
      syncCoreRoadbookTemplateModules({
        coreDistDir: dir,
        roadbookTemplatePath: file,
      }),
    validate: (dir: string, file: string) =>
      validateCoreRoadbookTemplateModules(dir, { roadbookTemplatePath: file }),
    app: 'roadbook',
  },
];

for (const fixture of fixtures) {
  describe(`${fixture.name} template module contract`, () => {
    it('rejects empty, recursive, oversized and unresolved templates', () => {
      for (const html of [
        '',
        `${fixture.html}<!doctype html>`,
        fixture.html + fixture.magic,
        fixture.html + 'x'.repeat(htmlTemplateMaxBytes),
      ]) {
        expect(() => fixture.check(html)).toThrow();
      }
    });

    it('updates standalone CJS and ESM modules without changing Core implementation files', () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'template-modules-'));
      try {
        const source = path.join(dir, 'viewer.html');
        const implementation = path.join(dir, 'lib/implementation.js');
        fs.mkdirSync(path.dirname(implementation), { recursive: true });
        fs.writeFileSync(implementation, 'implementation must stay unchanged');
        const before = fs.statSync(implementation).mtimeMs;
        for (const html of [
          fixture.html,
          fixture.html.replace('</body>', '<p>updated "\\ $& 中文</p></body>'),
        ]) {
          fs.writeFileSync(source, html);
          fixture.sync(dir, source);
          fixture.validate(dir, source);
          const expected = fixture.render(html);
          expect(
            fs.readFileSync(path.join(dir, fixture.paths.cjs), 'utf8'),
          ).toBe(expected.cjs);
          const script = `const cjs=require(process.argv[1]); import(require('node:url').pathToFileURL(process.argv[2]).href).then(esm=>console.log(JSON.stringify([cjs[process.argv[3]],esm[process.argv[3]]])));`;
          const output = execFileSync(
            process.execPath,
            [
              '-e',
              script,
              path.join(dir, fixture.paths.cjs),
              path.join(dir, fixture.paths.esm),
              fixture.exportName,
            ],
            { encoding: 'utf8' },
          );
          expect(JSON.parse(output)).toEqual([html, html]);
        }
        expect(fs.readFileSync(implementation, 'utf8')).toBe(
          'implementation must stay unchanged',
        );
        expect(fs.statSync(implementation).mtimeMs).toBe(before);
        fs.writeFileSync(source, fixture.html);
        expect(() => fixture.validate(dir, source)).toThrow();
        fixture.sync(dir, source);
        fs.rmSync(path.join(dir, fixture.paths.esm));
        expect(() => fixture.validate(dir, source)).toThrow('not found');
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it('validates the embedded HTML independently of the module header', () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'template-html-'));
      try {
        const source = path.join(dir, 'viewer.html');
        fs.writeFileSync(source, fixture.html);
        fixture.sync(dir, source);
        for (const relativePath of Object.values(fixture.paths)) {
          const file = path.join(dir, relativePath);
          const content = fs.readFileSync(file, 'utf8');
          fs.writeFileSync(file, content.replace(/^\/\/.*\n/, ''));
        }
        fixture.validate(dir, source);

        const file = path.join(dir, fixture.paths.cjs);
        const content = fs.readFileSync(file, 'utf8');
        fs.writeFileSync(file, content.replace('<body>', '<BODY>'));
        expect(() => fixture.validate(dir, source)).toThrow('does not match');

        fs.writeFileSync(file, 'exports.template = invalid;');
        expect(() => fixture.validate(dir, source)).toThrow('Cannot parse');
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it('assigns generated template outputs to the app and excludes them from Core cache', () => {
      const root = path.resolve(__dirname, '../../../..');
      const core = JSON.parse(
        fs.readFileSync(path.join(root, 'packages/core/package.json'), 'utf8'),
      );
      const app = JSON.parse(
        fs.readFileSync(
          path.join(root, `apps/${fixture.app}/package.json`),
          'utf8',
        ),
      );
      for (const file of Object.values(fixture.paths)) {
        expect(core.nx.targets.build.outputs).toContain(
          `!{projectRoot}/dist/${file}`,
        );
        expect(app.nx.targets.build.outputs).toContain(
          `{workspaceRoot}/packages/core/dist/${file}`,
        );
      }
    });
  });
}

it('requires complete Roadbook data and title slots and a fully built JSON viewer', () => {
  const html = fixtures[1].html;
  expect(() =>
    validateRoadbookHtml(html.replace('<!-- STORY_DATA -->', '')),
  ).toThrow();
  expect(() =>
    validateRoadbookHtml(`${html}<!-- STORY_JSON_VIEW -->`),
  ).toThrow();
});
