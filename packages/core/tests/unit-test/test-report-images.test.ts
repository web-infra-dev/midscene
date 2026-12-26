import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import * as files from 'node:fs' with { rstest: 'importActual' };
import { readFile } from 'node:fs/promises';
import * as promises from 'node:fs/promises' with { rstest: 'importActual' };
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TestReportImages } from '@/dump/test-report-images';
import { afterEach, beforeEach, expect, it, rs } from '@rstest/core';

rs.mock('node:fs', () => ({
  ...files,
  readFileSync: rs.fn(files.readFileSync),
}));
rs.mock('node:fs/promises', () => ({
  ...promises,
  readFile: rs.fn(promises.readFile),
}));

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'test-images-'));
});
afterEach(() => {
  rs.clearAllMocks();
  rmSync(root, { recursive: true, force: true });
});

const ref = (id: string) => ({
  type: 'midscene_screenshot_ref',
  id,
  capturedAt: Number(id),
  mimeType: 'image/jpeg',
  storage: 'file',
  path: './frame.jpeg',
});

it.each(['rewriteSync', 'rewriteAsync'] as const)(
  '%s reuses one file per origin and MIME type within a rewrite',
  async (method) => {
    const source = join(root, 'agent.html');
    const frame = join(root, 'frame.jpeg');
    writeFileSync(frame, 'first');
    mkdirSync(join(root, 'other'));
    writeFileSync(join(root, 'other', 'frame.jpeg'), 'second');
    const images = new TestReportImages(join(root, 'out.html'), true);
    const refs = [
      ref('1'),
      ref('2'),
      ref('3'),
      { ...ref('4'), mimeType: 'image/png' },
    ];
    const data = await images[method](
      JSON.stringify(refs),
      source,
      new Map([['3', join(root, 'other', 'in.html')]]),
    );
    const [first, second, other, png] = JSON.parse(data);
    expect(
      method === 'rewriteSync' ? readFileSync : readFile,
    ).toHaveBeenCalledTimes(3);
    expect(second).toEqual({ ...ref('2'), path: first.path });
    expect(files.readFileSync(join(root, other.path), 'utf8')).toBe('second');
    expect(png.path).toMatch(/\.png$/);
    writeFileSync(frame, 'third');
    const next = JSON.parse(
      await images[method](JSON.stringify(ref('5')), source),
    );
    expect(files.readFileSync(join(root, next.path), 'utf8')).toBe('third');
  },
);

it.each(['rewriteSync', 'rewriteAsync'] as const)(
  '%s retries missing inputs and failed writes',
  async (method) => {
    const out = join(root, 'out');
    const images = new TestReportImages(join(out, 'index.html'), true);
    const copy = async () =>
      images[method](
        JSON.stringify([ref('1'), ref('2')]),
        join(root, 'agent.html'),
      );
    await expect(copy()).rejects.toThrow();
    writeFileSync(join(root, 'frame.jpeg'), 'bytes');
    writeFileSync(out, 'block directory');
    await expect(copy()).rejects.toThrow();
    rmSync(out);
    const [first, second] = JSON.parse(await copy());
    expect(second.path).toBe(first.path);
    expect(files.readFileSync(join(out, first.path), 'utf8')).toBe('bytes');
  },
);
