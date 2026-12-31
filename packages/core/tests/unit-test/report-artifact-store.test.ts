import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { publishReportArtifact } from '@/dump/report-artifact-publication';
import { readReportRunnerDump } from '@/dump/report-artifact-reader';
import { writeReportArtifactFile } from '@/dump/report-artifact-store';
import { ReportGenerator } from '@/report-generator';
import { afterEach, beforeEach, describe, expect, it, rs } from '@rstest/core';

rs.mock('node:fs/promises', { spy: true });

const originalPlatform = process.platform;
const mockedRename = rs.mocked(rename);

describe('Windows report file replacement', () => {
  let root: string;
  let report: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'midscene-report-rename-'));
    report = join(root, 'report.json');
    writeFileSync(report, 'previous report');
    Object.defineProperty(process, 'platform', { value: 'win32' });
  });

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform });
    mockedRename.mockReset();
    rmSync(root, { recursive: true, force: true });
  });

  it('retries a transient Windows rename and atomically replaces the previous report', async () => {
    mockedRename
      .mockRejectedValueOnce(
        Object.assign(new Error('rename blocked'), { code: 'EPERM' }),
      )
      .mockRejectedValueOnce(
        Object.assign(new Error('rename blocked'), { code: 'EACCES' }),
      );

    await writeReportArtifactFile(report, 'updated report');

    expect(mockedRename).toHaveBeenCalledTimes(3);
    expect(readFileSync(report, 'utf8')).toBe('updated report');
    expect(readdirSync(root)).toEqual(['report.json']);
  });

  it('retries the same rename when Windows temporarily locks the staging file', async () => {
    mockedRename.mockRejectedValueOnce(
      Object.assign(new Error('staging file is busy'), { code: 'EBUSY' }),
    );

    await writeReportArtifactFile(report, 'updated report');

    expect(mockedRename).toHaveBeenCalledTimes(2);
    expect(mockedRename.mock.calls[1]).toEqual(mockedRename.mock.calls[0]);
    expect(readFileSync(report, 'utf8')).toBe('updated report');
    expect(readdirSync(root)).toEqual(['report.json']);
  });

  it('retries a locked single HTML Runner report and publishes the new run', async () => {
    const reportPath = join(root, 'runner.html');
    writeFileSync(reportPath, 'previous report');
    const generator = new ReportGenerator({
      reportPath,
      screenshotMode: 'inline',
      autoPrint: false,
    });
    mockedRename.mockRejectedValueOnce(
      Object.assign(new Error('report locked'), { code: 'EPERM' }),
    );

    await generator.writeRunnerReport(
      {
        runId: 'retry-run',
        status: 'success',
        startedAt: '2026-01-01T00:00:00Z',
        endedAt: '2026-01-01T00:00:01Z',
        durationMs: 1000,
        summary: {
          total: 0,
          passed: 0,
          failed: 0,
          notRun: 0,
          filtered: 0,
          collectionErrors: 0,
          documentFailures: 0,
          projectFailures: 0,
        },
        projects: [],
      },
      'retry-run',
      { sdkVersion: '1.0.0-test', groupName: 'retry', modelBriefs: [] },
    );

    expect(mockedRename).toHaveBeenCalledTimes(2);
    expect(readReportRunnerDump(reportPath)?.runId).toBe('retry-run');
    expect(readdirSync(root).sort()).toEqual(['report.json', 'runner.html']);
  });

  it('retries a prepared file overwrite and releases the publication lock', async () => {
    const prepared = join(root, 'prepared');
    writeFileSync(prepared, 'updated report');
    mockedRename.mockRejectedValueOnce(
      Object.assign(new Error('prepared file busy'), { code: 'EBUSY' }),
    );

    await publishReportArtifact(prepared, report, false, true);

    expect(mockedRename.mock.calls).toEqual([
      [prepared, report],
      [prepared, report],
    ]);
    expect(readFileSync(report, 'utf8')).toBe('updated report');
    expect(readdirSync(root)).toEqual(['report.json']);
  });

  it('stops retrying a persistent Windows error and keeps the previous report', async () => {
    const error = Object.assign(new Error('rename blocked'), { code: 'EPERM' });
    mockedRename.mockRejectedValue(error);

    await expect(
      writeReportArtifactFile(report, 'updated report'),
    ).rejects.toBe(error);

    expect(mockedRename).toHaveBeenCalledTimes(4);
    expect(readFileSync(report, 'utf8')).toBe('previous report');
    expect(readdirSync(root)).toEqual(['report.json']);
  });

  it.each([
    ['win32', 'ENOENT'],
    ['linux', 'EPERM'],
  ])(
    'does not retry a %s rename that fails with %s',
    async (platform, code) => {
      Object.defineProperty(process, 'platform', { value: platform });
      const error = Object.assign(new Error('rename failed'), { code });
      mockedRename.mockRejectedValue(error);

      await expect(
        writeReportArtifactFile(report, 'updated report'),
      ).rejects.toBe(error);

      expect(mockedRename).toHaveBeenCalledOnce();
      expect(readFileSync(report, 'utf8')).toBe('previous report');
      expect(readdirSync(root)).toEqual(['report.json']);
    },
  );
});
