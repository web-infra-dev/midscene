import {
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  readReportArtifactManifest,
  readReportDumpScripts,
} from '@/dump/report-artifact-reader';
import { ReportArtifactStore } from '@/dump/report-artifact-store';
import { ReportGenerator } from '@/report-generator';
import { ScreenshotItem } from '@/screenshot-item';
import { ExecutionDump } from '@/types';
import { afterEach, describe, expect, it } from '@rstest/core';
import {
  defaultReportMeta,
  fakeBase64,
  getReportGeneratorTmpDir,
} from './test-helpers/report-generator';

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe('directory report mode performance & manifest coalescing', () => {
  it('skips redundant report.json lock/rewrite when updating the same execution with unchanged attributes', async () => {
    const root = getReportGeneratorTmpDir('dir-manifest-skip');
    roots.push(root);
    const store = new ReportArtifactStore(root, 'stream');

    await store.writeExecution('exec-1', '{"step":1}', { env: 'ci' });
    const manifestPath = join(root, 'report.json');
    const firstMtimeNs = statSync(manifestPath, { bigint: true }).mtimeNs;

    // 40 sequential updates to the same execution key with identical attributes
    // should update data/stream/1.json without rewriting report.json.
    const start = performance.now();
    for (let i = 2; i <= 41; i++) {
      await store.writeExecution('exec-1', JSON.stringify({ step: i }), {
        env: 'ci',
      });
    }
    const elapsedMs = performance.now() - start;

    expect(statSync(manifestPath, { bigint: true }).mtimeNs).toBe(firstMtimeNs);
    expect(
      JSON.parse(readFileSync(join(root, 'data/stream/1.json'), 'utf8')),
    ).toEqual({ step: 41 });

    // Changing attributes MUST still publish report.json immediately.
    await store.writeExecution('exec-1', '{"step":42}', {
      env: 'ci',
      duration: '123',
    });
    expect(
      JSON.parse(readFileSync(manifestPath, 'utf8')).groups[0].attributes,
    ).toEqual({ env: 'ci', duration: '123' });

    await store.finalize();
    expect(JSON.parse(readFileSync(manifestPath, 'utf8')).status).toBe(
      'complete',
    );
    expect(elapsedMs).toBeLessThan(1000);
  });

  it('coalesces burst progress ticks and persists screenshots concurrently in directory mode', async () => {
    const root = getReportGeneratorTmpDir('dir-burst-perf');
    roots.push(root);
    const reportPath = join(root, 'report', 'index.html');
    const generator = new ReportGenerator({
      reportPath,
      screenshotMode: 'directory',
      autoPrint: false,
    });

    const stepCount = 30;
    const execution = new ExecutionDump({
      id: 'exec-burst',
      logTime: Date.now(),
      name: 'Burst directory run',
      tasks: [],
    });

    const start = performance.now();
    for (let i = 0; i < stepCount; i++) {
      const shot = ScreenshotItem.create(
        fakeBase64(20_000 + i * 37, 'jpeg'),
        1000 + i,
      );
      execution.tasks.push({
        taskId: `task-${i}`,
        type: 'Action Space',
        subType: 'Tap',
        status: 'finished',
        timing: { start: 1000 + i, end: 1010 + i, cost: 10 },
        recorder: [{ type: 'screenshot', ts: 1000 + i, screenshot: shot }],
        executor: async () => undefined,
      });
      generator.onExecutionUpdate(execution, defaultReportMeta);
    }
    await generator.finalize();
    const totalMs = performance.now() - start;

    const manifest = readReportArtifactManifest(reportPath);
    expect(manifest?.status).toBe('complete');
    expect(manifest?.groups[0].dumps).toHaveLength(1);

    const scripts = readReportDumpScripts(reportPath);
    expect(scripts).toHaveLength(1);
    const parsed = JSON.parse(scripts[0].content);
    expect(parsed.executions[0].tasks).toHaveLength(stepCount);
    expect(readdirSync(join(dirname(reportPath), 'screenshots'))).toHaveLength(
      stepCount,
    );

    // Directory mode burst of 30 ticks with 30 unique screenshots finishes in
    // ~15-40ms locally; generous <2000ms CI budget guards regressions.
    expect(totalMs).toBeLessThan(2000);
  });

  it('re-publishes report.json on retry after a transient publish failure with identical key and attributes', async () => {
    const root = getReportGeneratorTmpDir('dir-manifest-retry');
    roots.push(root);
    const store = new ReportArtifactStore(root, 'stream');

    await store.writeExecution('exec-1', '{"step":1}', { env: 'ci' });
    const manifestPath = join(root, 'report.json');
    const validManifestSnapshot = readFileSync(manifestPath, 'utf8');

    // Inject a transient publish failure by making report.json temporarily unreadable JSON.
    writeFileSync(manifestPath, '{invalid-json');
    await expect(
      store.writeExecution('exec-2', '{"step":1}', {
        env: 'ci',
        stage: 'retry',
      }),
    ).rejects.toThrow();

    // Restore the previous on-disk manifest and retry with the exact same key & attributes.
    writeFileSync(manifestPath, validManifestSnapshot);
    await store.writeExecution('exec-2', '{"step":2}', {
      env: 'ci',
      stage: 'retry',
    });

    const published = JSON.parse(readFileSync(manifestPath, 'utf8'));
    expect(published.groups[0].dumps).toEqual([
      'data/stream/1.json',
      'data/stream/2.json',
    ]);
    expect(published.groups[0].attributes).toEqual({
      env: 'ci',
      stage: 'retry',
    });

    await store.finalize();
    expect(JSON.parse(readFileSync(manifestPath, 'utf8')).status).toBe(
      'complete',
    );
  });

  it('deduplicates shared ScreenshotItem instances across uiContext and recorder with sourceStore enabled', async () => {
    const root = getReportGeneratorTmpDir('dir-shared-screenshot');
    roots.push(root);
    const reportPath = join(root, 'report', 'index.html');
    const generator = new ReportGenerator({
      reportPath,
      screenshotMode: 'directory',
      autoPrint: false,
    });
    generator.enableSourceSnapshots(`shared-shot-${Date.now()}`);

    const sharedShot = ScreenshotItem.create(fakeBase64(24_000, 'jpeg'), 2000);
    const execution = new ExecutionDump({
      id: 'exec-shared-shot',
      logTime: Date.now(),
      name: 'Shared screenshot reference run',
      tasks: [
        {
          taskId: 'task-shared',
          type: 'Action Space',
          subType: 'Tap',
          status: 'finished',
          timing: { start: 2000, end: 2010, cost: 10 },
          uiContext: {
            screenshot: sharedShot,
            shotSize: { width: 1280, height: 720 },
            shrunkShotToLogicalRatio: 1,
          },
          recorder: [{ type: 'screenshot', ts: 2000, screenshot: sharedShot }],
          executor: async () => undefined,
        },
      ],
    });

    generator.onExecutionUpdate(execution, defaultReportMeta);
    await generator.finalize();

    const screenshots = readdirSync(join(dirname(reportPath), 'screenshots'));
    expect(screenshots).toHaveLength(1);

    const scripts = readReportDumpScripts(reportPath);
    expect(scripts).toHaveLength(1);
    const parsedTask = JSON.parse(scripts[0].content).executions[0].tasks[0];
    expect(parsedTask.uiContext.screenshot.storage).toBe('file');
    expect(parsedTask.recorder[0].screenshot.storage).toBe('file');
    expect(parsedTask.uiContext.screenshot.path).toBe(
      parsedTask.recorder[0].screenshot.path,
    );
  });
});
