import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from '@rstest/core';
import {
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
});
