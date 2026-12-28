import { gzipSync } from 'node:zlib';
import { DEFERRED_DELTA_IMAGE_PREFIX } from '@midscene/visualizer';
import { afterEach, describe, expect, it } from '@rstest/core';
import { hydrateDirectoryReport } from './directory-report';
import {
  OnDemandDeltaImageStore,
  decompressGzipBase64,
  hydrateCompressedDumpScripts,
  hydrateDeltaImages,
} from './report-media-decoder';

function createMockScriptElement(
  initialText: string,
  attrsInit: Record<string, string> = {},
) {
  const attrs = new Map<string, string>(Object.entries(attrsInit));
  return {
    textContent: initialText,
    getAttribute: (name: string) => attrs.get(name) ?? null,
    removeAttribute: (name: string) => {
      attrs.delete(name);
    },
  };
}

describe('report-media-decoder', () => {
  const originalCreateImageBitmap = globalThis.createImageBitmap;
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.createImageBitmap = originalCreateImageBitmap;
    globalThis.fetch = originalFetch;
  });

  it('decompresses gzip-base64 payloads', async () => {
    const original = JSON.stringify({
      groupName: 'compressed-demo',
      executions: [{ id: 'e1', name: 'step-1', tasks: [] }],
    });
    const b64 = gzipSync(Buffer.from(original, 'utf-8')).toString('base64');
    const decoded = await decompressGzipBase64(b64);
    expect(decoded).toBe(original);
  });

  it('hydrates gzip-base64 dump and test-runner scripts in place', async () => {
    const dumpJson = JSON.stringify({
      groupName: 'test-group',
      executions: [],
    });
    const runnerJson = JSON.stringify({
      schemaVersion: 1,
      kind: 'test-runner',
      projects: [],
    });

    const dumpScript = createMockScriptElement(
      gzipSync(Buffer.from(dumpJson, 'utf-8')).toString('base64'),
      { 'data-encoding': 'gzip-base64' },
    );
    const runnerScript = createMockScriptElement(
      gzipSync(Buffer.from(runnerJson, 'utf-8')).toString('base64'),
      { 'data-encoding': 'gzip-base64' },
    );

    const mockDoc = {
      querySelectorAll: () => [dumpScript, runnerScript],
    } as unknown as Document;

    await hydrateCompressedDumpScripts(mockDoc);
    expect(dumpScript.getAttribute('data-encoding')).toBeNull();
    expect(dumpScript.textContent).toBe(dumpJson);
    expect(runnerScript.getAttribute('data-encoding')).toBeNull();
    expect(runnerScript.textContent).toBe(runnerJson);
  });

  it('hydrates delta canvases using dynamic patch strip columns and isolates corrupt delta frames', async () => {
    const drawCalls: Array<unknown[]> = [];
    const createdCanvases: Array<{ width: number; height: number }> = [];

    // Mock fetch + createImageBitmap so we can verify exact tile blits in Node
    globalThis.fetch = (async (uri: string | URL | Request) => ({
      blob: async () => ({ uri: String(uri) }) as unknown as Blob,
    })) as typeof fetch;
    globalThis.createImageBitmap = (async (blob: any) => {
      const uri = String(blob.uri);
      // Keyframe is 640x640; wide patch strip has 18 columns (18 * 32 = 576px wide)
      if (uri.includes('PATCH_WIDE')) {
        return {
          uri,
          width: 18 * 32,
          height: 32,
          close: () => {},
        } as unknown as ImageBitmap;
      }
      return {
        uri,
        width: 640,
        height: 640,
        close: () => {},
      } as unknown as ImageBitmap;
    }) as typeof createImageBitmap;

    const keyScript = createMockScriptElement('data:image/webp;base64,KEY0', {
      'data-id': 'img-key',
    });
    // 18 tiles changed (indices 0..17); with 18 strip columns, tile k=17 is at sx=17*32, sy=0
    const validDeltaPayload = JSON.stringify({
      b: 'img-key',
      w: 640,
      h: 640,
      t: 32,
      dy: -16,
      c: Array.from({ length: 18 }, (_, i) => i),
      p: 'data:image/webp;base64,PATCH_WIDE',
    });
    const validDeltaScript = createMockScriptElement(validDeltaPayload, {
      'data-id': 'img-delta-ok',
      'data-encoding': 'delta',
    });
    const corruptDeltaScript = createMockScriptElement('{corrupt-json', {
      'data-id': 'img-delta-corrupt',
      'data-encoding': 'delta',
    });
    const missingBaseDeltaScript = createMockScriptElement(
      JSON.stringify({
        b: 'nonexistent-base',
        w: 640,
        h: 640,
        t: 32,
        c: [0],
        p: 'data:image/webp;base64,PATCH_WIDE',
      }),
      {
        'data-id': 'img-delta-missing-base',
        'data-encoding': 'delta',
      },
    );

    const mockDoc = {
      querySelectorAll: (selector: string) => {
        if (selector.includes('data-encoding="delta"')) {
          return [corruptDeltaScript, missingBaseDeltaScript, validDeltaScript];
        }
        return [
          keyScript,
          corruptDeltaScript,
          missingBaseDeltaScript,
          validDeltaScript,
        ];
      },
      createElement: (tag: string) => {
        expect(tag).toBe('canvas');
        const canvas = {
          width: 0,
          height: 0,
          getContext: () => ({
            drawImage: (...args: unknown[]) => {
              drawCalls.push(args);
            },
          }),
          toDataURL: () => 'data:image/jpeg;base64,HYDRATED_OK',
        };
        createdCanvases.push(canvas);
        return canvas;
      },
    } as unknown as Document;

    const imageCache = new Map<string, string>();
    await hydrateDeltaImages(mockDoc, imageCache);

    // Valid delta frame succeeds even though two sibling delta frames are broken
    expect(imageCache.get('img-delta-ok')).toBe(
      'data:image/jpeg;base64,HYDRATED_OK',
    );
    expect(imageCache.has('img-delta-corrupt')).toBe(false);
    expect(imageCache.has('img-delta-missing-base')).toBe(false);

    // Verify dynamic 18-column patch strip blit: tile k=17 drew from sx=17*32=544, sy=0
    const tile17Draw = drawCalls.find(
      (args) =>
        args.length === 9 &&
        args[1] === 17 * 32 &&
        args[2] === 0 &&
        args[5] === 17 * 32 &&
        args[6] === 0,
    );
    expect(tile17Draw).toBeDefined();
  });

  it('chains hydrateDirectoryReport into hydrateCompressedDumpScripts cleanly when manifest omits data-encoding', async () => {
    const plainDump = JSON.stringify({
      groupName: 'exported-from-gzip-single-html',
      executions: [{ id: 'e-dir-1', name: 'step', tasks: [] }],
    });
    const manifest = {
      schemaVersion: 1,
      kind: 'agent',
      reportId: 'rep-dir-1',
      entry: 'index.html',
      status: 'complete',
      groups: [
        {
          id: 'group-1',
          status: 'complete',
          attributes: {
            'data-screenshot-mode': 'directory',
            'data-report-kind': 'agent',
          },
          dumps: ['data/group-1/1.json'],
        },
      ],
    };

    const insertedScripts: Array<{
      type: string;
      textContent: string;
      attrs: Map<string, string>;
      getAttribute: (name: string) => string | null;
      setAttribute: (name: string, value: string) => void;
      removeAttribute: (name: string) => void;
    }> = [];

    const markerAttrs = new Map<string, string>();
    const marker = {
      textContent: JSON.stringify('report.json'),
      getAttribute: (name: string) => markerAttrs.get(name) ?? null,
      setAttribute: (name: string, value: string) => {
        markerAttrs.set(name, value);
      },
      parentNode: {
        insertBefore: (el: (typeof insertedScripts)[number]) => {
          insertedScripts.push(el);
        },
      },
    };

    const mockDoc = {
      baseURI: 'http://127.0.0.1:8080/exported/index.html',
      querySelector: (selector: string) =>
        selector.includes('midscene_report_artifact') ? marker : null,
      querySelectorAll: (selector: string) => {
        if (selector.includes('data-encoding="gzip-base64"')) {
          return insertedScripts.filter(
            (s) => s.getAttribute('data-encoding') === 'gzip-base64',
          );
        }
        return insertedScripts;
      },
      createElement: () => {
        const attrs = new Map<string, string>();
        return {
          type: '',
          textContent: '',
          attrs,
          getAttribute: (name: string) => attrs.get(name) ?? null,
          setAttribute: (name: string, value: string) => {
            attrs.set(name, value);
          },
          removeAttribute: (name: string) => {
            attrs.delete(name);
          },
        };
      },
    } as unknown as Document;

    const mockFetch = (async (url: string | URL | Request) => {
      const href = String(url);
      if (href.endsWith('/report.json')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify(manifest),
        };
      }
      if (href.endsWith('/data/group-1/1.json')) {
        return { ok: true, status: 200, text: async () => plainDump };
      }
      return { ok: false, status: 404, text: async () => '' };
    }) as typeof fetch;

    await hydrateDirectoryReport(mockDoc, mockFetch);
    await hydrateCompressedDumpScripts(mockDoc);

    expect(insertedScripts).toHaveLength(1);
    expect(insertedScripts[0].getAttribute('data-encoding')).toBeNull();
    expect(JSON.parse(insertedScripts[0].textContent)).toEqual(
      JSON.parse(plainDump),
    );
  });

  it('decodes delta chains lazily on demand, deduplicates ancestor decodes, and revokes evicted unpinned URLs', async () => {
    const prevImage = globalThis.Image;
    const prevCreateBitmap = globalThis.createImageBitmap;
    const prevCreateObjectUrl = URL.createObjectURL;
    const prevRevokeObjectUrl = URL.revokeObjectURL;

    let decodedImageCount = 0;
    let blobSeq = 0;
    const revokedUrls: string[] = [];

    globalThis.createImageBitmap =
      undefined as unknown as typeof createImageBitmap;
    globalThis.Image = class MockLazyImage {
      width = 64;
      height = 64;
      naturalWidth = 64;
      naturalHeight = 64;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        decodedImageCount++;
        queueMicrotask(() => this.onload?.());
      }
    } as unknown as typeof Image;
    URL.createObjectURL = () => `blob:mock-${++blobSeq}`;
    URL.revokeObjectURL = (url: string) => {
      revokedUrls.push(url);
    };

    try {
      const baseEl = createMockScriptElement('data:image/webp;base64,BASE', {
        'data-id': 'f0',
      });
      const delta1 = createMockScriptElement(
        JSON.stringify({
          b: 'f0',
          w: 64,
          h: 64,
          t: 32,
          c: [0],
          p: 'data:image/webp;base64,P1',
        }),
        { 'data-id': 'f1', 'data-encoding': 'delta' },
      );
      const delta2 = createMockScriptElement(
        JSON.stringify({
          b: 'f1',
          w: 64,
          h: 64,
          t: 32,
          c: [1],
          p: 'data:image/webp;base64,P2',
        }),
        { 'data-id': 'f2', 'data-encoding': 'delta' },
      );
      const delta3 = createMockScriptElement(
        JSON.stringify({
          b: 'f2',
          w: 64,
          h: 64,
          t: 32,
          c: [2],
          p: 'data:image/webp;base64,P3',
        }),
        { 'data-id': 'f3', 'data-encoding': 'delta' },
      );
      const unusedDelta = createMockScriptElement(
        JSON.stringify({
          b: 'f0',
          w: 64,
          h: 64,
          t: 32,
          c: [3],
          p: 'data:image/webp;base64,P_UNUSED',
        }),
        { 'data-id': 'f-unused', 'data-encoding': 'delta' },
      );

      const mockDoc = {
        querySelectorAll: () => [baseEl, delta1, delta2, delta3, unusedDelta],
        createElement: () => ({
          width: 0,
          height: 0,
          getContext: () => ({ drawImage: () => {} }),
          toBlob: (cb: (b: Blob | null) => void) => cb(new Blob(['img'])),
          toDataURL: () => 'data:image/jpeg;base64,FALLBACK',
        }),
      } as unknown as Document;

      const store = new OnDemandDeltaImageStore(mockDoc, {
        maxCachedCanvases: 4,
        maxCachedUrls: 2,
      });

      // Zero frames decoded at index time
      expect(decodedImageCount).toBe(0);
      expect(store.isDeltaImage('f2')).toBe(true);
      expect(store.isDeltaImage('f0')).toBe(false);

      // Concurrent requests for f1 and f2 share f0/f1 ancestor decoding (f0 + P1 + P2 = 3 decodes total)
      const [u1, u2] = await Promise.all([
        store.resolveUrl(`${DEFERRED_DELTA_IMAGE_PREFIX}f1`),
        store.resolveUrl(`${DEFERRED_DELTA_IMAGE_PREFIX}f2`),
      ]);
      expect(u1).toBe('blob:mock-1');
      expect(u2).toBe('blob:mock-2');
      expect(decodedImageCount).toBe(3);

      // Pin f1 so LRU eviction skips f1 and evicts unpinned f2 when f3 is decoded
      store.pin('f1');
      const u3 = await store.resolveUrl(`${DEFERRED_DELTA_IMAGE_PREFIX}f3`);
      expect(u3).toBe('blob:mock-3');
      expect(store.getCachedUrl('f1')).toBe('blob:mock-1');
      expect(store.getCachedUrl('f2')).toBeUndefined();
      expect(revokedUrls).toEqual(['blob:mock-2']);

      // Disposing revokes all remaining Blob URLs and clears caches
      store.dispose();
      expect(revokedUrls).toContain('blob:mock-1');
      expect(revokedUrls).toContain('blob:mock-3');
      expect(store.getStats().cachedUrlCount).toBe(0);
      expect(store.getStats().cachedCanvasCount).toBe(0);
    } finally {
      globalThis.Image = prevImage;
      globalThis.createImageBitmap = prevCreateBitmap;
      URL.createObjectURL = prevCreateObjectUrl;
      URL.revokeObjectURL = prevRevokeObjectUrl;
    }
  });
});
