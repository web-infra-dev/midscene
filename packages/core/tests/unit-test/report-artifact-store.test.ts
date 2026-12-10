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
import { writeReportArtifactFile } from '@/dump/report-artifact-store';
import { afterEach, beforeEach, describe, expect, it, rs } from '@rstest/core';

rs.mock('node:fs/promises', { spy: true });

const originalPlatform = process.platform;
const mockedRename = rs.mocked(rename);

describe('writeReportArtifactFile', () => {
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
