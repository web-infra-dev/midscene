import { mkdtempSync, readFileSync, rmSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { type LocateCache, type PlanningCache, TaskCache } from '@/agent';
import { afterEach, describe, expect, it, rs } from '@rstest/core';
import yaml from 'js-yaml';

const tempDirs: string[] = [];

function createTempCacheFile(name: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'midscene-task-cache-perf-'));
  tempDirs.push(dir);
  return join(dir, `${name}.cache.yaml`);
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('TaskCache performance & incremental YAML correctness', () => {
  it('produces byte-for-byte identical YAML for incremental appends and mixed plan/locate ordering', () => {
    const cacheFile = createTempCacheFile('yaml-identity');
    const cache = new TaskCache('yaml-identity', true, cacheFile);

    const plan1: PlanningCache = {
      type: 'plan',
      prompt: 'open settings',
      yamlWorkflow:
        'tasks:\n  - name: open settings\n\n    flow:\n      - aiTap: "Settings: menu"\n',
    };
    const locate1: LocateCache = {
      type: 'locate',
      prompt: 'settings icon',
      cache: { xpaths: ['/html/body/header/button[1]'] },
    };
    const locate2: LocateCache = {
      type: 'locate',
      prompt: 'save button',
      cache: { xpaths: ['/html/body/main/button[2]'] },
    };
    const plan2: PlanningCache = {
      type: 'plan',
      prompt: 'submit form',
      yamlWorkflow:
        'tasks:\n  - name: submit\n    flow:\n      - aiTap: save\n',
    };

    cache.appendCache(plan1);
    cache.appendCache(locate1);
    cache.appendCache(locate2);
    // Appending a plan after locates triggers sorted rewrite so plans stay first.
    cache.appendCache(plan2);

    const onDisk = readFileSync(cacheFile, 'utf8');
    const expected = yaml.dump(
      {
        midsceneVersion: cache.cache.midsceneVersion,
        cacheId: cache.cacheId,
        caches: [plan1, plan2, locate1, locate2],
      },
      { lineWidth: -1 },
    );
    expect(onDisk).toBe(expected);
  });

  it('recovers cleanly if the cache file is deleted externally before an incremental append', () => {
    const cacheFile = createTempCacheFile('deleted-file');
    const cache = new TaskCache('deleted-file', true, cacheFile);

    cache.appendCache({
      type: 'locate',
      prompt: 'first',
      cache: { xpaths: ['//a[1]'] },
    });
    unlinkSync(cacheFile);

    cache.appendCache({
      type: 'locate',
      prompt: 'second',
      cache: { xpaths: ['//a[2]'] },
    });

    const reloaded = new TaskCache('deleted-file', true, cacheFile);
    expect(
      reloaded.matchLocateCache('first')?.cacheContent.cache?.xpaths,
    ).toEqual(['//a[1]']);
    expect(
      reloaded.matchLocateCache('second')?.cacheContent.cache?.xpaths,
    ).toEqual(['//a[2]']);
  });

  it('matches object prompts with different key orders via canonical index', () => {
    const cacheFile = createTempCacheFile('canonical-key');
    const writer = new TaskCache('canonical-key', true, cacheFile);
    writer.appendCache({
      type: 'locate',
      prompt: {
        prompt: 'click icon',
        images: [{ name: 'ref', url: 'https://example.com/a.png' }],
      },
      cache: { xpaths: ['//img[@alt="ref"]'] },
    });

    const reader = new TaskCache('canonical-key', true, cacheFile);
    const matched = reader.matchLocateCache({
      images: [{ url: 'https://example.com/a.png', name: 'ref' }],
      prompt: 'click icon',
    });
    expect(matched?.cacheUsable).toBe(true);
    expect(matched?.cacheContent.cache?.xpaths).toEqual(['//img[@alt="ref"]']);
  });

  it('does not drop unconsumed entries when distinct prompts share a promptKey', () => {
    const cacheFile = createTempCacheFile('prompt-key-collision');
    const cache = new TaskCache('prompt-key-collision', true, cacheFile);

    const promptWithUndefined = {
      prompt: 'click submit',
      convertHttpImage2Base64: undefined,
    };
    const promptWithoutUndefined = {
      prompt: 'click submit',
    };

    cache.cache.caches = [
      {
        type: 'locate',
        prompt: promptWithUndefined,
        cache: { xpaths: ['//button[@data-variant="with-undefined"]'] },
      },
      {
        type: 'locate',
        prompt: promptWithoutUndefined,
        cache: { xpaths: ['//button[@data-variant="plain"]'] },
      },
    ];
    cache.cacheOriginalLength = 2;

    const plainMatch = cache.matchLocateCache(promptWithoutUndefined);
    expect(plainMatch?.cacheContent.cache?.xpaths).toEqual([
      '//button[@data-variant="plain"]',
    ]);

    const undefinedKeyMatch = cache.matchLocateCache(promptWithUndefined);
    expect(undefinedKeyMatch?.cacheContent.cache?.xpaths).toEqual([
      '//button[@data-variant="with-undefined"]',
    ]);
  });

  it('keeps matched, original-length, and stale tracking sound after cleanUnused compaction', () => {
    const cacheFile = createTempCacheFile('clean-unused-compaction');
    const writer = new TaskCache('clean-unused-compaction', true, cacheFile);
    writer.appendCache({
      type: 'locate',
      prompt: 'unused-button',
      cache: { xpaths: ['//button[@id="unused"]'] },
    });
    writer.appendCache({
      type: 'locate',
      prompt: 'used-button',
      cache: { xpaths: ['//button[@id="used"]'] },
    });

    const reader = new TaskCache('clean-unused-compaction', true, cacheFile);
    expect(
      reader.matchLocateCache('used-button')?.cacheContent.cache?.xpaths,
    ).toEqual(['//button[@id="used"]']);
    reader.appendCache({
      type: 'locate',
      prompt: 'new-button',
      cache: { xpaths: ['//button[@id="new"]'] },
    });

    reader.flushCacheToFile({ cleanUnused: true });

    expect(reader.cache.caches).toHaveLength(2);
    expect(reader.cacheOriginalLength).toBe(1);
    // Already-consumed entry at shifted index 0 must not match again.
    expect(reader.matchLocateCache('used-button')).toBeUndefined();
    // Newly appended entry must not become matchable in the same run.
    expect(reader.matchLocateCache('new-button')).toBeUndefined();

    // Marking the compacted record stale still replaces it in place.
    reader.markLocateCacheStale('used-button');
    reader.updateOrAppendCacheRecord({
      type: 'locate',
      prompt: 'used-button',
      cache: { xpaths: ['//button[@id="used-updated"]'] },
    });

    const reloaded = new TaskCache('clean-unused-compaction', true, cacheFile);
    expect(reloaded.cache.caches).toHaveLength(2);
    expect(
      reloaded.matchLocateCache('used-button')?.cacheContent.cache?.xpaths,
    ).toEqual(['//button[@id="used-updated"]']);
    expect(
      reloaded.matchLocateCache('new-button')?.cacheContent.cache?.xpaths,
    ).toEqual(['//button[@id="new"]']);
  });

  it('appends tail entries incrementally without full file rewrites', () => {
    const cacheFile = createTempCacheFile('structural-incremental-append');
    const cache = new TaskCache(
      'structural-incremental-append',
      true,
      cacheFile,
    );
    const flushSpy = rs.spyOn(cache, 'flushCacheToFile');

    try {
      // First write establishes canonical YAML on disk.
      cache.appendCache({
        type: 'locate',
        prompt: 'item-0',
        cache: { xpaths: ['//item[0]'] },
      });
      expect(flushSpy).toHaveBeenCalledTimes(1);

      // Subsequent tail locates must append incrementally with zero full flushes.
      for (let i = 1; i <= 20; i++) {
        cache.appendCache({
          type: 'locate',
          prompt: `item-${i}`,
          cache: { xpaths: [`//item[${i}]`] },
        });
      }
      expect(flushSpy).toHaveBeenCalledTimes(1);

      // A plan appended after locates must trigger a canonical full rewrite.
      cache.appendCache({
        type: 'plan',
        prompt: 'plan-1',
        yamlWorkflow: 'tasks:\n  - name: p\n    flow:\n      - aiTap: x\n',
      });
      expect(flushSpy).toHaveBeenCalledTimes(2);

      // Following locates resume incremental appending.
      for (let i = 21; i <= 25; i++) {
        cache.appendCache({
          type: 'locate',
          prompt: `item-${i}`,
          cache: { xpaths: [`//item[${i}]`] },
        });
      }
      expect(flushSpy).toHaveBeenCalledTimes(2);
    } finally {
      flushSpy.mockRestore();
    }
  });

  it('scales linearly for 500 appends and 500 indexed lookups', () => {
    const cacheFile = createTempCacheFile('scale-500');
    const count = 500;

    const writeStart = performance.now();
    const writer = new TaskCache('scale-500', true, cacheFile, {
      writeOnly: true,
    });
    for (let i = 0; i < count; i++) {
      writer.appendCache({
        type: 'locate',
        prompt: `Click toolbar action button #${i}`,
        cache: { xpaths: [`/html/body/div[1]/nav/button[${i + 1}]`] },
      });
    }
    const writeMs = performance.now() - writeStart;

    const reader = new TaskCache('scale-500', true, cacheFile);
    const matchStart = performance.now();
    for (let i = count - 1; i >= 0; i--) {
      const matched = reader.matchLocateCache(
        `Click toolbar action button #${i}`,
      );
      expect(matched?.cacheUsable).toBe(true);
      expect(matched?.cacheContent.cache?.xpaths).toEqual([
        `/html/body/div[1]/nav/button[${i + 1}]`,
      ]);
    }
    const matchMs = performance.now() - matchStart;

    // Previously O(N^2) yaml.dump + full file rewrite took ~1,500ms+ for 500 entries,
    // and O(N^2) linear scans took ~15-30ms (much higher under Istanbul coverage).
    // Generous CI budgets guard against O(N^2) regressions without flaking under --coverage.
    expect(writeMs).toBeLessThan(2000);
    expect(matchMs).toBeLessThan(500);
  });
});
