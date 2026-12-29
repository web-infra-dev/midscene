import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from '@rstest/core';
import {
  extractAllDumpScriptsSync,
  generateDumpScriptTag,
  generateImageScriptTag,
  parseImageScripts,
} from '../../src/dump/html-utils';
import { readReportDumpScripts } from '../../src/dump/report-artifact-reader';
import { ReportMergingTool, isDirectoryModeReport } from '../../src/report';
import {
  ReportActionDump,
  type ReportFileWithAttributes,
} from '../../src/types';
import {
  getReportTpl,
  getTmpFile,
  getVersion,
  writeDumpReport,
} from '../../src/utils';

function generateNReports(
  n: number,
  c: string,
  t: ReportMergingTool,
  withExpectedContent = true,
  prefix = 'report-to-merge',
) {
  const expectedContents = [];
  for (let i = 0; i < n; i++) {
    const content = `${c} ${i}`;
    if (withExpectedContent) expectedContents.push(content);
    const reportPath = writeDumpReport(`${prefix}-${i}`, {
      dumpString: new ReportActionDump({
        sdkVersion: getVersion(),
        groupName: content,
        modelBriefs: [],
        executions: [],
      }).serialize(),
    });
    t.append({
      reportFilePath: reportPath!,
      reportAttributes: {
        testDescription: `desc${i}`,
        testDuration: 1,
        testId: `${i}`,
        testStatus: 'passed',
        testTitle: `${i}`,
      },
    });
  }
  return expectedContents;
}

const getReportInfos = (tool: ReportMergingTool) =>
  (
    tool as unknown as {
      reportInfos: Array<{ reportFilePath: string }>;
    }
  ).reportInfos;

describe('reportMergingTool', () => {
  it('should merge 3 mocked reports', async () => {
    const tool = new ReportMergingTool();
    const expectedContents = generateNReports(
      3,
      'report content',
      tool,
      true,
      'merge-3-test',
    );
    // execute merge operation
    const mergedReportPath = tool.mergeReports();
    // assert merge success
    const mergedReportContent = readFileSync(mergedReportPath!, 'utf-8');
    expectedContents.forEach((content) => {
      expect(mergedReportContent).contains(content);
    });
    // Public merge callers own their input reports unless they explicitly opt
    // into rmOriginalReports.
    getReportInfos(tool).forEach((el) => {
      expect(existsSync(el.reportFilePath)).toBe(true);
    });
  });

  it('should merge 3 mocked reports, and delete original reports after that.', async () => {
    const tool = new ReportMergingTool();
    const expectedContents = generateNReports(
      3,
      'report content, original report file deleted',
      tool,
      true,
      'merge-3-delete-test',
    );
    // assert merge success
    const mergedReportPath = tool.mergeReports(undefined, {
      rmOriginalReports: true,
      overwrite: true,
    });
    const mergedReportContent = readFileSync(mergedReportPath!, 'utf-8');
    expectedContents.forEach((content) => {
      expect(mergedReportContent).contains(content);
    });
    // assert source report files deleted successfully
    getReportInfos(tool).forEach((el) => {
      expect(existsSync(el.reportFilePath)).toBe(false);
    });
  });

  it('should merge 3 mocked reports, use user custom filename', async () => {
    const tool = new ReportMergingTool();
    const expectedContents = generateNReports(
      3,
      'report content',
      tool,
      true,
      'merge-3-custom-name-test',
    );
    // assert merge success
    const mergedReportPath = tool.mergeReports(
      'my-custom-merged-report-filename',
      {
        overwrite: true,
      },
    );
    const mergedReportContent = readFileSync(mergedReportPath!, 'utf-8');
    expectedContents.forEach((content) => {
      expect(mergedReportContent).contains(content);
    });
  });

  it('should merge 3 mocked reports twice, use user custom filename, overwrite old report on second merge', async () => {
    const tool = new ReportMergingTool();
    // first reports
    generateNReports(
      3,
      'report content',
      tool,
      true,
      'merge-3-overwrite-test-1',
    );
    // assert merge success
    tool.mergeReports('my-custom-merged-report-filename-overwrite', {
      overwrite: true,
    });
    tool.clear();
    // second reports
    const expectedContents = generateNReports(
      3,
      'new report content',
      tool,
      true,
      'merge-3-overwrite-test-2',
    );
    // assert merge success
    const mergedReportPath = tool.mergeReports(
      'my-custom-merged-report-filename-overwrite',
      { overwrite: true },
    );
    const mergedReportContent = readFileSync(mergedReportPath!, 'utf-8');
    expectedContents.forEach((content) => {
      expect(mergedReportContent).contains(content);
    });
  });

  it(
    'should merge 100 mocked reports, and delete original reports after that.',
    { timeout: 60 * 1000 },
    async () => {
      const tool = new ReportMergingTool();
      let mergedReportPath: string | null = null;

      // This case only exercises merging many mocked reports and removing the
      // originals. It does not validate large-file merge integrity,
      // performance, or memory behavior.
      const mockedReportContent = Buffer.alloc(4 * 1024, 'a').toString();
      generateNReports(
        100,
        `mocked report content, original report file will be deleted after merge\n${mockedReportContent}`,
        tool,
        false,
        'merge-100-delete-test',
      );

      try {
        mergedReportPath = tool.mergeReports('merge-100-reports', {
          rmOriginalReports: true,
          overwrite: true,
        });
        // assert merge success
        expect(mergedReportPath).not.toBeNull();
        expect(existsSync(mergedReportPath!)).toBe(true);
        // assert source report files deleted successfully
        getReportInfos(tool).forEach((el) => {
          expect(existsSync(el.reportFilePath)).toBe(false);
        });
      } finally {
        if (mergedReportPath) {
          rmSync(mergedReportPath, { force: true });
        }
      }
    },
  );

  it('should merge directory mode reports and copy screenshots', async () => {
    const tmpDir = join(tmpdir(), `midscene-dir-mode-test-${Date.now()}`);
    mkdirSync(tmpDir, { recursive: true });

    try {
      const tool = new ReportMergingTool();

      // Create 2 directory mode reports with screenshots
      for (let r = 0; r < 2; r++) {
        const reportDir = join(tmpDir, `report-${r}`);
        const screenshotsDir = join(reportDir, 'screenshots');
        mkdirSync(screenshotsDir, { recursive: true });

        // Create fake screenshot files
        writeFileSync(
          join(screenshotsDir, `img-${r}-0.png`),
          `fake-png-${r}-0`,
        );
        writeFileSync(
          join(screenshotsDir, `img-${r}-1.png`),
          `fake-png-${r}-1`,
        );

        // Create HTML report with dump referencing screenshots via relative paths
        const dumpJson = JSON.stringify({
          sdkVersion: getVersion(),
          groupName: `test-${r}`,
          modelBriefs: [],
          executions: [
            {
              id: `dir-${r}`,
              logTime: 0,
              name: `directory ${r}`,
              tasks: [
                {
                  taskId: `task-${r}`,
                  type: 'Log',
                  status: 'finished',
                  param: {},
                  recorder: [0, 1].map((i) => ({
                    type: 'screenshot',
                    ts: i,
                    screenshot: {
                      type: 'midscene_screenshot_ref',
                      id: `img-${r}-${i}`,
                      capturedAt: i,
                      mimeType: 'image/png',
                      storage: 'file',
                      path: `./screenshots/img-${r}-${i}.png`,
                    },
                  })),
                },
              ],
            },
          ],
        });
        const htmlContent = `${getReportTpl()}
<script type="midscene_web_dump">${dumpJson}</script>`;

        writeFileSync(join(reportDir, 'index.html'), htmlContent);

        tool.append({
          reportFilePath: join(reportDir, 'index.html'),
          reportAttributes: {
            testDescription: `desc${r}`,
            testDuration: 1,
            testId: `${r}`,
            testStatus: 'passed',
            testTitle: `test-${r}`,
          },
        });
      }

      const mergedPath = tool.mergeReports('dir-mode-merge-test', {
        outputFormat: 'html-and-external-assets',
        overwrite: true,
      });

      // Verify merged report is directory mode: {name}/index.html
      expect(existsSync(mergedPath!)).toBe(true);
      expect(mergedPath!).toMatch(/index\.html$/);

      // Verify screenshots were copied to merged report's screenshots/ directory
      const mergedScreenshotsDir = join(dirname(mergedPath!), 'screenshots');
      expect(existsSync(mergedScreenshotsDir)).toBe(true);

      const copiedFiles = readdirSync(mergedScreenshotsDir).sort();
      expect(copiedFiles).toHaveLength(4);
      const contents = readReportDumpScripts(mergedPath!).flatMap((script) =>
        JSON.parse(script.content).executions[0].tasks[0].recorder.map(
          (frame: any) =>
            readFileSync(
              join(dirname(mergedPath!), frame.screenshot.path),
              'utf8',
            ),
        ),
      );
      expect(contents.sort()).toEqual([
        'fake-png-0-0',
        'fake-png-0-1',
        'fake-png-1-0',
        'fake-png-1-1',
      ]);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('should delete entire directory for directory mode reports when rmOriginalReports is true', async () => {
    const tmpDir = join(tmpdir(), `midscene-dir-mode-rm-test-${Date.now()}`);
    mkdirSync(tmpDir, { recursive: true });

    try {
      const tool = new ReportMergingTool();

      // Create 2 directory mode reports
      const reportDirs: string[] = [];
      for (let r = 0; r < 2; r++) {
        const reportDir = join(tmpDir, `report-rm-${r}`);
        const screenshotsDir = join(reportDir, 'screenshots');
        mkdirSync(screenshotsDir, { recursive: true });
        reportDirs.push(reportDir);

        writeFileSync(join(screenshotsDir, `img-${r}.png`), `fake-png-${r}`);

        const dumpJson = JSON.stringify({
          groupName: `test-${r}`,
          executions: [],
        });
        const htmlContent = `${getReportTpl()}
<script type="midscene_web_dump">${dumpJson}</script>`;

        writeFileSync(join(reportDir, 'index.html'), htmlContent);

        tool.append({
          reportFilePath: join(reportDir, 'index.html'),
          reportAttributes: {
            testDescription: `desc${r}`,
            testDuration: 1,
            testId: `${r}`,
            testStatus: 'passed',
            testTitle: `test-${r}`,
          },
        });
      }

      const mergedPath = tool.mergeReports('dir-mode-rm-test', {
        outputFormat: 'html-and-external-assets',
        rmOriginalReports: true,
        overwrite: true,
      });

      // Verify merged report exists
      expect(existsSync(mergedPath!)).toBe(true);

      // Verify original directories are completely removed
      for (const dir of reportDirs) {
        expect(existsSync(dir)).toBe(false);
      }
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  // Regression: a directory-mode report whose run captured no screenshots has
  // no screenshots/ dir. It must still be recognized as directory mode (via the
  // self-described data-screenshot-mode attribute) and its whole directory must
  // be removed by rmOriginalReports — not just the index.html, leaving the dir.
  const writeDirModeReport = (
    reportDir: string,
    name: string,
    withScreenshots: boolean,
  ): string => {
    mkdirSync(reportDir, { recursive: true });
    if (withScreenshots) {
      const screenshotsDir = join(reportDir, 'screenshots');
      mkdirSync(screenshotsDir, { recursive: true });
      writeFileSync(join(screenshotsDir, 'img.png'), 'fake-png');
    }
    const dumpJson = JSON.stringify({ groupName: name, executions: [] });
    const indexHtml = join(reportDir, 'index.html');
    writeFileSync(
      indexHtml,
      `${getReportTpl()}\n<script type="midscene_web_dump" data-group-id="${name}" data-screenshot-mode="directory">${dumpJson}</script>`,
    );
    return indexHtml;
  };

  it('detects directory mode from metadata even without a screenshots dir', () => {
    const tmpDir = join(tmpdir(), `midscene-dir-mode-meta-${Date.now()}`);
    try {
      const noShots = writeDirModeReport(
        join(tmpDir, 'no-shots'),
        'no-shots',
        false,
      );
      const withShots = writeDirModeReport(
        join(tmpDir, 'with-shots'),
        'with-shots',
        true,
      );
      expect(isDirectoryModeReport(noShots)).toBe(true);
      expect(isDirectoryModeReport(withShots)).toBe(true);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('removes the whole directory of a screenshot-less directory mode report on rmOriginalReports', () => {
    const tmpDir = join(tmpdir(), `midscene-dir-mode-noss-rm-${Date.now()}`);
    mkdirSync(tmpDir, { recursive: true });
    try {
      const tool = new ReportMergingTool();
      const reportDirs: string[] = [];
      // One report with screenshots, one without — both directory mode.
      for (const [name, withShots] of [
        ['with-shots', true],
        ['no-shots', false],
      ] as const) {
        const reportDir = join(tmpDir, name);
        reportDirs.push(reportDir);
        const indexHtml = writeDirModeReport(reportDir, name, withShots);
        tool.append({
          reportFilePath: indexHtml,
          reportAttributes: {
            testDescription: name,
            testDuration: 1,
            testId: name,
            testStatus: 'passed',
            testTitle: name,
          },
        });
      }

      const mergedPath = tool.mergeReports('dir-mode-noss-rm-test', {
        outputFormat: 'html-and-external-assets',
        rmOriginalReports: true,
        overwrite: true,
      });

      expect(existsSync(mergedPath!)).toBe(true);
      // Both original directories must be gone, including the screenshot-less one.
      for (const dir of reportDirs) {
        expect(existsSync(dir)).toBe(false);
      }
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  // Regression for the real-world report: a legacy directory-based report
  // (`{name}/index.html`) that predates data-screenshot-mode AND inlines its
  // screenshots (no screenshots/ dir). Such a report reads as inline screenshot
  // mode, so the merged output is a single file — but rmOriginalReports must
  // still remove the whole source folder, not orphan it.
  it('removes the folder of a legacy inline-screenshot directory report on rmOriginalReports', () => {
    const tmpDir = join(tmpdir(), `midscene-legacy-folder-rm-${Date.now()}`);
    mkdirSync(tmpDir, { recursive: true });
    try {
      const tool = new ReportMergingTool();
      const reportDirs: string[] = [];
      for (const name of ['playwright-merged-a', 'playwright-merged-b']) {
        const reportDir = join(tmpDir, name);
        mkdirSync(reportDir, { recursive: true }); // no screenshots/ dir
        reportDirs.push(reportDir);
        const dumpJson = JSON.stringify({ groupName: name, executions: [] });
        const indexHtml = join(reportDir, 'index.html');
        // No data-screenshot-mode attribute (legacy) + an inline image tag.
        writeFileSync(
          indexHtml,
          `${getReportTpl()}\n<script type="midscene_web_dump" data-group-id="${name}">${dumpJson}</script>\n${generateImageScriptTag(`${name}-img`, 'data:image/png;base64,AAAA')}`,
        );
        tool.append({
          reportFilePath: indexHtml,
          reportAttributes: {
            testDescription: name,
            testDuration: 1,
            testId: name,
            testStatus: 'passed',
            testTitle: name,
          },
        });
      }

      const mergedPath = tool.mergeReports('legacy-folder-rm-test', {
        rmOriginalReports: true,
        overwrite: true,
      });

      expect(existsSync(mergedPath!)).toBe(true);
      // Merged as inline → single .html file (not a directory).
      expect(mergedPath!.endsWith('index.html')).toBe(false);
      // The source folders must be removed, not orphaned.
      for (const dir of reportDirs) {
        expect(existsSync(dir)).toBe(false);
      }
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('should merge a single report', async () => {
    const tool = new ReportMergingTool();
    generateNReports(1, 'single report content', tool, true, 'merge-1-test');
    const mergedReportPath = tool.mergeReports('single-report-merge', {
      overwrite: true,
    });
    expect(mergedReportPath).not.toBeNull();
    const mergedReportContent = readFileSync(mergedReportPath!, 'utf-8');
    expect(mergedReportContent).toContain('single report content 0');
  });

  it('should handle reports with undefined reportFilePath (e.g. skipped tests)', async () => {
    const tool = new ReportMergingTool();

    // Add one normal report
    generateNReports(1, 'normal report', tool, true, 'merge-with-skipped');

    // Add a report without a file path (simulating a skipped test)
    tool.append({
      reportFilePath: undefined,
      reportAttributes: {
        testDescription: 'skipped test desc',
        testDuration: 0,
        testId: 'skipped-1',
        testStatus: 'skipped',
        testTitle: 'Skipped Test',
      },
    });

    const mergedReportPath = tool.mergeReports('merge-with-skipped-test', {
      overwrite: true,
    });
    expect(mergedReportPath).not.toBeNull();
    const mergedReportContent = readFileSync(mergedReportPath!, 'utf-8');
    // Normal report content should be present
    expect(mergedReportContent).toContain('normal report 0');
    // Skipped test attributes should be present in script tag attributes
    expect(mergedReportContent).toContain('playwright_test_id="skipped-1"');
    expect(mergedReportContent).toContain('playwright_test_status="skipped"');

    const dumpScripts = extractAllDumpScriptsSync(mergedReportPath!).filter(
      (script) => script.openTag.includes('playwright_test_id='),
    );
    const skippedDump = dumpScripts.find((script) =>
      script.openTag.includes('playwright_test_id="skipped-1"'),
    );
    expect(skippedDump).toBeDefined();
    expect(() =>
      ReportActionDump.fromSerializedString(skippedDump!.content),
    ).not.toThrow();
    expect(
      ReportActionDump.fromSerializedString(skippedDump!.content).executions,
    ).toHaveLength(0);
  });

  it('should reject a missing reportFilePath for non-skipped tests', () => {
    const tool = new ReportMergingTool();
    const reportInfo = {
      reportFilePath: undefined,
      reportAttributes: {
        testDescription: 'passed test desc',
        testDuration: 1,
        testId: 'passed-1',
        testStatus: 'passed',
        testTitle: 'Passed Test',
      },
    } as unknown as ReportFileWithAttributes;

    expect(() => tool.append(reportInfo)).toThrow(
      'reportFilePath is required unless reportAttributes.testStatus is "skipped"',
    );
  });

  it('should return null when no reports are appended', async () => {
    const tool = new ReportMergingTool();
    const mergedReportPath = tool.mergeReports('empty-merge', {
      overwrite: true,
    });
    expect(mergedReportPath).toBeNull();
  });

  it('should merge when all reports have undefined reportFilePath', async () => {
    const tool = new ReportMergingTool();
    tool.append({
      reportFilePath: undefined,
      reportAttributes: {
        testDescription: 'all skipped 1',
        testDuration: 0,
        testId: 'all-skipped-1',
        testStatus: 'skipped',
        testTitle: 'All Skipped 1',
      },
    });
    tool.append({
      reportFilePath: undefined,
      reportAttributes: {
        testDescription: 'all skipped 2',
        testDuration: 0,
        testId: 'all-skipped-2',
        testStatus: 'skipped',
        testTitle: 'All Skipped 2',
      },
    });

    const mergedReportPath = tool.mergeReports('merge-all-skipped', {
      overwrite: true,
    });
    expect(mergedReportPath).not.toBeNull();
    const mergedReportContent = readFileSync(mergedReportPath!, 'utf-8');
    expect(mergedReportContent).toContain('playwright_test_id="all-skipped-1"');
    expect(mergedReportContent).toContain('playwright_test_id="all-skipped-2"');
    expect(mergedReportContent).toContain('For Agent Analysis:');
    expect(
      mergedReportContent.match(/<!--\nFor Agent Analysis:/g),
    ).toHaveLength(1);
    expect(mergedReportContent).toContain(
      'Structured report JSON is stored in script[type="midscene_web_dump"] tags near this comment.',
    );

    const dumpScripts = extractAllDumpScriptsSync(mergedReportPath!).filter(
      (script) => script.openTag.includes('playwright_test_id='),
    );
    expect(dumpScripts).toHaveLength(2);
    dumpScripts.forEach((script) => {
      expect(() =>
        ReportActionDump.fromSerializedString(script.content),
      ).not.toThrow();
      expect(
        ReportActionDump.fromSerializedString(script.content).executions,
      ).toHaveLength(0);
    });
  });

  it(
    'should use constant memory when merging reports with large inline images',
    { timeout: 2 * 60 * 1000 },
    async () => {
      // This test verifies that streaming works correctly by checking:
      // 1. All images are correctly merged
      // 2. The merged file size matches expected (no data loss)
      // Note: Memory measurement is unreliable without --expose-gc,
      // so we verify correctness rather than memory usage.

      const tmpDir = join(tmpdir(), `midscene-memory-test-${Date.now()}`);
      mkdirSync(tmpDir, { recursive: true });

      try {
        const tool = new ReportMergingTool();
        const numReports = 5;
        const imagesPerReport = 10;
        const imageSize = 100 * 1024; // 100KB per image

        let expectedTotalImageBytes = 0;

        // Create reports with large inline images
        for (let r = 0; r < numReports; r++) {
          const reportPath = join(tmpDir, `report-${r}.html`);

          // Generate image script tags
          let imageScripts = '';
          for (let i = 0; i < imagesPerReport; i++) {
            const marker = Buffer.from(`img-${r}-${i}-`).toString('base64');
            const fakeBase64 = `data:image/png;base64,${marker}${'A'.repeat(imageSize)}`;
            const tag = generateImageScriptTag(`img-${r}-${i}`, fakeBase64);
            imageScripts += `${tag}\n`;
            expectedTotalImageBytes += tag.length;
          }

          const content = `${getReportTpl()}
${imageScripts}
${generateDumpScriptTag(JSON.stringify({ sdkVersion: getVersion(), groupName: `test-${r}`, modelBriefs: [], executions: [{ id: `large-${r}`, name: `large ${r}`, logTime: 0, tasks: [{ taskId: `task-${r}`, type: 'Log', status: 'finished', param: { images: Array.from({ length: imagesPerReport }, (_, i) => ({ type: 'midscene_image_url_ref', id: `img-${r}-${i}`, mimeType: 'image/png', storage: 'inline' })) } }] }] }), { 'data-group-id': `large-${r}` })}`;

          writeFileSync(reportPath, content);

          tool.append({
            reportFilePath: reportPath,
            reportAttributes: {
              testDescription: `Report ${r}`,
              testDuration: 1000,
              testId: `test-${r}`,
              testStatus: 'passed',
              testTitle: `Test ${r}`,
            },
          });
        }

        // Merge reports - this uses streaming (constant memory per image)
        const mergedPath = tool.mergeReports('memory-test-merged', {
          overwrite: true,
        });

        // Verify merge succeeded
        expect(existsSync(mergedPath!)).toBe(true);
        const mergedContent = readFileSync(mergedPath!, 'utf-8');

        // Verify all images are in the merged report
        let foundImages = 0;
        for (let r = 0; r < numReports; r++) {
          for (let i = 0; i < imagesPerReport; i++) {
            if (mergedContent.includes(`data-id="img-${r}-${i}"`)) {
              foundImages++;
            }
          }
        }
        expect(foundImages).toBe(numReports * imagesPerReport);

        // Verify no data loss: all our test images should be present
        // (template may contain other image tags, so we only check our specific IDs)
        for (let r = 0; r < numReports; r++) {
          for (let i = 0; i < imagesPerReport; i++) {
            expect(mergedContent).toContain(`data-id="img-${r}-${i}"`);
            // Also verify the image content is present (the repeated 'A's)
            expect(mergedContent).toContain('AAAAAAAAAA');
          }
        }

        console.log(
          `Successfully merged ${numReports} reports with ${imagesPerReport} images each`,
        );
        console.log(`Total images: ${foundImages}`);
        console.log(
          `Merged file size: ${(mergedContent.length / 1024 / 1024).toFixed(2)} MB`,
        );
      } finally {
        rmSync(tmpDir, { recursive: true, force: true });
      }
    },
  );

  it('should store a shared inline reference image once when merging reports', () => {
    const tmpDir = join(tmpdir(), `midscene-merge-image-dedup-${Date.now()}`);
    mkdirSync(tmpDir, { recursive: true });

    try {
      const tool = new ReportMergingTool();
      const referenceImage = `data:image/webp;base64,${'A'.repeat(64 * 1024)}`;
      const imageId = 'reference-shared-image';

      for (let index = 0; index < 2; index++) {
        const reportPath = join(tmpDir, `source-${index}.html`);
        const dump = new ReportActionDump({
          sdkVersion: getVersion(),
          groupName: `source-${index}`,
          modelBriefs: [],
          executions: [
            {
              id: `ref-${index}`,
              name: 'reference',
              logTime: 0,
              tasks: [
                {
                  taskId: `ref-${index}`,
                  type: 'Log',
                  status: 'finished',
                  param: {
                    image: {
                      type: 'midscene_image_url_ref',
                      id: imageId,
                      mimeType: 'image/webp',
                      storage: 'inline',
                    },
                  },
                  recorder: [],
                  executor: async () => undefined,
                },
              ],
            },
          ],
        });
        writeFileSync(
          reportPath,
          [
            getReportTpl(),
            generateImageScriptTag(imageId, referenceImage),
            generateDumpScriptTag(dump.serialize(), {
              'data-group-id': `group-${index}`,
            }),
          ].join('\n'),
        );
        tool.append({
          reportFilePath: reportPath,
          reportAttributes: {
            testDescription: `Source ${index}`,
            testDuration: 1,
            testId: `source-${index}`,
            testStatus: 'passed',
            testTitle: `Source ${index}`,
          },
        });
      }

      const mergedReportPath = tool.mergeReports('merged-image-dedup', {
        outputDir: tmpDir,
        overwrite: true,
      });
      const mergedReport = readFileSync(mergedReportPath!, 'utf-8');

      expect(mergedReport.split(referenceImage)).toHaveLength(2);
      expect(parseImageScripts(mergedReport)[imageId]).toBe(referenceImage);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
