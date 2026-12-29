import {
  DEFERRED_DELTA_IMAGE_PREFIX,
  registerDeferredImageResolver,
  withResolvedDeferredImageUrl,
} from '@midscene/visualizer';
import { afterEach, describe, expect, it } from '@rstest/core';
import { buildMarkdownArchiveFilesForDownload } from './markdown-export';
import {
  OnDemandDeltaImageStore,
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
    registerDeferredImageResolver(null);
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

  it('does not emit unhandled rejections when a delta decode fails and the caller catches it', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);

    let bitmapClosed = false;
    globalThis.fetch = (async () => ({
      blob: async () => new Blob(['patch']),
    })) as unknown as typeof fetch;
    globalThis.createImageBitmap = (async () => ({
      width: 32,
      height: 32,
      close: () => {
        bitmapClosed = true;
      },
    })) as unknown as typeof createImageBitmap;

    try {
      const brokenDelta = createMockScriptElement(
        JSON.stringify({
          b: 'missing-base-id',
          w: 64,
          h: 64,
          t: 32,
          c: [0],
          p: 'data:image/webp;base64,PATCH',
        }),
        { 'data-id': 'broken-delta', 'data-encoding': 'delta' },
      );

      const mockDoc = {
        querySelectorAll: () => [brokenDelta],
        createElement: () => ({
          width: 0,
          height: 0,
          getContext: () => ({ drawImage: () => {} }),
        }),
      } as unknown as Document;

      const store = new OnDemandDeltaImageStore(mockDoc);
      await expect(
        store.resolveUrl(`${DEFERRED_DELTA_IMAGE_PREFIX}broken-delta`),
      ).rejects.toThrow('Missing base image "missing-base-id"');

      // Allow any detached promise rejections to surface in Node
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(unhandled).toEqual([]);
      expect(bitmapClosed).toBe(true);
      store.dispose();
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('does not revoke a freshly resolved URL when all 128 default cache slots are pinned, and protects export reads via lease', async () => {
    const prevImage = globalThis.Image;
    const prevCreateBitmap = globalThis.createImageBitmap;
    const prevCreateObjectUrl = URL.createObjectURL;
    const prevRevokeObjectUrl = URL.revokeObjectURL;

    let blobSeq = 0;
    const revokedUrls = new Set<string>();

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
        queueMicrotask(() => this.onload?.());
      }
    } as unknown as typeof Image;
    URL.createObjectURL = () => `blob:slot-${++blobSeq}`;
    URL.revokeObjectURL = (url: string) => {
      revokedUrls.add(url);
    };

    try {
      const elements = [
        createMockScriptElement('data:image/webp;base64,BASE', {
          'data-id': 'base',
        }),
      ];
      for (let i = 1; i <= 130; i++) {
        elements.push(
          createMockScriptElement(
            JSON.stringify({
              b: 'base',
              w: 64,
              h: 64,
              t: 32,
              c: [0],
              p: `data:image/webp;base64,P${i}`,
            }),
            { 'data-id': `frame-${i}`, 'data-encoding': 'delta' },
          ),
        );
      }

      const mockDoc = {
        querySelectorAll: () => elements,
        createElement: () => ({
          width: 0,
          height: 0,
          getContext: () => ({ drawImage: () => {} }),
          toBlob: (cb: (b: Blob | null) => void) => cb(new Blob(['img'])),
          toDataURL: () => 'data:image/jpeg;base64,FALLBACK',
        }),
      } as unknown as Document;

      // Default maxCachedUrls = 128
      const store = new OnDemandDeltaImageStore(mockDoc);
      registerDeferredImageResolver(store);

      // Fill and pin all 128 cache slots
      for (let i = 1; i <= 128; i++) {
        const src = `${DEFERRED_DELTA_IMAGE_PREFIX}frame-${i}`;
        store.pin(src);
        await store.resolveUrl(src);
      }
      expect(store.getStats().cachedUrlCount).toBe(128);
      expect(store.getStats().pinnedCount).toBe(128);
      expect(revokedUrls.size).toBe(0);

      // 129th unpinned request must NOT have its freshly created URL revoked immediately
      const url129 = await store.resolveUrl(
        `${DEFERRED_DELTA_IMAGE_PREFIX}frame-129`,
      );
      expect(revokedUrls.has(url129)).toBe(false);

      // Scoped lease (used by markdown/video export and timeline thumbnails) keeps
      // the 130th URL live across async fetch even while 128 slots are pinned,
      // then evicts & revokes it cleanly upon release.
      let fetchedUrl130 = '';
      globalThis.fetch = (async (input: string | URL | Request) => {
        const url = String(input);
        fetchedUrl130 = url;
        if (revokedUrls.has(url)) {
          return { ok: false, status: 404 };
        }
        return {
          ok: true,
          arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer,
        };
      }) as unknown as typeof fetch;

      const archive = await buildMarkdownArchiveFilesForDownload('# report', [
        {
          id: 'att-130',
          suggestedFileName: 'frame-130.jpeg',
          executionIndex: 0,
          taskIndex: 0,
          base64Data: `${DEFERRED_DELTA_IMAGE_PREFIX}frame-130`,
        },
      ]);
      expect(archive.packagedAttachmentCount).toBe(1);
      expect(archive.missingAttachmentCount).toBe(0);
      expect(archive.files['screenshots/frame-130.jpeg']).toEqual(
        new Uint8Array([1, 2, 3, 4]),
      );
      // After the lease completes and unpins, frame-130 is evicted and revoked
      expect(revokedUrls.has(fetchedUrl130)).toBe(true);

      // Direct lease helper check: stays live inside callback, revoked once callback exits
      let urlInsideLease = '';
      await withResolvedDeferredImageUrl(
        `${DEFERRED_DELTA_IMAGE_PREFIX}frame-130`,
        async (resolved) => {
          urlInsideLease = resolved;
          expect(revokedUrls.has(resolved)).toBe(false);
        },
      );
      expect(revokedUrls.has(urlInsideLease)).toBe(true);

      store.dispose();
    } finally {
      globalThis.Image = prevImage;
      globalThis.createImageBitmap = prevCreateBitmap;
      URL.createObjectURL = prevCreateObjectUrl;
      URL.revokeObjectURL = prevRevokeObjectUrl;
    }
  });
});
