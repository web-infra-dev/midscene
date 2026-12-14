import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TaskCache } from '@/agent';
import { getMidsceneVersion } from '@/agent/utils';
import { afterEach, describe, expect, it } from '@rstest/core';

const locateRecord = (prompt: string, xpath: string) =>
  `  - type: locate\n    prompt: ${prompt}\n    cache:\n      xpaths:\n        - ${xpath}\n`;

describe('TaskCache with a cache file that cannot be parsed', () => {
  let dir: string | undefined;

  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  const writeCacheFile = (caches: string) => {
    dir = mkdtempSync(join(tmpdir(), 'midscene-cache-'));
    const file = join(dir, 'login.cache.yaml');
    const content = `midsceneVersion: ${getMidsceneVersion()}\ncacheId: login\ncaches:\n${caches}`;
    writeFileSync(file, content);
    return { file, content };
  };

  it('throws instead of starting empty and keeps the file unchanged', () => {
    const { file, content } = writeCacheFile(
      [
        locateRecord('the Login button', '/html/body/button'),
        '<<<<<<< HEAD\n',
        locateRecord('the Search box', '/html/body/header/input'),
        '=======\n',
        locateRecord('the Search box', '/html/body/nav/input'),
        '>>>>>>> feature\n',
      ].join(''),
    );

    expect(() => new TaskCache('login', true, file)).toThrow(
      `Failed to read cache file ${file}`,
    );
    expect(readFileSync(file, 'utf8')).toBe(content);
  });

  it('still loads a valid cache file', () => {
    const { file } = writeCacheFile(
      locateRecord('the Login button', '/html/body/button'),
    );

    const cache = new TaskCache('login', true, file);

    expect(
      cache.matchLocateCache('the Login button')?.cacheContent.cache?.xpaths,
    ).toEqual(['/html/body/button']);
  });
});
