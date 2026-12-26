import { readFileSync } from 'node:fs';
import { uuid } from '@midscene/shared/utils';
import { extractImageByIdSync } from './dump/html-utils';
import {
  type ScreenshotRef,
  normalizeScreenshotRef,
} from './dump/image-reference';

/**
 * Serialization format for ScreenshotItem
 * - { $screenshot: "id" } - inline mode, references imageMap in HTML
 * - { base64: "path" } - directory mode, references external file path
 */
export type ScreenshotSerializeFormat = ScreenshotRef;

/**
 * Detect image format from base64 data URI prefix.
 */
function detectFormat(base64: string): 'png' | 'jpeg' {
  if (base64.startsWith('data:image/jpeg')) return 'jpeg';
  if (base64.startsWith('data:image/jpg')) return 'jpeg';
  return 'png';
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
  private _format: 'png' | 'jpeg';
  private _capturedAt: number;
  private _serializedRef: ScreenshotRef | null = null;
  private _persistedPath: string | null = null;
  private _persistedHtmlPath: string | null = null;

  private constructor(
    id: string,
    base64: string | null,
    capturedAt: number,
    format: 'png' | 'jpeg',
  ) {
    this._id = id;
    this._base64 = base64;
    this._format = format;
    this._capturedAt = capturedAt;
  }

  /** Create a new ScreenshotItem from base64 data */
  static create(base64: string, capturedAt: number): ScreenshotItem {
    return new ScreenshotItem(uuid(), base64, capturedAt, detectFormat(base64));
  }

  /** Create a lazily loaded ScreenshotItem backed by an image file. */
  static fromFile(
    filePath: string,
    mimeType: 'image/png' | 'image/jpeg',
    capturedAt: number,
  ): ScreenshotItem {
    const item = new ScreenshotItem(
      uuid(),
      null,
      capturedAt,
      mimeType === 'image/jpeg' ? 'jpeg' : 'png',
    );
    item._persistedPath = filePath;
    return item;
  }

  /**
   * Observation frames can share a file but have distinct capture times.
   * Only reuse borrowed file reads while assembling one model input.
   * @internal
   */
  static readSequenceBase64(frames: readonly ScreenshotItem[]): string[] {
    const images = new Map<string, string>();
    return frames.map((frame) => {
      if (
        !ScreenshotItem.isScreenshotItem(frame) ||
        frame._base64 !== null ||
        frame._serializedRef !== null ||
        !frame._persistedPath
      ) {
        return frame.base64;
      }

      const key = `${frame._format}:${frame._persistedPath}`;
      const cached = images.get(key);
      if (cached !== undefined) return cached;
      const image = frame.base64;
      images.set(key, image);
      return image;
    });
  }

  get id(): string {
    return this._id;
  }

  /** Get the image format (png or jpeg) */
  get format(): 'png' | 'jpeg' {
    return this._format;
  }

  /** Get the file extension for this screenshot */
  get extension(): string {
    return this._format === 'jpeg' ? 'jpeg' : 'png';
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
      const data = extractImageByIdSync(this._persistedHtmlPath, this._id);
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
   */
  markPersistedInline(htmlPath: string): ScreenshotRef {
    const ref = this.createRef('inline');
    this._serializedRef = ref;
    this._persistedHtmlPath = htmlPath;
    this._base64 = null;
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
        mimeType: this._format === 'jpeg' ? 'image/jpeg' : 'image/png',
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
      mimeType: this._format === 'jpeg' ? 'image/jpeg' : 'image/png',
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
    return this.base64.replace(/^data:image\/(png|jpeg|jpg);base64,/, '');
  }
}
