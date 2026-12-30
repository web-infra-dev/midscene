/**
 * Pure RGB/tile math for scroll-compensated inter-frame tile-delta compression.
 * Kept free of Node/sharp I/O so encoding, decoding, and tests share one canonical implementation.
 */

export interface DeltaImagePayload {
  /** Base frame image ID */
  b: string;
  /** Frame width in pixels */
  w: number;
  /** Frame height in pixels */
  h: number;
  /** Square tile size in pixels */
  t: number;
  /** Vertical scroll offset of base frame in pixels (optional, 0 when omitted) */
  dy?: number;
  /** Flat changed tile indices (ty * cols + tx) */
  c: number[];
  /** Packed changed tiles strip data URI (AVIF or WebP) */
  p: string;
}

export const STRIP_MAX_COLS = 16;
/** Maximum single-edge dimension supported by the WebP format. */
export const MAX_WEBP_DIMENSION = 16383;

/**
 * Compute tile-strip column count for `changedCount` tiles.
 * Keeps small deltas compact (up to 16 columns) and scales near-square
 * (`ceil(sqrt(n))`) for high-resolution frames so strip height stays well
 * within WebP's 16383px dimension limit.
 */
export function computeStripCols(changedCount: number): number {
  if (changedCount <= 0) return 1;
  return Math.min(
    changedCount,
    Math.max(STRIP_MAX_COLS, Math.ceil(Math.sqrt(changedCount))),
  );
}

/**
 * Estimate dominant vertical scroll offset `dy` (in pixels) between two
 * same-sized RGB frames using row luminance profiles.
 */
export function estimateScrollDy(
  prev: Uint8Array,
  cur: Uint8Array,
  w: number,
  h: number,
): number {
  if (w < 64 || h < 64) return 0;
  const x0 = Math.floor(w * 0.2);
  const x1 = Math.floor(w * 0.8);
  const span = x1 - x0;
  if (span < 16) return 0;

  const rowMean = (buf: Uint8Array): Float32Array => {
    const arr = new Float32Array(h);
    const samples = Math.ceil(span / 4);
    for (let y = 0; y < h; y++) {
      let sum = 0;
      const base = (y * w + x0) * 3;
      for (let x = 0; x < span; x += 4) {
        const i = base + x * 3;
        sum += buf[i] + buf[i + 1] + buf[i + 2];
      }
      arr[y] = sum / samples;
    }
    return arr;
  };

  const rPrev = rowMean(prev);
  const rCur = rowMean(cur);

  const bandTop = Math.floor(h * 0.15);
  const bandBottom = Math.floor(h * 0.85);
  const minOverlap = h * 0.25;

  const scoreDy = (dy: number): number => {
    const yStart = Math.max(bandTop, bandTop - dy);
    const yEnd = Math.min(bandBottom, bandBottom - dy);
    if (yEnd - yStart < minOverlap) return Number.POSITIVE_INFINITY;
    let err = 0;
    let count = 0;
    for (let y = yStart; y < yEnd; y += 2) {
      err += Math.abs(rPrev[y] - rCur[y + dy]);
      count++;
    }
    return count > 0 ? err / count : Number.POSITIVE_INFINITY;
  };

  const score0 = scoreDy(0);
  if (score0 < 6) return 0;

  let bestDy = 0;
  let bestScore = score0;
  const maxDy = Math.floor(h * 0.6);
  for (let dy = -maxDy; dy <= maxDy; dy += 8) {
    if (dy === 0) continue;
    const s = scoreDy(dy);
    if (s < bestScore) {
      bestScore = s;
      bestDy = dy;
    }
  }
  if (bestDy !== 0) {
    const refineStart = Math.max(-maxDy, bestDy - 7);
    const refineEnd = Math.min(maxDy, bestDy + 7);
    for (let dy = refineStart; dy <= refineEnd; dy++) {
      const s = scoreDy(dy);
      if (s < bestScore) {
        bestScore = s;
        bestDy = dy;
      }
    }
  }

  return bestScore < score0 * 0.55 ? bestDy : 0;
}

/**
 * Identify changed square tiles between a shifted reference RGB frame and
 * the current RGB frame. Uses stride-1 pixel inspection so even single-character
 * UI edits or cursor changes are reliably captured.
 */
export function findChangedTiles(
  prev: Uint8Array,
  cur: Uint8Array,
  w: number,
  h: number,
  tileSize: number,
  dy: number,
): { changed: number[]; cols: number; rows: number } {
  const cols = Math.ceil(w / tileSize);
  const rows = Math.ceil(h / tileSize);
  const changed: number[] = [];

  for (let ty = 0; ty < rows; ty++) {
    const y0 = ty * tileSize;
    const y1 = Math.min(h, y0 + tileSize);
    const outOfVerticalBounds = y0 - dy < 0 || y1 - dy > h;

    for (let tx = 0; tx < cols; tx++) {
      if (outOfVerticalBounds) {
        changed.push(ty * cols + tx);
        continue;
      }
      const x0 = tx * tileSize;
      const x1 = Math.min(w, x0 + tileSize);
      const tileWidth = x1 - x0;
      let mildDiffPixels = 0;
      let isChanged = false;

      for (let y = y0; y < y1; y++) {
        const curRow = (y * w + x0) * 3;
        const prevRow = ((y - dy) * w + x0) * 3;
        for (let x = 0; x < tileWidth; x++) {
          const ci = curRow + x * 3;
          const pi = prevRow + x * 3;
          const dr = Math.abs(cur[ci] - prev[pi]);
          const dg = Math.abs(cur[ci + 1] - prev[pi + 1]);
          const db = Math.abs(cur[ci + 2] - prev[pi + 2]);
          const maxDiff = dr > dg ? (dr > db ? dr : db) : dg > db ? dg : db;
          if (maxDiff > 4) {
            isChanged = true;
            break;
          }
          if (maxDiff > 2) {
            mildDiffPixels++;
            if (mildDiffPixels >= 2) {
              isChanged = true;
              break;
            }
          }
        }
        if (isChanged) break;
      }

      if (isChanged) {
        changed.push(ty * cols + tx);
      }
    }
  }

  return { changed, cols, rows };
}

/**
 * Pack changed tiles from `cur` RGB buffer into a compact tile-strip RGB buffer.
 */
export function packChangedTilesStrip(
  cur: Uint8Array,
  w: number,
  h: number,
  tileSize: number,
  cols: number,
  changed: readonly number[],
): { strip: Buffer; stripWidth: number; stripHeight: number } {
  const stripCols = computeStripCols(changed.length);
  const stripRows = Math.ceil(changed.length / stripCols);
  const stripWidth = stripCols * tileSize;
  const stripHeight = stripRows * tileSize;
  const strip = Buffer.alloc(stripWidth * stripHeight * 3);

  for (let k = 0; k < changed.length; k++) {
    const idx = changed[k];
    const tx = idx % cols;
    const ty = Math.floor(idx / cols);
    const dstX = (k % stripCols) * tileSize;
    const dstY = Math.floor(k / stripCols) * tileSize;
    const copyW = Math.min(tileSize, w - tx * tileSize);
    const copyH = Math.min(tileSize, h - ty * tileSize);
    const rowBytes = copyW * 3;

    for (let py = 0; py < copyH; py++) {
      const srcOff = ((ty * tileSize + py) * w + tx * tileSize) * 3;
      const dstOff = ((dstY + py) * stripWidth + dstX) * 3;
      strip.set(cur.subarray(srcOff, srcOff + rowBytes), dstOff);
    }
  }

  return { strip, stripWidth, stripHeight };
}

/**
 * Build the effective reference RGB after applying only the changed tiles
 * from `curRgb` on top of `baseRgb` shifted vertically by `dy`.
 * Untouched tiles keep `baseRgb` pixels so sub-threshold changes accumulate
 * across subsequent frames instead of drifting away silently.
 */
export function buildUpdatedReferenceRgb(
  baseRgb: Uint8Array,
  curRgb: Uint8Array,
  w: number,
  h: number,
  tileSize: number,
  dy: number,
  changed: readonly number[],
): Buffer {
  const out = Buffer.alloc(w * h * 3);
  const rowStride = w * 3;

  for (let y = 0; y < h; y++) {
    const srcY = y - dy;
    if (srcY >= 0 && srcY < h) {
      const srcOff = srcY * rowStride;
      const dstOff = y * rowStride;
      out.set(baseRgb.subarray(srcOff, srcOff + rowStride), dstOff);
    }
  }

  const cols = Math.ceil(w / tileSize);
  for (let k = 0; k < changed.length; k++) {
    const idx = changed[k];
    const tx = idx % cols;
    const ty = Math.floor(idx / cols);
    const x0 = tx * tileSize;
    const y0 = ty * tileSize;
    const copyW = Math.min(tileSize, w - x0);
    const copyH = Math.min(tileSize, h - y0);
    const rowBytes = copyW * 3;

    for (let py = 0; py < copyH; py++) {
      const off = ((y0 + py) * w + x0) * 3;
      out.set(curRgb.subarray(off, off + rowBytes), off);
    }
  }

  return out;
}

/**
 * Reconstruct a full RGB frame by shifting `baseRgb` vertically by `dy`
 * and compositing decoded tile strips from `patchRgb` at `changed` tile positions.
 */
export function applyDeltaToRgb(
  baseRgb: Uint8Array,
  patchRgb: Uint8Array,
  patchWidth: number,
  w: number,
  h: number,
  tileSize: number,
  dy: number,
  changed: readonly number[],
): Buffer {
  const out = Buffer.alloc(w * h * 3);
  const rowStride = w * 3;

  // Copy shifted base frame
  for (let y = 0; y < h; y++) {
    const srcY = y - dy;
    if (srcY >= 0 && srcY < h) {
      const srcOff = srcY * rowStride;
      const dstOff = y * rowStride;
      out.set(baseRgb.subarray(srcOff, srcOff + rowStride), dstOff);
    }
  }

  // Blit changed tiles from patch strip
  const cols = Math.ceil(w / tileSize);
  const stripCols = Math.max(1, Math.floor(patchWidth / tileSize));
  for (let k = 0; k < changed.length; k++) {
    const idx = changed[k];
    const tx = idx % cols;
    const ty = Math.floor(idx / cols);
    const srcTileX = (k % stripCols) * tileSize;
    const srcTileY = Math.floor(k / stripCols) * tileSize;
    const copyW = Math.min(tileSize, w - tx * tileSize);
    const copyH = Math.min(tileSize, h - ty * tileSize);
    const rowBytes = copyW * 3;

    for (let py = 0; py < copyH; py++) {
      const srcOff = ((srcTileY + py) * patchWidth + srcTileX) * 3;
      const dstOff = ((ty * tileSize + py) * w + tx * tileSize) * 3;
      out.set(patchRgb.subarray(srcOff, srcOff + rowBytes), dstOff);
    }
  }

  return out;
}
