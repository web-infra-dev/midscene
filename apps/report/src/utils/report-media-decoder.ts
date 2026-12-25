import { antiEscapeScriptTag } from '@midscene/shared/utils';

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

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(b64.trim());
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/** Decompress a gzip-base64 payload using native DecompressionStream('gzip'). */
export async function decompressGzipBase64(b64: string): Promise<string> {
  if (typeof DecompressionStream !== 'function') {
    throw new Error(
      'DecompressionStream("gzip") is required to decompress Midscene reports.',
    );
  }
  const bytes = base64ToBytes(b64);
  const stream = new Blob([bytes])
    .stream()
    .pipeThrough(new DecompressionStream('gzip'));
  return await new Response(stream).text();
}

/** Decompress any gzip-base64 dump scripts in place before synchronous dump parsing. */
export async function hydrateCompressedDumpScripts(
  doc: Document,
): Promise<void> {
  const compressedScripts = doc.querySelectorAll(
    'script[type="midscene_web_dump"][data-encoding="gzip-base64"], script[type="midscene_test_run_dump"][data-encoding="gzip-base64"]',
  );
  if (compressedScripts.length === 0) return;

  await Promise.all(
    Array.from(compressedScripts).map(async (el) => {
      const raw = el.textContent?.trim();
      if (!raw) return;
      el.textContent = await decompressGzipBase64(raw);
      el.removeAttribute('data-encoding');
    }),
  );
}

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
