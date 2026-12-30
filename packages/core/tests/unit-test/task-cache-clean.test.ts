import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type LocateCache, TaskCache } from '@/agent/task-cache';
import { afterEach, beforeEach, describe, expect, it } from '@rstest/core';

const locate = (prompt: string, xpath = prompt): LocateCache => ({
  type: 'locate',
  prompt,
  cache: { xpaths: [xpath] },
});

describe('cleaning unused cache records', () => {
  let dir: string;
  const open = (readOnly = false) =>
    new TaskCache('test', true, undefined, { cacheDir: dir, readOnly });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'midscene-clean-'));
    const seed = open();
    seed.appendCache(locate('unused'));
    seed.appendCache(locate('submit'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it.each([false, true])(
    'keeps used and new records across consecutive flushes (readOnly=%s)',
    (readOnly) => {
      const cache = open(readOnly);
      expect(cache.matchLocateCache('submit')).toBeDefined();
      cache.appendCache(locate('new'));
      cache.flushCacheToFile({ cleanUnused: true });
      cache.flushCacheToFile({ cleanUnused: true });
      const saved = open();
      expect(saved.matchLocateCache('unused')).toBeUndefined();
      expect(saved.matchLocateCache('submit')).toBeDefined();
      expect(saved.matchLocateCache('new')).toBeDefined();
    },
  );

  it('keeps consumed records consumed and still handles misses', () => {
    const cache = open();
    expect(cache.matchLocateCache('submit')).toBeDefined();
    cache.flushCacheToFile({ cleanUnused: true });
    expect(cache.matchLocateCache('missing')).toBeUndefined();
    expect(cache.matchLocateCache('submit')).toBeUndefined();
    cache.appendCache(locate('new'));
    expect(cache.matchLocateCache('new')).toBeUndefined();
  });

  it.each(['before', 'after'])(
    'repairs a hit marked stale %s cleanup',
    (when) => {
      const cache = open();
      expect(cache.matchLocateCache('submit')).toBeDefined();
      cache.appendCache(locate('new'));
      if (when === 'before') cache.markLocateCacheStale('submit');
      cache.flushCacheToFile({ cleanUnused: true });
      if (when === 'after') cache.markLocateCacheStale('submit');
      cache.updateOrAppendCacheRecord(locate('submit', 'corrected'));
      const saved = open();
      expect(
        saved.matchLocateCache('submit')?.cacheContent.cache?.xpaths,
      ).toEqual(['corrected']);
      expect(saved.matchLocateCache('new')?.cacheContent.cache?.xpaths).toEqual(
        ['new'],
      );
      expect(saved.matchLocateCache('unused')).toBeUndefined();
    },
  );
});
