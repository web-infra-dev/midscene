import { antiEscapeScriptTag } from '@midscene/shared/utils';
import {
  DEFERRED_DELTA_IMAGE_PREFIX,
  type DeferredImageResolver,
} from '@midscene/visualizer';

interface DeltaImagePayload {
  b: string;
  w: number;
  h: number;
  t: number;
  dy?: number;
  c: number[];
  p: string;
}

const MAX_URL_ENCODE_CONCURRENCY = 8;
const DEFAULT_MAX_CACHED_CANVASES = 24;
const DEFAULT_MAX_CACHED_URLS = 128;
const PREFETCH_CONCURRENCY = 2;

async function decodeDataUriToDrawable(dataUri: string): Promise<{
  source: ImageBitmap | HTMLImageElement;
  width: number;
  height: number;
  cleanup: () => void;
}> {
  if (typeof createImageBitmap === 'function') {
    try {
      const res = await fetch(dataUri);
      const blob = await res.blob();
      const bitmap = await createImageBitmap(blob);
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        cleanup: () => bitmap.close(),
      };
    } catch {
      // Fall back to HTMLImageElement
    }
  }

  return await new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () =>
      resolve({
        source: img,
        width: img.naturalWidth || img.width,
        height: img.naturalHeight || img.height,
        cleanup: () => {},
      });
    img.onerror = () => reject(new Error('Failed to decode report image'));
    img.src = dataUri;
  });
}

async function canvasToImageUrl(canvas: HTMLCanvasElement): Promise<string> {
  if (typeof canvas.toBlob === 'function') {
    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((result) => resolve(result), 'image/jpeg', 0.9);
    });
    if (blob && typeof URL?.createObjectURL === 'function') {
      return URL.createObjectURL(blob);
    }
  }
  return canvas.toDataURL('image/jpeg', 0.9);
}

function revokeObjectUrlSafely(url: string): void {
  if (
    url.startsWith('blob:') &&
    typeof URL !== 'undefined' &&
    typeof URL.revokeObjectURL === 'function'
  ) {
    URL.revokeObjectURL(url);
  }
}

function stripDeferredPrefix(srcOrId: string): string {
  return srcOrId.startsWith(DEFERRED_DELTA_IMAGE_PREFIX)
    ? srcOrId.slice(DEFERRED_DELTA_IMAGE_PREFIX.length)
    : srcOrId;
}

export interface OnDemandDeltaImageStoreOptions {
  maxCachedCanvases?: number;
  maxCachedUrls?: number;
}

/**
 * Lazily reconstructs delta-encoded inline report images on demand with:
 * - O(N) DOM attribute indexing at startup (zero upfront frame decoding)
 * - Dependency-chain in-flight deduplication so shared ancestors decode once
 * - Bounded LRU caches for intermediate canvases and rendered Blob URLs
 * - Safe URL.revokeObjectURL eviction respecting currently pinned elements
 */
export class OnDemandDeltaImageStore implements DeferredImageResolver {
  private readonly doc: Document;
  private readonly byId = new Map<string, { el: Element; isDelta: boolean }>();
  private readonly parsedPayloads = new Map<string, DeltaImagePayload>();
  private readonly canvasCache = new Map<string, HTMLCanvasElement>();
  private readonly urlCache = new Map<string, string>();
  private readonly inflightCanvases = new Map<
    string,
    Promise<HTMLCanvasElement>
  >();
  private readonly inflightUrls = new Map<string, Promise<string>>();
  private readonly pinnedCounts = new Map<string, number>();
  private readonly prefetchQueue: string[] = [];
  private readonly queuedPrefetchIds = new Set<string>();
  private activePrefetchWorkers = 0;
  private activeForegroundDecodes = 0;
  private disposed = false;

  private readonly maxCachedCanvases: number;
  private readonly maxCachedUrls: number;

  constructor(doc: Document, options?: OnDemandDeltaImageStoreOptions) {
    this.doc = doc;
    this.maxCachedCanvases = Math.max(
      1,
      options?.maxCachedCanvases ?? DEFAULT_MAX_CACHED_CANVASES,
    );
    this.maxCachedUrls = Math.max(
      1,
      options?.maxCachedUrls ?? DEFAULT_MAX_CACHED_URLS,
    );
    this.reindex();
  }

  /** Re-scan inline image script tags (fast attribute-only DOM index). */
  reindex(): void {
    this.byId.clear();
    const allElements = this.doc.querySelectorAll(
      'script[type="midscene-image"]',
    );
    for (const el of Array.from(allElements)) {
      const id = el.getAttribute('data-id');
      if (id) {
        this.byId.set(id, {
          el,
          isDelta: el.getAttribute('data-encoding') === 'delta',
        });
      }
    }
  }

  hasDeltaImages(): boolean {
    for (const entry of this.byId.values()) {
      if (entry.isDelta) return true;
    }
    return false;
  }

  isDeltaImage(id: string): boolean {
    return this.byId.get(id)?.isDelta === true;
  }

  getCachedUrl(srcOrId: string): string | undefined {
    const id = stripDeferredPrefix(srcOrId);
    const cached = this.urlCache.get(id);
    if (cached !== undefined) {
      // Refresh LRU position
      this.urlCache.delete(id);
      this.urlCache.set(id, cached);
    }
    return cached;
  }

  pin(srcOrId: string): void {
    const id = stripDeferredPrefix(srcOrId);
    this.pinnedCounts.set(id, (this.pinnedCounts.get(id) ?? 0) + 1);
  }

  unpin(srcOrId: string): void {
    const id = stripDeferredPrefix(srcOrId);
    const next = (this.pinnedCounts.get(id) ?? 0) - 1;
    if (next <= 0) {
      this.pinnedCounts.delete(id);
      this.evictUrlsIfNeeded();
    } else {
      this.pinnedCounts.set(id, next);
    }
  }

  private putCanvas(id: string, canvas: HTMLCanvasElement): void {
    if (this.canvasCache.has(id)) {
      this.canvasCache.delete(id);
    }
    this.canvasCache.set(id, canvas);
    while (this.canvasCache.size > this.maxCachedCanvases) {
      const oldestKey = this.canvasCache.keys().next().value;
      if (oldestKey === undefined) break;
      this.canvasCache.delete(oldestKey);
    }
  }

  private putUrl(id: string, url: string): void {
    const existing = this.urlCache.get(id);
    if (existing && existing !== url) {
      revokeObjectUrlSafely(existing);
    }
    this.urlCache.delete(id);
    this.urlCache.set(id, url);
    this.evictUrlsIfNeeded(id);
  }

  private evictUrlsIfNeeded(protectedId?: string): void {
    if (this.urlCache.size <= this.maxCachedUrls) return;
    for (const [key, url] of this.urlCache) {
      if (this.urlCache.size <= this.maxCachedUrls) break;
      if (key === protectedId || (this.pinnedCounts.get(key) ?? 0) > 0) {
        continue;
      }
      this.urlCache.delete(key);
      revokeObjectUrlSafely(url);
    }
  }

  private getParsedPayload(id: string, el: Element): DeltaImagePayload {
    const cached = this.parsedPayloads.get(id);
    if (cached) return cached;
    const payload = JSON.parse(
      antiEscapeScriptTag(el.textContent || ''),
    ) as DeltaImagePayload;
    this.parsedPayloads.set(id, payload);
    return payload;
  }

  private ensureCanvas(
    id: string,
    visiting: Set<string>,
  ): Promise<HTMLCanvasElement> {
    if (this.disposed) {
      return Promise.reject(new Error('Delta image store has been disposed'));
    }

    const cached = this.canvasCache.get(id);
    if (cached) {
      this.canvasCache.delete(id);
      this.canvasCache.set(id, cached);
      return Promise.resolve(cached);
    }

    if (visiting.has(id)) {
      return Promise.reject(
        new Error(`Circular delta image reference detected at "${id}"`),
      );
    }

    const inflight = this.inflightCanvases.get(id);
    if (inflight) return inflight;

    const entry = this.byId.get(id);
    if (!entry) {
      return Promise.reject(
        new Error(`Missing base image "${id}" in report HTML`),
      );
    }

    const nextVisiting = new Set(visiting);
    nextVisiting.add(id);

    const promise = (async (): Promise<HTMLCanvasElement> => {
      if (!entry.isDelta) {
        const dataUri = antiEscapeScriptTag(entry.el.textContent || '');
        const {
          source,
          width: w,
          height: h,
          cleanup,
        } = await decodeDataUriToDrawable(dataUri);
        try {
          const canvas = this.doc.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          if (!ctx) throw new Error('Canvas 2D context is unavailable');
          ctx.drawImage(source, 0, 0);
          if (!this.disposed) {
            this.putCanvas(id, canvas);
          }
          return canvas;
        } finally {
          cleanup();
        }
      }

      const payload = this.getParsedPayload(id, entry.el);
      const [baseResult, patchResult] = await Promise.allSettled([
        this.ensureCanvas(payload.b, nextVisiting),
        decodeDataUriToDrawable(payload.p),
      ]);
      if (baseResult.status === 'rejected') {
        if (patchResult.status === 'fulfilled') {
          patchResult.value.cleanup();
        }
        throw baseResult.reason;
      }
      if (patchResult.status === 'rejected') {
        throw patchResult.reason;
      }
      const baseCanvas = baseResult.value;
      const {
        source: patchSource,
        width: patchWidth,
        cleanup,
      } = patchResult.value;

      const canvas = this.doc.createElement('canvas');
      canvas.width = payload.w;
      canvas.height = payload.h;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        cleanup();
        throw new Error('Canvas 2D context is unavailable');
      }

      try {
        const dy = payload.dy ?? 0;
        ctx.drawImage(baseCanvas, 0, dy);

        const tileSize = payload.t;
        const cols = Math.ceil(payload.w / tileSize);
        const stripCols = Math.max(1, Math.floor(patchWidth / tileSize));

        for (let k = 0; k < payload.c.length; k++) {
          const idx = payload.c[k];
          const tx = idx % cols;
          const ty = Math.floor(idx / cols);
          const sx = (k % stripCols) * tileSize;
          const sy = Math.floor(k / stripCols) * tileSize;
          const copyW = Math.min(tileSize, payload.w - tx * tileSize);
          const copyH = Math.min(tileSize, payload.h - ty * tileSize);
          ctx.drawImage(
            patchSource,
            sx,
            sy,
            copyW,
            copyH,
            tx * tileSize,
            ty * tileSize,
            copyW,
            copyH,
          );
        }
      } finally {
        cleanup();
      }

      if (!this.disposed) {
        this.putCanvas(id, canvas);
      }
      return canvas;
    })();

    this.inflightCanvases.set(id, promise);
    const clearInflightCanvas = () => {
      if (this.inflightCanvases.get(id) === promise) {
        this.inflightCanvases.delete(id);
      }
    };
    promise.then(clearInflightCanvas, clearInflightCanvas);
    return promise;
  }

  private resolveIdInternal(id: string, isPrefetch: boolean): Promise<string> {
    if (this.disposed) {
      return Promise.reject(new Error('Delta image store has been disposed'));
    }

    const cached = this.getCachedUrl(id);
    if (cached) return Promise.resolve(cached);

    const entry = this.byId.get(id);
    if (!entry) {
      return Promise.reject(new Error(`Missing inline report image "${id}"`));
    }

    if (!entry.isDelta) {
      const dataUri = antiEscapeScriptTag(entry.el.textContent || '');
      return Promise.resolve(dataUri);
    }

    const inflight = this.inflightUrls.get(id);
    if (inflight) return inflight;

    if (!isPrefetch) {
      this.activeForegroundDecodes++;
    }

    const promise = (async () => {
      try {
        const canvas = await this.ensureCanvas(id, new Set());
        if (this.disposed) {
          throw new Error('Delta image store has been disposed');
        }
        const url = await canvasToImageUrl(canvas);
        if (this.disposed) {
          revokeObjectUrlSafely(url);
          throw new Error('Delta image store has been disposed');
        }
        this.putUrl(id, url);
        return url;
      } finally {
        if (!isPrefetch) {
          this.activeForegroundDecodes = Math.max(
            0,
            this.activeForegroundDecodes - 1,
          );
        }
      }
    })();

    this.inflightUrls.set(id, promise);
    const clearInflightUrl = () => {
      if (this.inflightUrls.get(id) === promise) {
        this.inflightUrls.delete(id);
      }
    };
    promise.then(clearInflightUrl, clearInflightUrl);
    return promise;
  }

  async resolveUrl(
    srcOrId: string,
    options?: { signal?: AbortSignal },
  ): Promise<string> {
    const signal = options?.signal;
    if (signal?.aborted) {
      throw signal.reason ?? new DOMException('Aborted', 'AbortError');
    }

    const id = stripDeferredPrefix(srcOrId);
    const promise = this.resolveIdInternal(id, false);
    if (!signal) return await promise;

    return await new Promise<string>((resolve, reject) => {
      const onAbort = () => {
        reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
      };
      signal.addEventListener('abort', onAbort, { once: true });
      promise.then(
        (url) => {
          signal.removeEventListener('abort', onAbort);
          resolve(url);
        },
        (error) => {
          signal.removeEventListener('abort', onAbort);
          reject(error);
        },
      );
    });
  }

  prefetchUrls(srcs: readonly string[]): void {
    if (this.disposed) return;
    for (const src of srcs) {
      const id = stripDeferredPrefix(src);
      if (
        !this.isDeltaImage(id) ||
        this.urlCache.has(id) ||
        this.inflightUrls.has(id) ||
        this.queuedPrefetchIds.has(id)
      ) {
        continue;
      }
      this.queuedPrefetchIds.add(id);
      this.prefetchQueue.push(id);
    }
    this.pumpPrefetchQueue();
  }

  private pumpPrefetchQueue(): void {
    while (
      !this.disposed &&
      this.activePrefetchWorkers < PREFETCH_CONCURRENCY &&
      this.prefetchQueue.length > 0
    ) {
      const id = this.prefetchQueue.shift()!;
      this.queuedPrefetchIds.delete(id);
      if (this.urlCache.has(id) || this.inflightUrls.has(id)) continue;

      this.activePrefetchWorkers++;
      const run = async () => {
        // Yield briefly if foreground visible images are currently decoding
        if (this.activeForegroundDecodes > 0) {
          await new Promise((resolve) => setTimeout(resolve, 16));
        }
        if (this.disposed || this.urlCache.has(id)) return;
        try {
          await this.resolveIdInternal(id, true);
        } catch {
          // Prefetch failures are non-fatal
        }
      };
      const onPrefetchDone = () => {
        this.activePrefetchWorkers--;
        if (!this.disposed && this.prefetchQueue.length > 0) {
          this.pumpPrefetchQueue();
        }
      };
      run().then(onPrefetchDone, onPrefetchDone);
    }
  }

  /** Test/diagnostic stats for memory & cache verification. */
  getStats(): {
    indexedCount: number;
    cachedCanvasCount: number;
    cachedUrlCount: number;
    pinnedCount: number;
  } {
    return {
      indexedCount: this.byId.size,
      cachedCanvasCount: this.canvasCache.size,
      cachedUrlCount: this.urlCache.size,
      pinnedCount: this.pinnedCounts.size,
    };
  }

  dispose(): void {
    this.disposed = true;
    for (const url of this.urlCache.values()) {
      revokeObjectUrlSafely(url);
    }
    this.urlCache.clear();
    this.canvasCache.clear();
    this.parsedPayloads.clear();
    this.inflightCanvases.clear();
    this.inflightUrls.clear();
    this.pinnedCounts.clear();
    this.prefetchQueue.length = 0;
    this.queuedPrefetchIds.clear();
  }
}

export interface DeltaImageStoreLifecycleHandle {
  mount(): OnDemandDeltaImageStore;
  dispose(): void;
  cleanup(): void;
}

/**
 * Manages the pagehide/pageshow lifecycle for `OnDemandDeltaImageStore` so Blob
 * URLs are released when leaving the page and transparently recreated when
 * returning via browser bfcache (`pageshow`).
 */
export function createDeltaImageStoreLifecycle(
  win: Pick<Window, 'addEventListener' | 'removeEventListener'>,
  doc: Document,
  onStoreChange: (store: OnDemandDeltaImageStore | null) => void,
): DeltaImageStoreLifecycleHandle {
  let currentStore: OnDemandDeltaImageStore | null = null;
  let disposedByPageHide = false;
  let cleanedUp = false;

  const mount = () => {
    currentStore?.dispose();
    const nextStore = new OnDemandDeltaImageStore(doc);
    currentStore = nextStore;
    disposedByPageHide = false;
    onStoreChange(nextStore);
    return nextStore;
  };

  const dispose = () => {
    currentStore?.dispose();
    currentStore = null;
    onStoreChange(null);
  };

  const handlePageHide = () => {
    disposedByPageHide = true;
    dispose();
  };

  const handlePageShow = (event: Event) => {
    if (cleanedUp || currentStore) return;
    const persisted =
      'persisted' in event && Boolean((event as PageTransitionEvent).persisted);
    if (disposedByPageHide || persisted) {
      mount();
    }
  };

  win.addEventListener('pagehide', handlePageHide);
  win.addEventListener('pageshow', handlePageShow);

  return {
    mount,
    dispose,
    cleanup() {
      cleanedUp = true;
      win.removeEventListener('pagehide', handlePageHide);
      win.removeEventListener('pageshow', handlePageShow);
      dispose();
    },
  };
}

/**
 * Reconstruct all delta-encoded inline images (`script[type="midscene-image"][data-encoding="delta"]`)
 * into ready-to-render URLs cached in `imageCache`.
 * Failures on individual corrupted frames are isolated so the rest of the report still loads.
 */
export async function hydrateDeltaImages(
  doc: Document,
  imageCache: Map<string, string>,
): Promise<void> {
  const deltaElements = doc.querySelectorAll(
    'script[type="midscene-image"][data-encoding="delta"]',
  );
  if (deltaElements.length === 0) return;

  const allElements = doc.querySelectorAll('script[type="midscene-image"]');
  const byId = new Map<string, { el: Element; isDelta: boolean }>();
  for (const el of Array.from(allElements)) {
    const id = el.getAttribute('data-id');
    if (id) {
      byId.set(id, {
        el,
        isDelta: el.getAttribute('data-encoding') === 'delta',
      });
    }
  }

  // Count downstream references so intermediate canvases can be released once no longer needed
  const remainingChildren = new Map<string, number>();
  const parsedPayloads = new Map<string, DeltaImagePayload>();
  for (const el of Array.from(deltaElements)) {
    const id = el.getAttribute('data-id');
    if (!id || imageCache.has(id)) continue;
    try {
      const raw = antiEscapeScriptTag(el.textContent || '');
      const payload = JSON.parse(raw) as DeltaImagePayload;
      parsedPayloads.set(id, payload);
      remainingChildren.set(
        payload.b,
        (remainingChildren.get(payload.b) ?? 0) + 1,
      );
    } catch (error) {
      console.error(
        `Failed to parse delta image payload for "${id}"; skipping frame:`,
        error,
      );
    }
  }

  const canvasCache = new Map<string, HTMLCanvasElement>();
  const activeUrlJobs = new Set<Promise<void>>();

  const enqueueUrlJob = async (id: string, canvas: HTMLCanvasElement) => {
    while (activeUrlJobs.size >= MAX_URL_ENCODE_CONCURRENCY) {
      await Promise.race(activeUrlJobs);
    }
    const job = canvasToImageUrl(canvas)
      .then((url) => {
        imageCache.set(id, url);
      })
      .catch((error) => {
        console.error(`Failed to encode canvas URL for image "${id}":`, error);
      })
      .finally(() => {
        activeUrlJobs.delete(job);
      });
    activeUrlJobs.add(job);
  };

  const ensureCanvas = async (
    id: string,
    visiting = new Set<string>(),
  ): Promise<HTMLCanvasElement> => {
    const existing = canvasCache.get(id);
    if (existing) return existing;

    if (visiting.has(id)) {
      throw new Error(`Circular delta image reference detected at "${id}"`);
    }
    visiting.add(id);

    try {
      const entry = byId.get(id);
      if (!entry) {
        throw new Error(`Missing base image "${id}" in report HTML`);
      }

      if (!entry.isDelta) {
        const dataUri = antiEscapeScriptTag(entry.el.textContent || '');
        const {
          source,
          width: w,
          height: h,
          cleanup,
        } = await decodeDataUriToDrawable(dataUri);
        try {
          const canvas = doc.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          if (!ctx) throw new Error('Canvas 2D context is unavailable');
          ctx.drawImage(source, 0, 0);
          canvasCache.set(id, canvas);
          return canvas;
        } finally {
          cleanup();
        }
      }

      const payload =
        parsedPayloads.get(id) ??
        (JSON.parse(
          antiEscapeScriptTag(entry.el.textContent || ''),
        ) as DeltaImagePayload);
      const baseCanvas = await ensureCanvas(payload.b, visiting);
      const {
        source: patchSource,
        width: patchWidth,
        cleanup,
      } = await decodeDataUriToDrawable(payload.p);

      const canvas = doc.createElement('canvas');
      canvas.width = payload.w;
      canvas.height = payload.h;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        cleanup();
        throw new Error('Canvas 2D context is unavailable');
      }

      try {
        const dy = payload.dy ?? 0;
        ctx.drawImage(baseCanvas, 0, dy);

        const tileSize = payload.t;
        const cols = Math.ceil(payload.w / tileSize);
        const stripCols = Math.max(1, Math.floor(patchWidth / tileSize));

        for (let k = 0; k < payload.c.length; k++) {
          const idx = payload.c[k];
          const tx = idx % cols;
          const ty = Math.floor(idx / cols);
          const sx = (k % stripCols) * tileSize;
          const sy = Math.floor(k / stripCols) * tileSize;
          const copyW = Math.min(tileSize, payload.w - tx * tileSize);
          const copyH = Math.min(tileSize, payload.h - ty * tileSize);
          ctx.drawImage(
            patchSource,
            sx,
            sy,
            copyW,
            copyH,
            tx * tileSize,
            ty * tileSize,
            copyW,
            copyH,
          );
        }
      } finally {
        cleanup();
      }

      // Release base canvas if all its delta children have been reconstructed
      const left = (remainingChildren.get(payload.b) ?? 1) - 1;
      remainingChildren.set(payload.b, left);
      if (left <= 0) {
        canvasCache.delete(payload.b);
      }

      if ((remainingChildren.get(id) ?? 0) > 0) {
        canvasCache.set(id, canvas);
      }

      if (!imageCache.has(id)) {
        await enqueueUrlJob(id, canvas);
      }

      return canvas;
    } finally {
      visiting.delete(id);
    }
  };

  for (const id of parsedPayloads.keys()) {
    if (imageCache.has(id)) continue;
    try {
      await ensureCanvas(id);
    } catch (error) {
      console.error(`Failed to hydrate delta image "${id}":`, error);
    }
  }

  await Promise.all(Array.from(activeUrlJobs));
  canvasCache.clear();
}
