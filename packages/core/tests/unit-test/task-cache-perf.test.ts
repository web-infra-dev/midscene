import { mkdtempSync, readFileSync, rmSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { type LocateCache, type PlanningCache, TaskCache } from '@/agent';
import { afterEach, describe, expect, it } from '@rstest/core';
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
