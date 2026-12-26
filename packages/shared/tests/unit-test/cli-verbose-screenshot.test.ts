import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collectScreenshotRefs } from '@/cli/verbose-screenshot';
import { afterEach, beforeEach, describe, expect, it, rs } from '@rstest/core';

describe('verbose inline screenshot exports', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'midscene-verbose-'));
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const options = () => ({
    cache: new Map<string, string>(),
    itemCache: new WeakMap<object, { key: string; path: string }>(),
    exportMode: 'report' as const,
    reportFile: join(root, 'report.html'),
  });
  const ref = {
    type: 'midscene_screenshot_ref',
    storage: 'inline',
    id: 'shot',
    mimeType: 'image/png',
  };
  const item = (read: () => string) => ({
    [Symbol.for('@midscene/core/screenshot-item')]: true,
    toSerializable: () => ref,
    get rawBase64() {
      return read();
    },
  });

  it('reuses the exported file without retaining bytes or rereading the report', () => {
    const opts = options();
    const read = rs.fn(() => 'Zm9v');
    const shot = item(read);
    const task = {
      recorder: [{ screenshot: shot, timing: 'before' }],
      uiContext: { screenshot: shot },
    };
    const path = join(root, 'screenshots', 'shot.png');
    const first = collectScreenshotRefs(task, opts);
    expect(first).toHaveLength(2);
    expect(first[0]).toMatchObject({ path, timing: 'before' });
    expect(collectScreenshotRefs(task, opts)).toEqual(first);
    expect(read).toHaveBeenCalledOnce();
    expect(opts.cache.size).toBe(0);
    expect(readFileSync(path, 'utf8')).toBe('foo');
    rmSync(path);
    expect(collectScreenshotRefs(task, opts)).toEqual(first);
    expect(readFileSync(path, 'utf8')).toBe('foo');
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('preserves destination changes, errors, file references and opt-out', () => {
    const opts = options();
    const read = rs.fn(() => 'Zm9v');
    const shot = item(read);
    const [first] = collectScreenshotRefs(shot, opts);
    expect(first.path).toBe(join(root, 'screenshots', 'shot.png'));
    expect(
      collectScreenshotRefs(shot, { ...opts, exportMode: 'none' })[0],
    ).not.toHaveProperty('path');
    const file = { ...ref, storage: 'file', path: './persisted.png' };
    expect(collectScreenshotRefs(file, opts)[0].path).toBe(file.path);
    expect(read).toHaveBeenCalledOnce();
    const second = { ...opts, reportFile: join(root, 'second', 'index.html') };
    writeFileSync(join(root, 'second'), 'block');
    expect(collectScreenshotRefs(shot, second)[0]).not.toHaveProperty('path');
    rmSync(join(root, 'second'));
    expect(collectScreenshotRefs(shot, second)[0].path).toBe(
      join(root, 'second', 'screenshots', 'shot.png'),
    );
    const missing = item(() => {
      throw new Error('source missing');
    });
    expect(collectScreenshotRefs(missing, second)[0]).not.toHaveProperty(
      'path',
    );
  });

  it('keeps content-based handling for mutable generic values', () => {
    const opts = options();
    const shot = {
      ...ref,
      rawBase64: 'Zm9v',
      get [Symbol.for('@midscene/core/screenshot-item')]() {
        throw new Error('unsupported property');
      },
    };
    const [first] = collectScreenshotRefs(shot, opts);
    rmSync(String(first.path));
    shot.rawBase64 = 'YmFy';
    const [updated] = collectScreenshotRefs(shot, opts);
    expect(readFileSync(String(updated.path), 'utf8')).toBe('bar');
    shot.rawBase64 = '';
    expect(collectScreenshotRefs(shot, opts)[0]).not.toHaveProperty('path');
  });
});
