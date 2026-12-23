import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { uuid } from '@midscene/shared/utils';
import { extractImageByIdAsync, extractImageByIdSync } from './dump/html-utils';
import {
  type ScreenshotRef,
  normalizeScreenshotRef,
} from './dump/image-reference';
import type { EncodedInlineImage } from './dump/report-image-codec';

/**
 * Serialization format for ScreenshotItem
 * - { $screenshot: "id" } - inline mode, references imageMap in HTML
 * - { base64: "path" } - directory mode, references external file path
 */
export type ScreenshotSerializeFormat = ScreenshotRef;

export type ScreenshotFormat = 'png' | 'jpeg' | 'webp' | 'avif';

/**
 * Detect image format from base64 data URI prefix.
 */
function detectFormat(base64: string): ScreenshotFormat {
  if (base64.startsWith('data:image/jpeg')) return 'jpeg';
  if (base64.startsWith('data:image/jpg')) return 'jpeg';
  if (base64.startsWith('data:image/webp')) return 'webp';
  if (base64.startsWith('data:image/avif')) return 'avif';
  return 'png';
}

function formatToMimeType(format: ScreenshotFormat): ScreenshotRef['mimeType'] {
  if (format === 'jpeg') return 'image/jpeg';
  if (format === 'webp') return 'image/webp';
  if (format === 'avif') return 'image/avif';
  return 'image/png';
}

/**
 * ScreenshotItem encapsulates screenshot data.
 *
 * Supports lazy loading after memory release:
 * - inline mode: reads from HTML file using streaming (extractImageByIdSync)
 * - directory mode: reads from file on disk
 *
 * After persistence, memory is released but the screenshot can be recovered
 * on-demand from disk, making it safe to release memory at any time.
 */
const screenshotItemKey = Symbol.for('@midscene/core/screenshot-item');

export class ScreenshotItem {
  private readonly [screenshotItemKey] = true;

  /** Config loaders and SDK entry points may load distinct class instances. */
  static isScreenshotItem(value: unknown): value is ScreenshotItem {
    return (
      typeof value === 'object' &&
      value !== null &&
      Reflect.get(value, screenshotItemKey) === true
    );
  }
  private _id: string;
  private _base64: string | null;
  private _format: ScreenshotFormat;
  private _capturedAt: number;
  private _serializedRef: ScreenshotRef | null = null;
  private _persistedPath: string | null = null;
  private _persistedHtmlPath: string | null = null;
  private _persistedImageId: string | null = null;
  private _encodedInlineAsset: EncodedInlineImage | null = null;
  private _inMemoryResolver: ((id: string) => string | undefined) | null = null;

  private constructor(
    id: string,
    base64: string | null,
    capturedAt: number,
    format: ScreenshotFormat,
    encodedInlineAsset?: EncodedInlineImage | null,
  ) {
    this._id = id;
    this._base64 = base64;
    this._format = format;
    this._capturedAt = capturedAt;
    this._encodedInlineAsset = encodedInlineAsset ?? null;
  }

  /** Create a new ScreenshotItem from base64 data */
  static create(
    base64: string,
    capturedAt: number,
    encodedInlineAsset?: EncodedInlineImage,
  ): ScreenshotItem {
    return new ScreenshotItem(
      encodedInlineAsset && !encodedInlineAsset.reused
        ? encodedInlineAsset.id
        : uuid(),
      base64,
      capturedAt,
      detectFormat(base64),
      encodedInlineAsset,
    );
  }

  /**
   * Asynchronously read a screenshot's base64 data URI from a ScreenshotItem
   * (or plain mock object), transparently reconstructing delta-encoded inline images.
   */
  static async loadBase64Async(
    screenshot: Pick<ScreenshotItem, 'base64'> &
      Partial<Pick<ScreenshotItem, 'loadBase64Async'>>,
  ): Promise<string> {
    if (typeof screenshot.loadBase64Async === 'function') {
      return screenshot.loadBase64Async();
    }
    return screenshot.base64;
  }

  /** Create a lazily loaded ScreenshotItem backed by an image file. */
  static fromFile(
    filePath: string,
    mimeType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/avif',
    capturedAt: number,
  ): ScreenshotItem {
    const format: ScreenshotFormat =
      mimeType === 'image/jpeg'
        ? 'jpeg'
        : mimeType === 'image/webp'
          ? 'webp'
          : mimeType === 'image/avif'
            ? 'avif'
            : 'png';
    const item = new ScreenshotItem(uuid(), null, capturedAt, format);
    item._persistedPath = filePath;
    return item;
  }

  get id(): string {
    return this._id;
  }

  /** Pre-encoded inline report asset produced alongside the AI image, if any. */
  get encodedInlineAsset(): EncodedInlineImage | null {
    return this._encodedInlineAsset;
  }

  /** Release cached pre-encoded inline asset after persistence. */
  clearEncodedInlineAsset(): void {
    this._encodedInlineAsset = null;
  }

  /** Get the image format */
  get format(): ScreenshotFormat {
    return this._format;
  }

  /** Get the file extension for this screenshot */
  get extension(): string {
    return this._format;
  }

  /** Get screenshot capture timestamp in milliseconds */
  get capturedAt(): number {
    return this._capturedAt;
  }

  get base64(): string {
    // If data is in memory, return it directly
    if (this._base64 !== null) {
      return this._base64;
    }

    const loadFromFile = (): string => {
      if (this._persistedPath === null) {
        throw new Error(`Screenshot ${this._id}: file recovery path missing`);
      }
      const buffer = readFileSync(this._persistedPath);
      return `data:image/${this._format};base64,${buffer.toString('base64')}`;
    };

    const loadFromInline = (): string => {
      if (this._persistedHtmlPath === null) {
        throw new Error(`Screenshot ${this._id}: HTML recovery path missing`);
      }
      const lookupId = this._persistedImageId ?? this._id;
      const inMemory = this._inMemoryResolver?.(lookupId);
      if (inMemory) {
        return inMemory;
      }
      const data = extractImageByIdSync(this._persistedHtmlPath, lookupId);
      if (data) {
        return data;
      }
      throw new Error(
        `Screenshot ${this._id}: cannot recover from HTML (id not found in ${this._persistedHtmlPath})`,
      );
    };

    // Recover from the primary serialized mode first.
    if (this._serializedRef?.storage === 'file') {
      return loadFromFile();
    }

    if (this._serializedRef?.storage === 'inline') {
      return loadFromInline();
    }

    // Fall back to whichever recovery path is available.
    if (this._persistedPath !== null) {
      return loadFromFile();
    }

    if (this._persistedHtmlPath !== null) {
      return loadFromInline();
    }

    throw new Error(
      `Screenshot ${this._id}: base64 data released without recovery path`,
    );
  }

  /**
   * Asynchronously load the screenshot data URI, transparently reconstructing
   * delta-encoded inline images when recovered from a persisted HTML report.
   */
  async loadBase64Async(): Promise<string> {
    if (this._base64 !== null) {
      return this._base64;
    }

    const loadFromFile = async (): Promise<string> => {
      if (this._persistedPath === null) {
        throw new Error(`Screenshot ${this._id}: file recovery path missing`);
      }
      const buffer = await readFile(this._persistedPath);
      return `data:image/${this._format};base64,${buffer.toString('base64')}`;
    };

    const loadFromInline = async (): Promise<string> => {
      if (this._persistedHtmlPath === null) {
        throw new Error(`Screenshot ${this._id}: HTML recovery path missing`);
      }
      const lookupId = this._persistedImageId ?? this._id;
      const inMemory = this._inMemoryResolver?.(lookupId);
      if (inMemory) {
        return inMemory;
      }
      const data = await extractImageByIdAsync(
        this._persistedHtmlPath,
        lookupId,
        { outputFormat: this._format === 'jpeg' ? 'jpeg' : 'original' },
      );
      if (data) {
        return data;
      }
      throw new Error(
        `Screenshot ${this._id}: cannot recover from HTML (id not found in ${this._persistedHtmlPath})`,
      );
    };

    if (this._serializedRef?.storage === 'file') {
      return loadFromFile();
    }

    if (this._serializedRef?.storage === 'inline') {
      return loadFromInline();
    }

    if (this._persistedPath !== null) {
      return loadFromFile();
    }

    if (this._persistedHtmlPath !== null) {
      return loadFromInline();
    }

    throw new Error(
      `Screenshot ${this._id}: base64 data released without recovery path`,
    );
  }

  /**
   * Retain a borrowed file-backed image before its temporary owner is released.
   * Report-persisted images already have an independent recovery location and
   * remain lazy. Keeping this instance preserves IDs and existing dump references.
   * @internal
   */
  retainForRecording(): void {
    if (this._base64 !== null || this._serializedRef !== null) return;
    this._base64 = this.base64;
    this._persistedPath = null;
  }

  /** Check if base64 data is still available in memory (not yet released) */
  hasBase64(): boolean {
    return this._base64 !== null;
  }

  /**
   * Mark as persisted to HTML (inline mode).
   * Releases base64 memory, but keeps HTML path for lazy loading recovery.
   * @param htmlPath - absolute path to the HTML file containing the image
   * @param persistedAssetId - optional canonical inline asset ID when deduplicated/reused
   * @param persistedMimeType - optional MIME type of the persisted inline image
   */
  markPersistedInline(
    htmlPath: string,
    persistedAssetId?: string,
    persistedMimeType?: ScreenshotRef['mimeType'],
    resolveInMemoryBase64?: (id: string) => string | undefined,
  ): ScreenshotRef {
    const baseRef = this.createRef('inline');
    const sharedAssetId =
      persistedAssetId && persistedAssetId !== this._id
        ? persistedAssetId
        : undefined;
    const ref: ScreenshotRef = {
      ...baseRef,
      ...(sharedAssetId ? { assetId: sharedAssetId } : {}),
      ...(persistedMimeType ? { mimeType: persistedMimeType } : {}),
    };
    this._serializedRef = ref;
    this._persistedHtmlPath = htmlPath;
    this._persistedImageId = sharedAssetId ?? this._id;
    this._inMemoryResolver = resolveInMemoryBase64 ?? null;
    this._base64 = null;
    this._encodedInlineAsset = null;
    return ref;
  }

  /**
   * Register a file-backed recovery path without changing the serialized mode.
   * Used when inline persistence also needs a shared file copy next to dumps.
   */
  registerPersistedFileCopy(
    relativePath: string,
    absolutePath: string,
  ): ScreenshotRef {
    const ref = this.createRef('file', relativePath);
    this._persistedPath = absolutePath;
    this._base64 = null;
    return ref;
  }

  /**
   * Mark as persisted to file (directory mode).
   * Releases base64 memory, but keeps file path for lazy loading recovery.
   * @param relativePath - relative path for serialization (e.g., "./screenshots/id.jpeg")
   * @param absolutePath - absolute path for lazy loading recovery
   */
  markPersistedToPath(
    relativePath: string,
    absolutePath: string,
  ): ScreenshotRef {
    const ref = this.registerPersistedFileCopy(relativePath, absolutePath);
    this._serializedRef = ref;
    return ref;
  }

  /** Serialize for JSON - format depends on persistence state */
  toSerializable(): ScreenshotSerializeFormat {
    return (
      this._serializedRef ?? {
        type: 'midscene_screenshot_ref',
        id: this._id,
        capturedAt: this._capturedAt,
        mimeType: formatToMimeType(this._format),
        storage: 'inline',
      }
    );
  }

  /** Check if a value is a serialized ScreenshotItem reference (inline or directory mode) */
  static isSerialized(value: unknown): value is ScreenshotSerializeFormat {
    return normalizeScreenshotRef(value) !== null;
  }

  private createRef(
    storage: 'inline' | 'file',
    relativePath?: string,
  ): ScreenshotRef {
    const baseRef: Omit<ScreenshotRef, 'path'> = {
      type: 'midscene_screenshot_ref',
      id: this._id,
      capturedAt: this._capturedAt,
      mimeType: formatToMimeType(this._format),
      storage,
    };
    if (storage === 'file') {
      return {
        ...baseRef,
        storage,
        path: relativePath!,
      };
    }
    return baseRef;
  }

  /**
   * Get base64 data without the data URI prefix.
   * Useful for writing raw binary data to files.
   */
  get rawBase64(): string {
    return this.base64.replace(
      /^data:image\/(png|jpeg|jpg|webp|avif);base64,/,
      '',
    );
  }
}
