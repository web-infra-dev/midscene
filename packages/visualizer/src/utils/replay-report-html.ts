import type { IReportActionDump } from '@midscene/core';
import {
  createInlineImageResolver,
  restoreImageReferences,
  unescapeContent,
} from '@midscene/core/dump';

interface DeltaImagePayload {
  b: string;
  w: number;
  h: number;
  t: number;
  dy?: number;
  c: number[];
  p: string;
}

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(b64.trim());
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function decompressGzipBase64Browser(b64: string): Promise<string> {
  if (typeof DecompressionStream !== 'function') {
    throw new Error(
      'DecompressionStream("gzip") is required to replay compressed Midscene report HTML.',
    );
  }
  const bytes = base64ToBytes(b64);
  const stream = new Blob([bytes])
    .stream()
    .pipeThrough(new DecompressionStream('gzip'));
  return await new Response(stream).text();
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

function extractLastDumpScriptParts(html: string): {
  openTag: string;
  content: string;
} {
  const scriptOpenTag = '<script type="midscene_web_dump"';
  const closeTag = '</script>';
  const lastOpenIndex = html.lastIndexOf(scriptOpenTag);
  if (lastOpenIndex === -1) {
    throw new Error('No dump script found in HTML');
  }
  const tagEndIndex = html.indexOf('>', lastOpenIndex);
  if (tagEndIndex === -1) {
    throw new Error('No dump script found in HTML');
  }
  const closeIndex = html.indexOf(closeTag, tagEndIndex);
  if (closeIndex === -1) {
    throw new Error('No dump script found in HTML');
  }
  return {
    openTag: html.substring(lastOpenIndex, tagEndIndex + 1),
    content: html.substring(tagEndIndex + 1, closeIndex),
  };
}

/**
 * Parse a Playground report HTML string in the browser into a restored
 * `IReportActionDump`, transparently decoding gzip-base64 dumps, delta-encoded
 * inline images, and deduplicated `assetId` references.
 */
export async function parseReportHtmlForReplayAsync(
  reportHTML: string,
): Promise<IReportActionDump> {
  const { openTag, content } = extractLastDumpScriptParts(reportHTML);
  const isGzip = /(?:^|\s)data-encoding\s*=\s*["']gzip-base64["']/i.test(
    openTag,
  );
  const dumpJson = isGzip
    ? await decompressGzipBase64Browser(content)
    : unescapeContent(content);

  const rawImages = new Map<string, { content: string; isDelta: boolean }>();
  const imageRegex =
    /<script type="midscene-image" data-id="([^"]+)"(?:\s+data-encoding="([^"]+)")?>([\s\S]*?)<\/script>/g;
  for (const match of reportHTML.matchAll(imageRegex)) {
    const [, id, encoding, body] = match;
    rawImages.set(id, {
      content: unescapeContent(body),
      isDelta: encoding === 'delta',
    });
  }

  const imageMap: Record<string, string> = {};
  const deltaPayloads = new Map<string, DeltaImagePayload>();
  const remainingChildren = new Map<string, number>();

  for (const [id, entry] of rawImages) {
    if (!entry.isDelta) {
      imageMap[id] = entry.content;
      continue;
    }
    try {
      const payload = JSON.parse(entry.content) as DeltaImagePayload;
      deltaPayloads.set(id, payload);
      remainingChildren.set(
        payload.b,
        (remainingChildren.get(payload.b) ?? 0) + 1,
      );
    } catch (error) {
      console.error(`Failed to parse delta image "${id}":`, error);
    }
  }

  if (deltaPayloads.size > 0 && typeof document !== 'undefined') {
    const canvasCache = new Map<string, HTMLCanvasElement>();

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
        const entry = rawImages.get(id);
        if (!entry) {
          throw new Error(`Missing base image "${id}" in report HTML`);
        }
        if (!entry.isDelta) {
          const { source, width, height, cleanup } =
            await decodeDataUriToDrawable(entry.content);
          try {
            const canvas = document.createElement('canvas');
            canvas.width = width;
            canvas.height = height;
            const ctx = canvas.getContext('2d');
            if (!ctx) throw new Error('Canvas 2D context is unavailable');
            ctx.drawImage(source, 0, 0);
            canvasCache.set(id, canvas);
            return canvas;
          } finally {
            cleanup();
          }
        }

        const payload = deltaPayloads.get(id)!;
        const baseCanvas = await ensureCanvas(payload.b, visiting);
        const {
          source: patchSource,
          width: patchWidth,
          cleanup,
        } = await decodeDataUriToDrawable(payload.p);
        const canvas = document.createElement('canvas');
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

        const left = (remainingChildren.get(payload.b) ?? 1) - 1;
        remainingChildren.set(payload.b, left);
        if (left <= 0) canvasCache.delete(payload.b);
        if ((remainingChildren.get(id) ?? 0) > 0) canvasCache.set(id, canvas);
        imageMap[id] = await canvasToImageUrl(canvas);
        return canvas;
      } finally {
        visiting.delete(id);
      }
    };

    for (const id of deltaPayloads.keys()) {
      if (imageMap[id]) continue;
      try {
        await ensureCanvas(id);
      } catch (error) {
        console.error(`Failed to hydrate delta image "${id}":`, error);
      }
    }
    canvasCache.clear();
  }

  const resolveInlineImage = createInlineImageResolver(imageMap);
  return restoreImageReferences(
    JSON.parse(dumpJson) as IReportActionDump,
    resolveInlineImage,
  ) as IReportActionDump;
}
