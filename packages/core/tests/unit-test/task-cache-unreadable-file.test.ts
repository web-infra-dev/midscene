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

  const writeFile = (content: string) => {
    dir = mkdtempSync(join(tmpdir(), 'midscene-cache-'));
    const file = join(dir, 'login.cache.yaml');

    writeFileSync(file, content);
    return { file, content };
  };

  const writeCacheFile = (caches: string, version = getMidsceneVersion()) =>
    writeFile(
      `midsceneVersion: ${version}\ncacheId: login\ncaches:\n${caches}`,
    );

  const validRecord = locateRecord('Login', '/button');
  const header = 'midsceneVersion: 1.0.0\ncacheId: login\n';
  it.each([
    ['empty document', ''],
    ['missing version', `cacheId: login\ncaches:\n${validRecord}`],
    [
      'invalid version',
      `midsceneVersion: broken\ncacheId: login\ncaches:\n${validRecord}`,
    ],
    ['numeric version', 'midsceneVersion: 1\ncacheId: login\ncaches: []'],
    ['invalid cache ID', 'midsceneVersion: 1.0.0\ncacheId: {}\ncaches: []'],
    ['missing caches', header],
    ['null caches', `${header}caches: null`],
    ['non-array caches', `${header}caches: {}`],
    ['null entry', `${header}caches:\n${validRecord}  - null`],
    ['unknown entry', `${header}caches: [{type: other, prompt: Login}]`],
    [
      'invalid plan',
      `${header}caches: [{type: plan, prompt: Login, yamlWorkflow: 42}]`,
    ],
    [
      'invalid locate',
      `${header}caches: [{type: locate, prompt: Login, cache: []}]`,
    ],
  ])('protects the original file for %s', (_, content) => {
    const { file } = writeFile(content);
    expect(() => new TaskCache('login', true, file)).toThrow(
      `Failed to read cache file ${file}`,
    );
    expect(readFileSync(file, 'utf8')).toBe(content);
  });

  it('still ignores unsupported versions before checking their record format', () => {
    const { file } = writeCacheFile('  - type: legacy', '0.16.9');
    expect(new TaskCache('login', true, file).cache.caches).toEqual([]);
  });

  it.each(['0.16.10', '0.16.9-beta.1'])(
    'keeps legacy xpaths for %s',
    (version) => {
      const { file } = writeCacheFile(
        '  - {type: locate, prompt: Login, xpaths: [/button]}',
        version,
      );
      const cache = new TaskCache('login', true, file);
      expect(
        cache.matchLocateCache('Login')?.cacheContent.cache?.xpaths,
      ).toEqual(['/button']);
    },
  );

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

  it('preserves additional fields when flushing a valid cache', () => {
    const { file } = writeFile(
      `${header}metadata: keep-me\ncaches:\n${validRecord}`,
    );
    const cache = new TaskCache('login', true, file);
    cache.flushCacheToFile();
    expect(readFileSync(file, 'utf8')).toContain('metadata: keep-me');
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
