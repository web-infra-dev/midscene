/** @rstest-environment jsdom */
import {
  DEFERRED_DELTA_IMAGE_PREFIX,
  DeferredImage,
  registerDeferredImageResolver,
  resolveDeferredImageUrl,
} from '@midscene/visualizer';
import { afterEach, beforeEach, describe, expect, it } from '@rstest/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import {
  type DeltaImageStoreLifecycleHandle,
  createDeltaImageStoreLifecycle,
} from './report-media-decoder';

async function flushAsync() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 15));
  });
}

describe('delta image store bfcache pagehide/pageshow recovery', () => {
  const prevImage = globalThis.Image;
  const prevCreateBitmap = globalThis.createImageBitmap;
  const prevCreateObjectUrl = URL.createObjectURL;
  const prevRevokeObjectUrl = URL.revokeObjectURL;
  const prevCreateElement = document.createElement.bind(document);

  let blobSeq = 0;
  let revokedUrls: Set<string>;
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let lifecycle: DeltaImageStoreLifecycleHandle | null = null;
  let addedScripts: HTMLScriptElement[] = [];

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    blobSeq = 0;
    revokedUrls = new Set();
    addedScripts = [];

    globalThis.createImageBitmap =
      undefined as unknown as typeof createImageBitmap;
    globalThis.Image = class MockImage {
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

    URL.createObjectURL = () => `blob:bfcache-${++blobSeq}`;
    URL.revokeObjectURL = (url: string) => {
      revokedUrls.add(url);
    };

    document.createElement = ((
      tagName: string,
      options?: ElementCreationOptions,
    ) => {
      const el = prevCreateElement(tagName, options);
      if (tagName.toLowerCase() === 'canvas') {
        Object.assign(el, {
          getContext: () => ({ drawImage: () => {} }),
          toBlob: (cb: (b: Blob | null) => void) => cb(new Blob(['jpeg'])),
          toDataURL: () => 'data:image/jpeg;base64,FALLBACK',
        });
      }
      return el;
    }) as typeof document.createElement;

    const appendScript = (
      id: string,
      body: string,
      encoding?: string,
    ): HTMLScriptElement => {
      const script = prevCreateElement('script');
      script.type = 'midscene-image';
      script.setAttribute('data-id', id);
      if (encoding) script.setAttribute('data-encoding', encoding);
      script.textContent = body;
      document.body.appendChild(script);
      addedScripts.push(script);
      return script;
    };

    appendScript('f0', 'data:image/webp;base64,BASE');
    appendScript(
      'f1',
      JSON.stringify({
        b: 'f0',
        w: 64,
        h: 64,
        t: 32,
        c: [0],
        p: 'data:image/webp;base64,P1',
      }),
      'delta',
    );
    appendScript(
      'f2',
      JSON.stringify({
        b: 'f1',
        w: 64,
        h: 64,
        t: 32,
        c: [1],
        p: 'data:image/webp;base64,P2',
      }),
      'delta',
    );

    container = prevCreateElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    lifecycle?.cleanup();
    lifecycle = null;
    registerDeferredImageResolver(null);
    container.remove();
    for (const s of addedScripts) {
      s.remove();
    }
    addedScripts = [];
    document.createElement = prevCreateElement;
    globalThis.Image = prevImage;
    globalThis.createImageBitmap = prevCreateBitmap;
    URL.createObjectURL = prevCreateObjectUrl;
    URL.revokeObjectURL = prevRevokeObjectUrl;
  });

  it('recreates the delta store on pageshow after pagehide and re-decodes active & switched screenshots', async () => {
    lifecycle = createDeltaImageStoreLifecycle(window, document, (store) => {
      registerDeferredImageResolver(store);
    });
    lifecycle.mount();

    // Render initial delta screenshot f1
    await act(async () => {
      root.render(
        <DeferredImage
          src={`${DEFERRED_DELTA_IMAGE_PREFIX}f1`}
          alt="frame"
          keepPreviousOnLoad
        />,
      );
    });
    await flushAsync();

    const img = container.querySelector('img') as HTMLImageElement;
    expect(img).toBeTruthy();
    const initialUrl = img.getAttribute('src');
    expect(initialUrl).toBe('blob:bfcache-1');
    expect(revokedUrls.has(initialUrl!)).toBe(false);

    // Leave report (bfcache pagehide): Blob URLs revoked and resolver cleared
    await act(async () => {
      window.dispatchEvent(new Event('pagehide'));
    });
    expect(revokedUrls.has('blob:bfcache-1')).toBe(true);
    await expect(
      resolveDeferredImageUrl(`${DEFERRED_DELTA_IMAGE_PREFIX}f2`),
    ).rejects.toThrow('Deferred image resolver is not registered');

    // Return via browser Back navigation (bfcache pageshow) without React remounting
    await act(async () => {
      window.dispatchEvent(new Event('pageshow'));
    });
    await flushAsync();

    // Currently mounted DeferredImage automatically re-decodes a live Blob URL
    const restoredUrl = img.getAttribute('src');
    expect(restoredUrl).toBe('blob:bfcache-2');
    expect(revokedUrls.has(restoredUrl!)).toBe(false);

    // Switching to another screenshot (or playback advancing to f2) resolves cleanly
    await act(async () => {
      root.render(
        <DeferredImage
          src={`${DEFERRED_DELTA_IMAGE_PREFIX}f2`}
          alt="frame"
          keepPreviousOnLoad
        />,
      );
    });
    await flushAsync();

    const switchedUrl = img.getAttribute('src');
    expect(switchedUrl).toBe('blob:bfcache-3');
    expect(revokedUrls.has(switchedUrl!)).toBe(false);
  });
});
