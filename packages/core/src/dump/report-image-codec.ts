import { createHash } from 'node:crypto';
import {
  MIDSCENE_REPORT_IMAGE_FORMAT,
  MIDSCENE_REPORT_IMAGE_QUALITY,
  globalConfigManager,
} from '@midscene/shared/env';
import getSharp from '@midscene/shared/img/get-sharp';
import { getDebug } from '@midscene/shared/logger';
import { ifInNode } from '@midscene/shared/utils';
import {
  type DeltaImagePayload,
  MAX_WEBP_DIMENSION,
  applyDeltaToRgb,
  buildUpdatedReferenceRgb,
  estimateScrollDy,
  findChangedTiles,
  packChangedTilesStrip,
} from './tile-delta-math';

export {
  type DeltaImagePayload,
  applyDeltaToRgb,
  buildUpdatedReferenceRgb,
  estimateScrollDy,
  findChangedTiles,
  packChangedTilesStrip,
} from './tile-delta-math';

const warnCodec = getDebug('report-image-codec', { console: true });

export type ReportImageCompressionMode = 'delta' | 'single' | 'off';
export type ReportImageCodecFormat = 'avif' | 'webp';

export interface ReportImageCompressionConfig {
  mode: ReportImageCompressionMode;
  format: ReportImageCodecFormat;
  quality: number;
  tileSize: number;
  maxRefFrames: number;
  maxRefBytes: number;
  maxChainDepth: number;
}

export interface EncodedInlineImage {
  /** Canonical image ID referenced in ScreenshotRef (may point to an earlier frame if reused) */
  id: string;
  /** True when the canonical ID was already emitted by this encoder */
  reused: boolean;
  /** Set to 'delta' when content is a serialized DeltaImagePayload */
  encoding?: 'delta';
  /** Raw keyframe data URI or serialized DeltaImagePayload JSON */
  content: string;
  /** Decoded/storage MIME type (keyframes keep image/webp or image/avif; deltas reconstruct to image/jpeg) */
  mimeType: 'image/avif' | 'image/webp' | 'image/jpeg' | 'image/png';
  /** Base frame ID when encoding === 'delta' */
  baseId?: string;
  width?: number;
  height?: number;
}

export interface RawInlineImageEntry {
  content: string;
  encoding?: string;
}

export interface DecodeInlineImageOptions {
  /**
   * `'original'` (default) returns keyframes verbatim (WebP/AVIF/JPEG/PNG) and deltas as JPEG Q90.
   * `'jpeg'` additionally transcodes WebP/AVIF keyframes to JPEG Q90.
   */
  outputFormat?: 'original' | 'jpeg';
}

const DEFAULT_TILE_SIZE = 32;
const DEFAULT_MAX_REF_FRAMES = 6;
const DEFAULT_MAX_REF_BYTES = 96 * 1024 * 1024;
const DEFAULT_MAX_CHAIN_DEPTH = 16;
const DEFAULT_AVIF_QUALITY = 40;
const DEFAULT_WEBP_QUALITY = 75;
const REPORT_JPEG_QUALITY = 90;
const MIN_COMPRESS_DIM = 32;

const DATA_URI_PATTERN =
  /^data:(image\/[a-z0-9.+-]+)(?:;[^,]*)?;base64,([a-z0-9+/=\s]+)$/i;

let avifSupportPromise: Promise<boolean> | undefined;

async function supportsAvifEncoding(): Promise<boolean> {
  if (!ifInNode) return false;
  if (!avifSupportPromise) {
    avifSupportPromise = (async () => {
      try {
        const sharp = await getSharp();
        const tiny = Buffer.alloc(2 * 2 * 3, 128);
        const out = await sharp(tiny, {
          raw: { width: 2, height: 2, channels: 3 },
        })
          .avif({ quality: 40, effort: 0 })
          .toBuffer();
        return out.length > 0;
      } catch (error) {
        warnCodec(
          `AVIF encoding is unavailable in sharp; falling back to WebP: ${String(error)}`,
        );
        return false;
      }
    })();
  }
  return avifSupportPromise;
}

/** Read report image compression settings from environment variables. */
export function resolveReportImageCompressionConfig(
  overrides?: Partial<ReportImageCompressionConfig>,
): ReportImageCompressionConfig {
  const mode: ReportImageCompressionMode = overrides?.mode ?? 'delta';

  const rawFormat = (
    overrides?.format ??
    globalConfigManager.getEnvConfigValue(MIDSCENE_REPORT_IMAGE_FORMAT) ??
    'webp'
  )
    .toString()
    .trim()
    .toLowerCase();
  const format: ReportImageCodecFormat = rawFormat === 'avif' ? 'avif' : 'webp';

  const envQuality = globalConfigManager.getEnvConfigValueAsNumber(
    MIDSCENE_REPORT_IMAGE_QUALITY,
  );
  const defaultQuality =
    format === 'avif' ? DEFAULT_AVIF_QUALITY : DEFAULT_WEBP_QUALITY;
  const rawQuality = overrides?.quality ?? envQuality ?? defaultQuality;
  const quality = Math.min(
    100,
    Math.max(
      1,
      Number.isFinite(rawQuality) ? Math.round(rawQuality) : defaultQuality,
    ),
  );

  return {
    mode,
    format,
    quality,
    tileSize: overrides?.tileSize ?? DEFAULT_TILE_SIZE,
    maxRefFrames: overrides?.maxRefFrames ?? DEFAULT_MAX_REF_FRAMES,
    maxRefBytes: overrides?.maxRefBytes ?? DEFAULT_MAX_REF_BYTES,
    maxChainDepth: overrides?.maxChainDepth ?? DEFAULT_MAX_CHAIN_DEPTH,
  };
}

function parseRasterDataUri(dataUri: string): {
  mimeType: string;
  bytes: Buffer;
} | null {
  const match = dataUri.match(DATA_URI_PATTERN);
  if (!match) return null;
  const mimeType = match[1].toLowerCase();
  if (mimeType === 'image/svg+xml' || mimeType === 'image/gif') return null;
  const rawBase64 = match[2].replace(/\s/g, '');
  if (!rawBase64) return null;
  return {
    mimeType,
    bytes: Buffer.from(rawBase64, 'base64'),
  };
}

interface RefFrameEntry {
  id: string;
  /** Pre-compression source RGB used for noise-free change detection against incoming frames. */
  sourceRgb: Buffer;
  w: number;
  h: number;
  chainDepth: number;
  mimeType: 'image/avif' | 'image/webp' | 'image/jpeg';
}

interface HashCacheEntry {
  id: string;
  mimeType: 'image/avif' | 'image/webp' | 'image/jpeg' | 'image/png';
  width?: number;
  height?: number;
}

/**
 * Memory-bounded streaming encoder that compresses sequential report screenshots
 * via content-hash deduplication + scroll-compensated 32x32 tile-delta WebP/AVIF.
 */
export class TileDeltaImageEncoder {
  private readonly config: ReportImageCompressionConfig;
  private readonly hashCache = new Map<string, HashCacheEntry>();
  private readonly refFrames: RefFrameEntry[] = [];
  private refBytes = 0;
  private resolvedFormatPromise?: Promise<ReportImageCodecFormat>;

  constructor(overrides?: Partial<ReportImageCompressionConfig>) {
    this.config = resolveReportImageCompressionConfig(overrides);
  }

  get mode(): ReportImageCompressionMode {
    return this.config.mode;
  }

  private async resolveFormat(): Promise<ReportImageCodecFormat> {
    if (!this.resolvedFormatPromise) {
      this.resolvedFormatPromise = (async () => {
        if (this.config.format === 'webp') return 'webp';
        return (await supportsAvifEncoding()) ? 'avif' : 'webp';
      })();
    }
    return this.resolvedFormatPromise;
  }

  private async encodeRgbBuffer(
    rgb: Buffer,
    width: number,
    height: number,
    format: ReportImageCodecFormat,
  ): Promise<{ buffer: Buffer; mimeType: 'image/avif' | 'image/webp' }> {
    const sharp = await getSharp();
    const pipeline = sharp(rgb, {
      raw: { width, height, channels: 3 },
    });
    if (format === 'avif') {
      const buffer = await pipeline
        .avif({ quality: this.config.quality, effort: 1 })
        .toBuffer();
      return { buffer, mimeType: 'image/avif' };
    }
    const buffer = await pipeline
      .webp({ quality: this.config.quality, effort: 2 })
      .toBuffer();
    return { buffer, mimeType: 'image/webp' };
  }

  private pushRefFrame(entry: RefFrameEntry): void {
    this.refFrames.push(entry);
    this.refBytes += entry.sourceRgb.byteLength;
    while (
      this.refFrames.length > this.config.maxRefFrames ||
      (this.refFrames.length > 1 && this.refBytes > this.config.maxRefBytes)
    ) {
      const evicted = this.refFrames.shift();
      if (evicted) {
        this.refBytes -= evicted.sourceRgb.byteLength;
      }
    }
  }

  private async decodeRawInput(
    bytes: Buffer,
  ): Promise<{ curRgb: Buffer; width: number; height: number }> {
    const sharp = await getSharp();
    const pipeline = sharp(bytes);
    const decoded = await pipeline
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    return {
      curRgb: decoded.data,
      width: decoded.info.width,
      height: decoded.info.height,
    };
  }

  /** Encode a prepared screenshot exclusively for inline report storage. */
  async encodeDataUri(
    requestedId: string,
    dataUri: string,
    options?: {
      isRefAvailable?: (id: string) => boolean;
    },
  ): Promise<EncodedInlineImage> {
    const isRefAvailable = options?.isRefAvailable;
    const parsed = parseRasterDataUri(dataUri);

    const inputHash = createHash('sha256')
      .update(parsed ? parsed.bytes : dataUri)
      .digest('hex');

    const cached = this.hashCache.get(inputHash);
    if (cached && (!isRefAvailable || isRefAvailable(cached.id))) {
      return {
        id: cached.id,
        reused: true,
        content: '',
        mimeType: cached.mimeType,
        width: cached.width,
        height: cached.height,
      };
    }

    const fallbackMime: 'image/jpeg' | 'image/png' =
      parsed?.mimeType === 'image/jpeg' || parsed?.mimeType === 'image/jpg'
        ? 'image/jpeg'
        : 'image/png';

    if (this.config.mode === 'off' || !ifInNode || !parsed) {
      this.hashCache.set(inputHash, {
        id: requestedId,
        mimeType: fallbackMime,
      });
      return {
        id: requestedId,
        reused: false,
        content: dataUri,
        mimeType: fallbackMime,
      };
    }

    let curRgb: Buffer;
    let width: number;
    let height: number;
    try {
      ({ curRgb, width, height } = await this.decodeRawInput(parsed.bytes));
      if (width < MIN_COMPRESS_DIM || height < MIN_COMPRESS_DIM) {
        this.hashCache.set(inputHash, {
          id: requestedId,
          mimeType: fallbackMime,
          width,
          height,
        });
        return {
          id: requestedId,
          reused: false,
          content: dataUri,
          mimeType: fallbackMime,
          width,
          height,
        };
      }
    } catch {
      // Unparseable/synthetic mock base64 (common in unit tests) — store verbatim
      this.hashCache.set(inputHash, {
        id: requestedId,
        mimeType: fallbackMime,
      });
      return {
        id: requestedId,
        reused: false,
        content: dataUri,
        mimeType: fallbackMime,
      };
    }

    const format = await this.resolveFormat();
    const tileSize = this.config.tileSize;

    // Attempt inter-frame tile-delta match in delta mode
    if (this.config.mode === 'delta' && this.refFrames.length > 0) {
      let bestMatch: {
        ref: RefFrameEntry;
        dy: number;
        changed: number[];
        cols: number;
      } | null = null;

      for (let i = this.refFrames.length - 1; i >= 0; i--) {
        const ref = this.refFrames[i];
        if (ref.w !== width || ref.h !== height) continue;
        if (ref.chainDepth >= this.config.maxChainDepth) continue;
        if (isRefAvailable && !isRefAvailable(ref.id)) continue;
        const dy =
          i === this.refFrames.length - 1
            ? estimateScrollDy(ref.sourceRgb, curRgb, width, height)
            : 0;
        const diff = findChangedTiles(
          ref.sourceRgb,
          curRgb,
          width,
          height,
          tileSize,
          dy,
        );
        if (!bestMatch || diff.changed.length < bestMatch.changed.length) {
          bestMatch = { ref, dy, changed: diff.changed, cols: diff.cols };
          if (diff.changed.length === 0) break;
        }
      }

      if (bestMatch) {
        const totalTiles =
          Math.ceil(width / tileSize) * Math.ceil(height / tileSize);

        // Identical frame after decoding — reuse reference frame with zero bytes
        if (bestMatch.changed.length === 0) {
          this.hashCache.set(inputHash, {
            id: bestMatch.ref.id,
            mimeType: bestMatch.ref.mimeType,
            width,
            height,
          });
          return {
            id: bestMatch.ref.id,
            reused: true,
            content: '',
            mimeType: bestMatch.ref.mimeType,
            width,
            height,
          };
        }

        // Emit tile-delta when changed tiles are <= 65% of frame and strip fits codec limits
        if (bestMatch.changed.length <= totalTiles * 0.65) {
          const { strip, stripWidth, stripHeight } = packChangedTilesStrip(
            curRgb,
            width,
            height,
            tileSize,
            bestMatch.cols,
            bestMatch.changed,
          );
          if (
            stripWidth <= MAX_WEBP_DIMENSION &&
            stripHeight <= MAX_WEBP_DIMENSION
          ) {
            try {
              const encodedPatch = await this.encodeRgbBuffer(
                strip,
                stripWidth,
                stripHeight,
                format,
              );
              const patchDataUri = `data:${encodedPatch.mimeType};base64,${encodedPatch.buffer.toString('base64')}`;
              const payload: DeltaImagePayload = {
                b: bestMatch.ref.id,
                w: width,
                h: height,
                t: tileSize,
                ...(bestMatch.dy !== 0 ? { dy: bestMatch.dy } : {}),
                c: bestMatch.changed,
                p: patchDataUri,
              };
              const serializedDelta = JSON.stringify(payload);

              // Delta frames reconstruct to image/jpeg in both Node and browser decoders.
              const deltaMimeType = 'image/jpeg' as const;
              const effectiveSourceRgb = buildUpdatedReferenceRgb(
                bestMatch.ref.sourceRgb,
                curRgb,
                width,
                height,
                tileSize,
                bestMatch.dy,
                bestMatch.changed,
              );
              this.pushRefFrame({
                id: requestedId,
                sourceRgb: effectiveSourceRgb,
                w: width,
                h: height,
                chainDepth: bestMatch.ref.chainDepth + 1,
                mimeType: deltaMimeType,
              });
              this.hashCache.set(inputHash, {
                id: requestedId,
                mimeType: deltaMimeType,
                width,
                height,
              });

              return {
                id: requestedId,
                reused: false,
                encoding: 'delta',
                content: serializedDelta,
                mimeType: deltaMimeType,
                baseId: bestMatch.ref.id,
                width,
                height,
              };
            } catch (error) {
              warnCodec(
                `Tile-delta strip encoding failed (${stripWidth}x${stripHeight}); falling back to keyframe: ${String(error)}`,
              );
            }
          }
        }
      }
    }

    // Keyframe encoding
    const encodedKey = await this.encodeRgbBuffer(
      curRgb,
      width,
      height,
      format,
    );
    const keyframeDataUri = `data:${encodedKey.mimeType};base64,${encodedKey.buffer.toString('base64')}`;

    if (this.config.mode === 'delta') {
      this.pushRefFrame({
        id: requestedId,
        sourceRgb: curRgb,
        w: width,
        h: height,
        chainDepth: 0,
        mimeType: encodedKey.mimeType,
      });
    }

    this.hashCache.set(inputHash, {
      id: requestedId,
      mimeType: encodedKey.mimeType,
      width,
      height,
    });

    return {
      id: requestedId,
      reused: false,
      content: keyframeDataUri,
      mimeType: encodedKey.mimeType,
      width,
      height,
    };
  }

  /** Clear in-memory reference frames and caches to release RAM after report finalization. */
  clear(): void {
    this.refFrames.length = 0;
    this.refBytes = 0;
    this.hashCache.clear();
  }
}

interface DecodedRgbFrame {
  rgb: Buffer;
  w: number;
  h: number;
}

async function applyDeltaStepsAsync(
  baseFrame: DecodedRgbFrame,
  reverseChain: ReadonlyArray<{ id: string; payload: DeltaImagePayload }>,
  cache?: Map<string, DecodedRgbFrame>,
): Promise<DecodedRgbFrame> {
  let current = baseFrame;
  const sharp = await getSharp();
  for (let i = reverseChain.length - 1; i >= 0; i--) {
    const step = reverseChain[i];
    const parsedPatch = parseRasterDataUri(step.payload.p);
    if (!parsedPatch) {
      throw new Error(`Invalid delta patch data URI for image "${step.id}"`);
    }
    const decodedPatch = await sharp(parsedPatch.bytes)
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const nextRgb = applyDeltaToRgb(
      current.rgb,
      decodedPatch.data,
      decodedPatch.info.width,
      step.payload.w,
      step.payload.h,
      step.payload.t,
      step.payload.dy ?? 0,
      step.payload.c,
    );
    current = { rgb: nextRgb, w: step.payload.w, h: step.payload.h };
    cache?.set(step.id, current);
  }
  return current;
}

/**
 * Decode an inline image entry (plain data URI or delta chain) into a standalone
 * raster data URI in Node.js. Delta frames are reconstructed and returned as JPEG Q90.
 * When `options.outputFormat === 'jpeg'`, WebP/AVIF keyframes are also transcoded to
 * JPEG Q90 for callers that require a uniform format.
 */
export async function decodeInlineImageEntryAsync(
  id: string,
  entries: ReadonlyMap<string, RawInlineImageEntry>,
  decodedRgbCache?: Map<string, DecodedRgbFrame>,
  options?: DecodeInlineImageOptions,
): Promise<string> {
  const entry = entries.get(id);
  if (!entry) {
    throw new Error(`Missing inline report image "${id}"`);
  }
  if (entry.encoding !== 'delta') {
    if (options?.outputFormat === 'jpeg' && ifInNode) {
      const parsed = parseRasterDataUri(entry.content);
      if (
        parsed &&
        parsed.mimeType !== 'image/jpeg' &&
        parsed.mimeType !== 'image/jpg' &&
        parsed.mimeType !== 'image/png'
      ) {
        const sharp = await getSharp();
        const jpg = await sharp(parsed.bytes)
          .removeAlpha()
          .jpeg({ quality: REPORT_JPEG_QUALITY })
          .toBuffer();
        return `data:image/jpeg;base64,${jpg.toString('base64')}`;
      }
    }
    return entry.content;
  }

  const rgb = await reconstructDeltaRgbAsync(id, entries, decodedRgbCache);
  const sharp = await getSharp();
  const jpg = await sharp(rgb.rgb, {
    raw: { width: rgb.w, height: rgb.h, channels: 3 },
  })
    .jpeg({ quality: REPORT_JPEG_QUALITY })
    .toBuffer();
  return `data:image/jpeg;base64,${jpg.toString('base64')}`;
}

async function reconstructDeltaRgbAsync(
  id: string,
  entries: ReadonlyMap<string, RawInlineImageEntry>,
  cache?: Map<string, DecodedRgbFrame>,
): Promise<DecodedRgbFrame> {
  const cached = cache?.get(id);
  if (cached) return cached;

  const reverseChain: Array<{ id: string; payload: DeltaImagePayload }> = [];
  const visited = new Set<string>();
  let currentId = id;
  let baseFrame: DecodedRgbFrame | undefined;

  while (true) {
    if (visited.has(currentId)) {
      throw new Error(
        `Circular delta image reference detected at "${currentId}"`,
      );
    }
    visited.add(currentId);

    const cachedFrame = cache?.get(currentId);
    if (cachedFrame) {
      baseFrame = cachedFrame;
      break;
    }

    const entry = entries.get(currentId);
    if (!entry) {
      throw new Error(
        `Missing base image "${currentId}" for delta frame "${id}"`,
      );
    }
    if (entry.encoding !== 'delta') {
      const sharp = await getSharp();
      const parsedRoot = parseRasterDataUri(entry.content);
      if (!parsedRoot) {
        throw new Error(
          `Invalid keyframe data URI for base image "${currentId}"`,
        );
      }
      const decodedRoot = await sharp(parsedRoot.bytes)
        .removeAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      baseFrame = {
        rgb: decodedRoot.data,
        w: decodedRoot.info.width,
        h: decodedRoot.info.height,
      };
      cache?.set(currentId, baseFrame);
      break;
    }

    const payload = JSON.parse(entry.content) as DeltaImagePayload;
    reverseChain.push({ id: currentId, payload });
    currentId = payload.b;
  }

  return applyDeltaStepsAsync(baseFrame, reverseChain, cache);
}
