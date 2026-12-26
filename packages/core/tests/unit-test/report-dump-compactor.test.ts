import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { open } from 'node:fs/promises';
import * as fs from 'node:fs/promises' with { rstest: 'importActual' };
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  generateDumpScriptTag,
  generateImageScriptTag,
} from '@/dump/html-utils';
import { compactReportDumps } from '@/dump/report-dump-compactor';
import { ReportActionDump } from '@/types';
import { afterEach, beforeEach, expect, it, rs } from '@rstest/core';
import { defaultReportMeta } from './test-helpers/report-generator';

rs.mock('node:fs/promises', () => ({ ...fs, open: rs.fn(fs.open) }));

let root: string;
let report: string;
const dump = generateDumpScriptTag(
  new ReportActionDump({ ...defaultReportMeta, executions: [] }).serialize(),
  { 'data-group-id': 'agent' },
);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'midscene-compact-'));
  report = join(root, 'report.html');
});

afterEach(() => {
  rs.resetAllMocks();
  rmSync(root, { recursive: true, force: true });
});

it('batches separators and preserves bytes around a large inline image', async () => {
  const image = generateImageScriptTag('image', 'A'.repeat(100_000));
  // Together the small spans cross the buffer limit before the image.
  const separator = '\n📝'.repeat(150);
  writeFileSync(
    report,
    `${(separator + dump).repeat(100)}${image}${separator}${dump}tail`,
  );
  let writes = 0;
  rs.mocked(open).mockImplementationOnce(async (...args) => {
    const file = await fs.open(...args);
    const write = file.write.bind(file);
    // Force short writes to exercise retries for both large and buffered data.
    file.write = (async (data: Buffer, offset: number, length: number) => {
      writes++;
      return write(data, offset, Math.min(length, 8192), null);
    }) as typeof file.write;
    return file;
  });
  await compactReportDumps(report);
  expect(readFileSync(report, 'utf8')).toBe(
    `${separator.repeat(100)}${image}${separator}${dump}tail`,
  );
  expect(writes).toBeLessThan(30);
});

it('keeps the source and removes the temporary file if the final flush stalls', async () => {
  const html = `${dump}\n${dump}`;
  writeFileSync(report, html);
  rs.mocked(open).mockImplementationOnce(async (...args) => {
    const file = await fs.open(...args);
    rs.spyOn(file, 'write').mockResolvedValueOnce({
      bytesWritten: 0,
      buffer: '',
    });
    return file;
  });
  await expect(compactReportDumps(report)).rejects.toThrow(
    'Failed to make progress',
  );
  expect(readFileSync(report, 'utf8')).toBe(html);
  expect(readdirSync(root)).toEqual(['report.html']);
});
