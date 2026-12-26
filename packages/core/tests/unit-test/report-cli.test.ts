import {
  existsSync,
  mkdirSync,
  readFileSync,
  readSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import * as fs from 'node:fs' with { rstest: 'importActual' };
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseCliArgs, runToolsCLI } from '@midscene/shared/cli';
import { afterEach, beforeEach, describe, expect, it, rs } from '@rstest/core';
import { generateDumpScriptTag, generateImageScriptTag } from '../../src/dump';
import { createInlineImageReader } from '../../src/dump/html-utils';
import type { ScreenshotRef } from '../../src/dump/screenshot-store';
import {
  createReportCliCommands,
  mergeReportFiles,
  reportFileToMarkdown,
  splitReportFile,
} from '../../src/report-cli';
import { ReportGenerator } from '../../src/report-generator';
import { ScreenshotItem } from '../../src/screenshot-item';
import { ExecutionDump, ReportActionDump } from '../../src/types';

rs.mock('node:fs', () => ({
  ...fs,
  readSync: rs.fn(fs.readSync),
}));

function fakeBase64(sizeBytes: number): string {
  return `data:image/png;base64,${'A'.repeat(sizeBytes)}`;
}

function createExecution(
  id: string,
  screenshot: ScreenshotItem | ScreenshotRef,
): ExecutionDump {
  // Some report fixtures intentionally model already-serialized dumps with
  // ScreenshotRef, while ExecutionTask still types live UIContext screenshots
  // as ScreenshotItem.
  const uiContextScreenshot =
    screenshot instanceof ScreenshotItem
      ? screenshot
      : (screenshot as unknown as ScreenshotItem);

  return new ExecutionDump({
    id,
    logTime: Date.now(),
    name: `execution-${id}`,
    tasks: [
      {
        taskId: `task-${id}`,
        type: 'Insight',
        subType: 'Locate',
        param: { prompt: 'find something' },
        uiContext: {
          screenshot: uiContextScreenshot,
          shotSize: { width: 1920, height: 1080 },
          shrunkShotToLogicalRatio: 1,
        },
        executor: async () => undefined,
        recorder: [],
        status: 'finished',
      },
    ],
  });
}

describe('createReportCliCommands', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = join(tmpdir(), `midscene-report-cli-${Date.now()}`);
    mkdirSync(tmpDir, { recursive: true });
  });

  afterEach(() => {
    if (existsSync(tmpDir)) {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('exposes report-tool as the only generic report command', () => {
    const [command] = createReportCliCommands();
    expect(command.name).toBe('report-tool');
    expect('aliases' in command).toBe(false);
  });

  it('stops if the input shrinks during an image scan', () => {
    const path = join(tmpDir, 'truncated.html');
    writeFileSync(path, generateImageScriptTag('one', fakeBase64(32)));
    rs.mocked(readSync).mockReturnValueOnce(0);
    expect(() => createInlineImageReader(path)('one')).toThrow(
      'Report truncated during scan',
    );
  });

  it.each(['split', 'markdown'])(
    'bounds report reads when exporting many inline images via %s',
    async (format) => {
      const htmlPath = join(tmpDir, 'report.html');
      const outputDir = join(tmpDir, 'output');
      const shots = Array.from({ length: 20 }, (_, i) =>
        ScreenshotItem.create(
          `data:image/png;base64,${Buffer.alloc(48 * 1024, i).toString('base64')}`,
          i + 1,
        ),
      );
      const dump = new ReportActionDump({
        groupName: 'inline-images',
        sdkVersion: '1.0.0-test',
        modelBriefs: [],
        executions: shots
          .map((shot) => createExecution(shot.id, shot))
          .reverse(),
      });
      const html = [
        '报告🧪'.repeat(6553),
        ...shots.map((shot) => generateImageScriptTag(shot.id, shot.base64)),
        generateImageScriptTag(shots[0].id, 'data:image/png;base64,/w=='),
        generateDumpScriptTag(dump.serialize(), { 'data-group-id': 'group-1' }),
      ].join('\n');
      writeFileSync(htmlPath, html);
      const read = rs.mocked(readSync);
      read.mockClear();
      try {
        const exportReport =
          format === 'markdown' ? reportFileToMarkdown : splitReportFile;
        const { screenshotFiles } = await exportReport({ htmlPath, outputDir });
        const bytes = read.mock.results.reduce(
          (total, result) => total + Number(result.value),
          0,
        );
        // Allow sequential scans and a direct read of each requested image.
        expect(bytes).toBeGreaterThan(0);
        expect(bytes).toBeLessThanOrEqual(4 * Buffer.byteLength(html));
        expect(
          screenshotFiles
            .map((path) => readFileSync(path)[0])
            .sort((a, b) => a - b),
        ).toEqual(shots.map((_, i) => i));
      } finally {
        read.mockClear();
      }
    },
  );

  it('runs report split through the generic report command', async () => {
    const reportPath = join(tmpDir, 'input-report', 'index.html');
    mkdirSync(join(tmpDir, 'input-report'), { recursive: true });

    const screenshot1 = ScreenshotItem.create(fakeBase64(100), Date.now());
    const screenshot2 = ScreenshotItem.create(fakeBase64(120), Date.now());
    const dump1 = new ReportActionDump({
      groupName: 'split-test',
      groupDescription: 'split-test',
      sdkVersion: '1.0.0-test',
      modelBriefs: [],
      executions: [createExecution('exec-1', screenshot1)],
    });
    const dump2 = new ReportActionDump({
      groupName: 'split-test',
      groupDescription: 'split-test',
      sdkVersion: '1.0.0-test',
      modelBriefs: [],
      executions: [createExecution('exec-2', screenshot2)],
    });

    const html = [
      generateImageScriptTag(screenshot1.id, screenshot1.base64),
      generateImageScriptTag(screenshot2.id, screenshot2.base64),
      generateDumpScriptTag(dump1.serialize(), { 'data-group-id': 'group-1' }),
      generateDumpScriptTag(dump2.serialize(), { 'data-group-id': 'group-1' }),
    ].join('\n');
    writeFileSync(reportPath, html, 'utf-8');

    const outputDir = join(tmpDir, 'output');
    const [command] = createReportCliCommands();
    const result = await command.def.handler({
      htmlPath: reportPath,
      outputDir,
      action: 'split',
    });

    expect(result.isError).toBe(false);
    expect(result.content[0].text).toContain('Report split completed.');
    expect(result.content[0].text).toContain(`Output path: ${outputDir}`);

    const firstDump = JSON.parse(
      readFileSync(join(outputDir, '1.execution.json'), 'utf-8'),
    );
    const secondDump = JSON.parse(
      readFileSync(join(outputDir, '2.execution.json'), 'utf-8'),
    );

    expect(firstDump.executions[0].id).toBe('exec-1');
    expect(secondDump.executions[0].id).toBe('exec-2');
  });

  it('supports split via the JS SDK API', () => {
    const reportPath = join(tmpDir, 'input-report-sdk', 'index.html');
    mkdirSync(join(tmpDir, 'input-report-sdk'), { recursive: true });

    const screenshot = ScreenshotItem.create(fakeBase64(100), Date.now());
    const dump = new ReportActionDump({
      groupName: 'sdk-test',
      groupDescription: 'sdk split test',
      sdkVersion: '1.0.0-test',
      modelBriefs: [],
      executions: [createExecution('exec-sdk-1', screenshot)],
    });

    const html = [
      generateImageScriptTag(screenshot.id, screenshot.base64),
      generateDumpScriptTag(dump.serialize(), { 'data-group-id': 'group-1' }),
    ].join('\n');
    writeFileSync(reportPath, html, 'utf-8');

    const outputDir = join(tmpDir, 'output-sdk');
    const result = splitReportFile({
      htmlPath: reportPath,
      outputDir,
    });

    expect(result.executionJsonFiles.length).toBe(1);
    expect(existsSync(join(outputDir, '1.execution.json'))).toBe(true);
  });

  it('throws SDK-friendly validation errors for splitReportFile', () => {
    expect(() =>
      splitReportFile({
        htmlPath: '',
        outputDir: join(tmpDir, 'output-sdk-missing-html'),
      }),
    ).toThrow('splitReportFile: htmlPath is required');

    expect(() =>
      splitReportFile({
        htmlPath: join(tmpDir, 'input-report-sdk-missing-output', 'index.html'),
        outputDir: '',
      }),
    ).toThrow('splitReportFile: outputDir is required');
  });

  it('throws CLI-specific validation errors for split action parameters', async () => {
    const [command] = createReportCliCommands();

    await expect(
      command.def.handler({
        action: 'split',
        outputDir: join(tmpDir, 'output-cli-missing-html'),
      }),
    ).rejects.toThrow('report-tool: --htmlPath is required');

    await expect(
      command.def.handler({
        action: 'split',
        htmlPath: join(tmpDir, 'input-report-cli-missing-output', 'index.html'),
      }),
    ).rejects.toThrow('report-tool: --outputDir is required');
  });

  it('supports to-markdown via the JS SDK API', async () => {
    const reportPath = join(tmpDir, 'input-report-sdk-md', 'index.html');
    mkdirSync(join(tmpDir, 'input-report-sdk-md'), { recursive: true });

    const screenshot = ScreenshotItem.create(fakeBase64(100), Date.now());
    const dump = new ReportActionDump({
      groupName: 'sdk-markdown-test',
      groupDescription: 'sdk markdown test',
      sdkVersion: '1.0.0-test',
      modelBriefs: [],
      executions: [createExecution('exec-sdk-md-1', screenshot)],
    });

    const html = [
      generateImageScriptTag(screenshot.id, screenshot.base64),
      generateDumpScriptTag(dump.serialize(), { 'data-group-id': 'group-1' }),
    ].join('\n');
    writeFileSync(reportPath, html, 'utf-8');

    const outputDir = join(tmpDir, 'output-sdk-md');
    const result = await reportFileToMarkdown({
      htmlPath: reportPath,
      outputDir,
    });

    expect(result.markdownFiles.length).toBe(1);
    expect(existsSync(join(outputDir, 'report.md'))).toBe(true);
  });

  it.each(['inline', 'directory'] as const)(
    'deduplicates image bytes in split and Markdown exports from %s reports while retaining observations',
    async (mode) => {
      const sourceDir = join(tmpDir, `source-${mode}`);
      const reportPath = join(
        sourceDir,
        mode === 'inline' ? 'run.html' : 'index.html',
      );
      const generator = new ReportGenerator({
        reportPath,
        screenshotMode: mode,
        autoPrint: false,
      });
      const screenshots = [
        ScreenshotItem.create(fakeBase64(100), 100),
        ScreenshotItem.create(fakeBase64(100), 200),
        ScreenshotItem.create(fakeBase64(120), 300),
      ];
      const userText = `Keep ./screenshots/execution-1-task-1-${screenshots[0].id}.png in the diagnostic text`;
      for (const [index, screenshot] of screenshots.entries()) {
        const execution = createExecution(`observation-${index}`, screenshot);
        execution.tasks[0].param = { prompt: userText };
        if (index === 0)
          execution.tasks[0].recorder = [
            {
              type: 'screenshot',
              ts: 110,
              timing: 'after click',
              description: 'Repeated observation',
              screenshot: screenshots[1],
            },
          ];
        generator.onExecutionUpdate(execution, {
          groupName: 'image deduplication',
          sdkVersion: '1.0.0-test',
          modelBriefs: [],
        });
      }
      await generator.finalize();
      const splitDir = join(tmpDir, `split-${mode}`);
      const split = splitReportFile({
        htmlPath: mode === 'directory' ? sourceDir : reportPath,
        outputDir: splitDir,
      });
      const markdownDir = join(tmpDir, `markdown-${mode}`);
      // Single HTML inputs use their file path; directory reports also accept
      // the report directory through the same public API.
      const markdown = await reportFileToMarkdown({
        htmlPath: reportPath,
        outputDir: markdownDir,
      });
      expect(split.executionJsonFiles).toHaveLength(3);
      expect(split.screenshotFiles).toHaveLength(2);
      expect(markdown.screenshotFiles).toHaveLength(2);
      rmSync(sourceDir, { recursive: true, force: true });

      const dumps = split.executionJsonFiles.map((file) =>
        JSON.parse(readFileSync(file, 'utf8')),
      );
      const refs = dumps.map(
        (dump) => dump.executions[0].tasks[0].uiContext.screenshot,
      );
      expect(refs.map((ref) => [ref.id, ref.capturedAt])).toEqual(
        screenshots.map((shot) => [shot.id, shot.capturedAt]),
      );
      expect(refs[0].path).toBe(refs[1].path);
      expect(refs[2].path).not.toBe(refs[0].path);
      expect(dumps[0].executions[0].tasks[0].recorder[0]).toMatchObject({
        ts: 110,
        timing: 'after click',
        description: 'Repeated observation',
        screenshot: {
          id: screenshots[1].id,
          capturedAt: 200,
          path: refs[1].path,
        },
      });
      for (const [index, ref] of refs.entries())
        expect(readFileSync(join(splitDir, ref.path))).toEqual(
          Buffer.from(
            fakeBase64(index === 2 ? 120 : 100).split(',')[1],
            'base64',
          ),
        );
      const md = readFileSync(markdown.markdownFiles[0], 'utf8');
      const links = [
        ...md.matchAll(/!\[[^\]]*\]\(\.\/screenshots\/([^)]*)\)/g),
      ].map((match) => match[1]);
      expect(links).toHaveLength(4);
      expect(new Set(links).size).toBe(2);
      expect(md).toContain(userText);
      for (const screenshot of screenshots)
        expect(md).toContain(`id=${screenshot.id}`);
      expect(md).toContain('Repeated observation');
      expect(md).toContain('1970-01-01T00:00:00.110Z');
      for (const link of links)
        expect(existsSync(join(markdownDir, 'screenshots', link))).toBe(true);
      expect(
        new Set(
          markdown.screenshotFiles.map((file) =>
            readFileSync(file).toString('base64'),
          ),
        ),
      ).toEqual(
        new Set(
          split.screenshotFiles.map((file) =>
            readFileSync(file).toString('base64'),
          ),
        ),
      );
    },
  );

  it('throws SDK-friendly validation errors for reportFileToMarkdown', async () => {
    await expect(
      reportFileToMarkdown({
        htmlPath: '',
        outputDir: join(tmpDir, 'output-sdk-md-missing-html'),
      }),
    ).rejects.toThrow('reportFileToMarkdown: htmlPath is required');

    await expect(
      reportFileToMarkdown({
        htmlPath: join(
          tmpDir,
          'input-report-sdk-md-missing-output',
          'index.html',
        ),
        outputDir: '',
      }),
    ).rejects.toThrow('reportFileToMarkdown: outputDir is required');
  });

  it('throws CLI-specific validation errors for to-markdown parameters', async () => {
    const [command] = createReportCliCommands();

    await expect(
      command.def.handler({
        action: 'to-markdown',
        outputDir: join(tmpDir, 'output-cli-md-missing-html'),
      }),
    ).rejects.toThrow('report-tool: --htmlPath is required');

    await expect(
      command.def.handler({
        action: 'to-markdown',
        htmlPath: join(
          tmpDir,
          'input-report-cli-md-missing-output',
          'index.html',
        ),
      }),
    ).rejects.toThrow('report-tool: --outputDir is required');
  });

  it('uses index.html when htmlPath points to a directory', async () => {
    const reportDir = join(tmpDir, 'input-report-dir');
    const reportPath = join(reportDir, 'index.html');
    mkdirSync(reportDir, { recursive: true });

    const screenshot = ScreenshotItem.create(fakeBase64(100), Date.now());
    const dump = new ReportActionDump({
      groupName: 'split-dir-test',
      groupDescription: 'split-dir-test',
      sdkVersion: '1.0.0-test',
      modelBriefs: [],
      executions: [createExecution('exec-dir-1', screenshot)],
    });

    const html = [
      generateImageScriptTag(screenshot.id, screenshot.base64),
      generateDumpScriptTag(dump.serialize(), { 'data-group-id': 'group-1' }),
    ].join('\n');
    writeFileSync(reportPath, html, 'utf-8');

    const outputDir = join(tmpDir, 'output-dir');
    const [command] = createReportCliCommands();
    const result = await command.def.handler({
      htmlPath: reportDir,
      outputDir,
      action: 'split',
    });

    expect(result.isError).toBe(false);
    expect(existsSync(join(outputDir, '1.execution.json'))).toBe(true);
  });

  it('throws when htmlPath is a directory without index.html', async () => {
    const reportDir = join(tmpDir, 'input-report-dir-no-index');
    mkdirSync(reportDir, { recursive: true });

    const outputDir = join(tmpDir, 'output-dir-no-index');
    const [command] = createReportCliCommands();

    await expect(
      command.def.handler({
        htmlPath: reportDir,
        outputDir,
        action: 'split',
      }),
    ).rejects.toThrow(
      `"${reportDir}" is not an HTML report file, and no index.html was found under this directory.`,
    );
  });

  it('rejects unsupported action values before executing report logic', async () => {
    const [command] = createReportCliCommands();

    await expect(
      command.def.handler({
        action: 'invalid-action',
        htmlPath: join(tmpDir, 'missing-report', 'index.html'),
        outputDir: join(tmpDir, 'unused-output'),
      }),
    ).rejects.toThrow(
      'report-tool: unsupported --action value "invalid-action". Currently supported: split, to-markdown, merge-html',
    );
  });

  it('runs to-markdown export through the generic report command', async () => {
    const reportPath = join(tmpDir, 'input-report-md', 'index.html');
    mkdirSync(join(tmpDir, 'input-report-md'), { recursive: true });

    const screenshot1 = ScreenshotItem.create(fakeBase64(100), Date.now());
    const screenshot2 = ScreenshotItem.create(fakeBase64(120), Date.now());
    const dump1 = new ReportActionDump({
      groupName: 'markdown-test',
      groupDescription: 'markdown export test',
      sdkVersion: '1.0.0-test',
      modelBriefs: [],
      executions: [createExecution('exec-md-1', screenshot1)],
    });
    const dump2 = new ReportActionDump({
      groupName: 'markdown-test',
      groupDescription: 'markdown export test',
      sdkVersion: '1.0.0-test',
      modelBriefs: [],
      executions: [createExecution('exec-md-2', screenshot2)],
    });

    const html = [
      generateImageScriptTag(screenshot1.id, screenshot1.base64),
      generateImageScriptTag(screenshot2.id, screenshot2.base64),
      generateDumpScriptTag(dump1.serialize(), { 'data-group-id': 'group-1' }),
      generateDumpScriptTag(dump2.serialize(), { 'data-group-id': 'group-1' }),
    ].join('\n');
    writeFileSync(reportPath, html, 'utf-8');

    const outputDir = join(tmpDir, 'output-md');
    const [command] = createReportCliCommands();
    const result = await command.def.handler({
      htmlPath: reportPath,
      outputDir,
      action: 'to-markdown',
    });

    expect(result.isError).toBe(false);
    expect(result.content[0].text).toContain('Markdown export completed.');
    expect(result.content[0].text).toContain(`Output path: ${outputDir}`);

    const mdContent = readFileSync(join(outputDir, 'report.md'), 'utf-8');
    expect(mdContent).toContain('# markdown-test');
    expect(mdContent).toContain('# execution-exec-md-1');
    expect(mdContent).toContain('# execution-exec-md-2');
    expect(mdContent).not.toContain('Suggested execution markdown files');

    expect(existsSync(join(outputDir, 'screenshots'))).toBe(true);
  });

  it('keeps only the latest execution for duplicate ids in markdown export', async () => {
    const reportPath = join(tmpDir, 'input-report-md-dedup', 'index.html');
    mkdirSync(join(tmpDir, 'input-report-md-dedup'), { recursive: true });

    const oldScreenshot = ScreenshotItem.create(fakeBase64(100), Date.now());
    const newScreenshot = ScreenshotItem.create(fakeBase64(120), Date.now());
    const oldDump = new ReportActionDump({
      groupName: 'markdown-dedup-test',
      groupDescription: 'markdown export dedup test',
      sdkVersion: '1.0.0-test',
      modelBriefs: [],
      executions: [createExecution('exec-md-dedup', oldScreenshot)],
    });
    const newDump = new ReportActionDump({
      groupName: 'markdown-dedup-test',
      groupDescription: 'markdown export dedup test',
      sdkVersion: '1.0.0-test',
      modelBriefs: [],
      executions: [createExecution('exec-md-dedup', newScreenshot)],
    });

    const html = [
      generateImageScriptTag(oldScreenshot.id, oldScreenshot.base64),
      generateImageScriptTag(newScreenshot.id, newScreenshot.base64),
      generateDumpScriptTag(oldDump.serialize(), {
        'data-group-id': 'group-1',
      }),
      generateDumpScriptTag(newDump.serialize(), {
        'data-group-id': 'group-1',
      }),
    ].join('\n');
    writeFileSync(reportPath, html, 'utf-8');

    const outputDir = join(tmpDir, 'output-md-dedup');
    const [command] = createReportCliCommands();
    await command.def.handler({
      htmlPath: reportPath,
      outputDir,
      action: 'to-markdown',
    });

    const mdContent = readFileSync(join(outputDir, 'report.md'), 'utf-8');
    expect(mdContent).toContain('# execution-exec-md-dedup');
    expect(mdContent).toContain(newScreenshot.id);
    expect(mdContent).not.toContain(oldScreenshot.id);
  });

  it('copies file-backed screenshots during markdown export', async () => {
    const reportDir = join(tmpDir, 'input-report-md-file');
    const reportPath = join(reportDir, 'index.html');
    mkdirSync(reportDir, { recursive: true });

    const sourceScreenshotPath = join(tmpDir, 'source-shot.png');
    writeFileSync(sourceScreenshotPath, Buffer.from('png-binary'));

    const screenshotRef: ScreenshotRef = {
      type: 'midscene_screenshot_ref',
      id: 'file-shot',
      capturedAt: Date.now(),
      mimeType: 'image/png',
      storage: 'file',
      path: sourceScreenshotPath,
    };
    const dump = new ReportActionDump({
      groupName: 'markdown-file-test',
      groupDescription: 'markdown export file ref test',
      sdkVersion: '1.0.0-test',
      modelBriefs: [],
      executions: [createExecution('exec-md-file', screenshotRef)],
    });

    writeFileSync(
      reportPath,
      generateImageScriptTag(screenshotRef.id, fakeBase64(32)) +
        generateDumpScriptTag(dump.serialize(), { 'data-group-id': 'group-1' }),
      'utf-8',
    );

    const outputDir = join(tmpDir, 'output-md-file');
    const [command] = createReportCliCommands();
    await command.def.handler({
      htmlPath: reportPath,
      outputDir,
      action: 'to-markdown',
    });

    const [exportedName] = readdirSync(join(outputDir, 'screenshots'));
    const exportedScreenshot = join(outputDir, 'screenshots', exportedName);
    expect(existsSync(exportedScreenshot)).toBe(true);
    expect(readFileSync(exportedScreenshot)).toEqual(
      readFileSync(sourceScreenshotPath),
    );

    // The markdown must reference the exported file name, not the
    // original source path. See issue #2392.
    const mdContent = readFileSync(join(outputDir, 'report.md'), 'utf-8');
    expect(mdContent).toContain(`./screenshots/${exportedName}`);
    expect(mdContent).not.toContain(sourceScreenshotPath);
  });

  it('references the exported file name for report-relative screenshots', async () => {
    // Reproduces the exact issue #2392 scenario: the android
    // html-and-external-assets mode stores screenshots as
    // ./screenshots/<id>.png relative to the report file. The exported markdown
    // must point at the exported copy, not the original relative path.
    const reportDir = join(tmpDir, 'input-report-md-rel');
    const reportPath = join(reportDir, 'index.html');
    const sourceScreenshotsDir = join(reportDir, 'screenshots');
    mkdirSync(sourceScreenshotsDir, { recursive: true });

    const sourceScreenshotPath = join(sourceScreenshotsDir, 'rel-shot.png');
    writeFileSync(sourceScreenshotPath, Buffer.from('png-binary-rel'));

    const screenshotRef: ScreenshotRef = {
      type: 'midscene_screenshot_ref',
      id: 'rel-shot',
      capturedAt: Date.now(),
      mimeType: 'image/png',
      storage: 'file',
      path: './screenshots/rel-shot.png',
    };
    const dump = new ReportActionDump({
      groupName: 'markdown-rel-file-test',
      groupDescription: 'markdown export relative file ref test',
      sdkVersion: '1.0.0-test',
      modelBriefs: [],
      executions: [createExecution('exec-md-rel', screenshotRef)],
    });

    writeFileSync(
      reportPath,
      generateDumpScriptTag(dump.serialize(), { 'data-group-id': 'group-1' }),
      'utf-8',
    );

    const outputDir = join(tmpDir, 'output-md-rel');
    const [command] = createReportCliCommands();
    await command.def.handler({
      htmlPath: reportPath,
      outputDir,
      action: 'to-markdown',
    });

    const [exportedName] = readdirSync(join(outputDir, 'screenshots'));
    const exportedScreenshot = join(outputDir, 'screenshots', exportedName);
    expect(existsSync(exportedScreenshot)).toBe(true);
    expect(readFileSync(exportedScreenshot)).toEqual(
      readFileSync(sourceScreenshotPath),
    );

    // Markdown references the exported copy; the original relative path
    // ./screenshots/rel-shot.png must no longer appear on its own.
    const mdContent = readFileSync(join(outputDir, 'report.md'), 'utf-8');
    expect(mdContent).toContain(`./screenshots/${exportedName}`);
    expect(mdContent).not.toContain('(./screenshots/rel-shot.png)');
  });

  function writeFakeReport(
    dirName: string,
    groupName: string,
    executionId: string,
  ): string {
    const reportPath = join(tmpDir, dirName, 'index.html');
    mkdirSync(join(tmpDir, dirName), { recursive: true });

    const screenshot = ScreenshotItem.create(fakeBase64(100), Date.now());
    const dump = new ReportActionDump({
      groupName,
      groupDescription: `${groupName}-desc`,
      sdkVersion: '1.0.0-test',
      modelBriefs: [],
      executions: [createExecution(executionId, screenshot)],
    });

    const html = [
      generateImageScriptTag(screenshot.id, screenshot.base64),
      generateDumpScriptTag(dump.serialize(), {
        'data-group-id': `group-${executionId}`,
      }),
    ].join('\n');
    writeFileSync(reportPath, html, 'utf-8');
    return reportPath;
  }

  it('merges multiple reports via the JS SDK API', () => {
    const reportA = writeFakeReport('merge-input-a', 'group-A', 'exec-A');
    const reportB = writeFakeReport('merge-input-b', 'group-B', 'exec-B');

    const outputDir = join(tmpDir, 'merge-output-sdk');
    const result = mergeReportFiles({
      htmlPaths: [reportA, reportB],
      outputDir,
      outputName: 'merged-sdk',
    });

    expect(result.mergedReportPath.startsWith(outputDir)).toBe(true);
    expect(existsSync(result.mergedReportPath)).toBe(true);

    const merged = readFileSync(result.mergedReportPath, 'utf-8');
    const idMatches = merged.match(/playwright_test_id="[^"]+"/g) ?? [];
    expect(idMatches.length).toBe(2);
    expect(merged).toContain('group-A');
    expect(merged).toContain('group-B');
  });

  it('runs the merge action through the generic report command', async () => {
    const reportA = writeFakeReport('merge-cli-a', 'cli-group-A', 'exec-cli-A');
    const reportB = writeFakeReport('merge-cli-b', 'cli-group-B', 'exec-cli-B');

    const outputDir = join(tmpDir, 'merge-output-cli');
    const [command] = createReportCliCommands();
    const result = await command.def.handler({
      action: 'merge-html',
      htmlReport: [reportA, reportB],
      outputDir,
      outputName: 'merged-cli',
    });

    expect(result.isError).toBe(false);
    expect(result.content[0].text).toContain('Merged 2 report(s) into');

    const mergedPath = join(outputDir, 'merged-cli.html');
    expect(existsSync(mergedPath)).toBe(true);
  });

  it('accepts a single --htmlReport for the merge action', async () => {
    const reportA = writeFakeReport(
      'merge-single-a',
      'single-group-A',
      'exec-single-A',
    );

    const outputDir = join(tmpDir, 'merge-output-single');
    const [command] = createReportCliCommands();
    const result = await command.def.handler({
      action: 'merge-html',
      htmlReport: reportA,
      outputDir,
      outputName: 'merged-single',
    });

    expect(result.isError).toBe(false);
    const mergedPath = join(outputDir, 'merged-single.html');
    expect(existsSync(mergedPath)).toBe(true);
  });

  it('throws when --htmlReport is missing for the merge action', async () => {
    const [command] = createReportCliCommands();

    await expect(
      command.def.handler({
        action: 'merge-html',
        outputDir: join(tmpDir, 'merge-missing'),
      }),
    ).rejects.toThrow('report-tool: --htmlReport is required');
  });

  it('drives the merge action end-to-end through runToolsCLI argv', async () => {
    const reportA = writeFakeReport('merge-e2e-a', 'e2e-group-A', 'exec-e2e-A');
    const reportB = writeFakeReport('merge-e2e-b', 'e2e-group-B', 'exec-e2e-B');

    const outputDir = join(tmpDir, 'merge-output-e2e');
    const [command] = createReportCliCommands();

    const restArgs = [
      '--action',
      'merge-html',
      '--htmlReport',
      reportA,
      '--htmlReport',
      reportB,
      '--outputDir',
      outputDir,
      '--outputName',
      'merged-e2e',
    ];
    expect(parseCliArgs(restArgs)).toEqual({
      action: 'merge-html',
      htmlReport: [reportA, reportB],
      outputDir,
      outputName: 'merged-e2e',
    });

    const logs: string[] = [];
    const consoleSpy = rs
      .spyOn(console, 'log')
      .mockImplementation((...args: unknown[]) => {
        logs.push(args.map((a) => String(a)).join(' '));
      });

    const tools = {
      initTools: rs.fn().mockResolvedValue(undefined),
      destroy: rs.fn().mockResolvedValue(undefined),
      getToolDefinitions: rs.fn().mockReturnValue([]),
    } as any;

    await runToolsCLI(tools, 'midscene-test', {
      argv: ['report-tool', ...restArgs],
      extraCommands: [command],
    });

    consoleSpy.mockRestore();

    const mergedPath = join(outputDir, 'merged-e2e.html');
    expect(existsSync(mergedPath)).toBe(true);
    expect(logs.join('\n')).toContain('Merged 2 report(s) into');
  });

  it('throws when merge target already exists without --overwrite', async () => {
    const reportA = writeFakeReport('merge-ow-a', 'ow-A', 'exec-ow-A');
    const outputDir = join(tmpDir, 'merge-output-overwrite');

    mergeReportFiles({
      htmlPaths: [reportA],
      outputDir,
      outputName: 'merged-ow',
    });

    expect(() =>
      mergeReportFiles({
        htmlPaths: [reportA],
        outputDir,
        outputName: 'merged-ow',
      }),
    ).toThrow('Report file already exists');

    const second = mergeReportFiles({
      htmlPaths: [reportA],
      outputDir,
      outputName: 'merged-ow',
      overwrite: true,
    });
    expect(existsSync(second.mergedReportPath)).toBe(true);
  });
});
