import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import type { ScreenshotItem } from '../screenshot-item';
import { collectImageScriptIds, extractImageByIdSync } from './html-utils';
import {
  type ImageUrlRef,
  type ScreenshotRef,
  type StoredImageRef,
  imageFileExtensionForMimeType,
  imageRefFileExtension,
  normalizeImageUrlRef,
  normalizeScreenshotRef,
  normalizeStoredImageRef,
} from './image-reference';
import { writeReportArtifactFile } from './report-artifact-store';
import { TileDeltaImageEncoder } from './report-image-codec';

export type {
  ImageUrlRef,
  ScreenshotRef,
  StoredImageRef,
} from './image-reference';
export {
  imageRefFileExtension,
  normalizeImageUrlRef,
  normalizeScreenshotRef,
  normalizeStoredImageRef,
} from './image-reference';

const base64ImageDataUrlPattern =
  /^data:(image\/[a-z0-9.+-]+)(?:;[^,]*)?;base64,([a-z0-9+/=\s]+)$/i;
type ResolvedImageSource =
  | {
      type: 'data-uri';
      id: string;
      mimeType: StoredImageRef['mimeType'];
      dataUri: string;
    }
  | {
      type: 'file';
      id: string;
      mimeType: StoredImageRef['mimeType'];
      filePath: string;
    };

/** Parse and normalize a base64 image data URL for report persistence. */
export function parseBase64ImageDataUrl(imageUrl: string): {
  mimeType: `image/${string}`;
  extension: string;
  rawBase64: string;
} {
  const match = imageUrl.match(base64ImageDataUrlPattern);
  if (!match) {
    throw new Error(
      'ReportImageStore: reference image must be a valid base64 image data URL',
    );
  }
  const mimeType = match[1].toLowerCase() as `image/${string}`;
  return {
    mimeType,
    extension: imageFileExtensionForMimeType(mimeType),
    rawBase64: match[2].replace(/\s/g, ''),
  };
}

export function isBase64ImageDataUrl(value: string): boolean {
  return base64ImageDataUrlPattern.test(value);
}

/** Stable asset names allow different observations to share the same bytes. */
export function reportImageFileName(
  extension: string,
  bytes: Uint8Array,
): string {
  const hash = createHash('sha256')
    .update(extension)
    .update('\0')
    .update(bytes)
    .digest('hex');
  return `${hash}.${extension}`;
}

export function resolveImageSource(
  refInput: unknown,
  options: {
    reportPath: string;
    imageDirectory?: string;
    fallbackId?: string;
    fallbackMimeType?: ScreenshotRef['mimeType'];
  },
): ResolvedImageSource {
  const ref = normalizeStoredImageRef(refInput);
  const id = ref?.id ?? options.fallbackId;
  const mimeType = ref?.mimeType ?? options.fallbackMimeType;

  if (!id || !mimeType) {
    throw new Error(
      'ReportImageStore: image id and mimeType are required to resolve an image',
    );
  }

  const resolveReportRelativePath = (filePath: string): string =>
    isAbsolute(filePath)
      ? filePath
      : join(dirname(options.reportPath), filePath);

  if (ref?.storage === 'file') {
    if (!ref.path) {
      throw new Error(
        `ReportImageStore: image ref "${ref.id}" missing file path`,
      );
    }

    const explicitFilePath = resolveReportRelativePath(ref.path);
    if (existsSync(explicitFilePath)) {
      return {
        type: 'file',
        id,
        mimeType,
        filePath: explicitFilePath,
      };
    }
  }

  const inlineAssetId = ref?.assetId ?? id;
  const inlineDataUri = extractImageByIdSync(options.reportPath, inlineAssetId);
  if (inlineDataUri) {
    return {
      type: 'data-uri',
      id,
      mimeType,
      dataUri: inlineDataUri,
    };
  }

  const extension = ref
    ? imageRefFileExtension(ref)
    : imageFileExtensionForMimeType(options.fallbackMimeType!);
  if (options.imageDirectory) {
    const companionImagePath = join(
      options.imageDirectory,
      `${id}.${extension}`,
    );
    if (existsSync(companionImagePath)) {
      return {
        type: 'file',
        id,
        mimeType,
        filePath: companionImagePath,
      };
    }
  }
  const siblingImagePath = join(
    dirname(options.reportPath),
    'screenshots',
    `${id}.${extension}`,
  );
  if (existsSync(siblingImagePath)) {
    return {
      type: 'file',
      id,
      mimeType,
      filePath: siblingImagePath,
    };
  }

  throw new Error(
    `ReportImageStore: cannot resolve image "${id}" from ${options.reportPath}`,
  );
}

export function resolveScreenshotSource(
  refInput: unknown,
  options: {
    reportPath: string;
    imageDirectory?: string;
    fallbackId?: string;
    fallbackMimeType?: ScreenshotRef['mimeType'];
  },
): ResolvedImageSource {
  const ref = normalizeScreenshotRef(refInput);
  return resolveImageSource(ref, options);
}

/** Persists and restores every image asset referenced by a report. */
export class ReportImageStore {
  private readonly mode: 'inline' | 'directory';
  private readonly reportPath: string;
  private readonly screenshotsDir?: string;
  private readonly writeInlineImage?: (
    id: string,
    base64: string,
    encoding?: 'delta',
  ) => void | Promise<void>;
  private alsoWriteFileCopy: boolean;
  private readonly writtenInlineIds = new Set<string>();
  private readonly persistedInlineRefs = new Map<string, ScreenshotRef>();
  private readonly writtenFileIds = new Set<string>();
  private readonly fileLocations = new Map<
    string,
    { relativePath: string; absolutePath: string }
  >();
  private readonly pendingFiles = new Map<
    string,
    Promise<{ relativePath: string; absolutePath: string }>
  >();
  private readonly shouldReuseExistingInlineReport: boolean;
  private existingInlineImageIdsPromise?: Promise<void>;
  private readonly inlineEncoder?: TileDeltaImageEncoder;

  constructor(options: {
    mode: 'inline' | 'directory';
    reportPath: string;
    screenshotsDir?: string;
    writeInlineImage?: (
      id: string,
      base64: string,
      encoding?: 'delta',
    ) => void | Promise<void>;
    alsoWriteFileCopy?: boolean;
    /** @deprecated Use alsoWriteFileCopy instead. */
    ensureFileCopy?: boolean;
    /** Reuse inline image assets already present in reportPath. */
    reuseExistingReport?: boolean;
    /** Optional shared encoder for inline image compression. */
    imageEncoder?: TileDeltaImageEncoder;
  }) {
    this.mode = options.mode;
    this.reportPath = options.reportPath;
    this.screenshotsDir = options.screenshotsDir;
    this.writeInlineImage = options.writeInlineImage;
    this.alsoWriteFileCopy =
      options.alsoWriteFileCopy ?? options.ensureFileCopy ?? false;
    this.shouldReuseExistingInlineReport = Boolean(
      options.reuseExistingReport && this.mode === 'inline',
    );
    if (this.mode === 'inline') {
      this.inlineEncoder = options.imageEncoder ?? new TileDeltaImageEncoder();
    }
  }

  /** Expose the inline image encoder so screenshot preparation can share the exact same encoded pixels. */
  getImageEncoder(): TileDeltaImageEncoder | undefined {
    return this.inlineEncoder;
  }

  /** Predicate checking whether an inline image ID is already persisted to this report. */
  isInlineImageWritten(id: string): boolean {
    return this.writtenInlineIds.has(id);
  }

  /** Release cached reference frames after report finalization. */
  clearEncoder(): void {
    this.inlineEncoder?.clear();
  }

  enableFileCopies(): void {
    this.alsoWriteFileCopy = true;
  }

  /** Resolve an observation/reference ID to its content-addressed asset. */
  getFilePath(id: string): string {
    const file = this.fileLocations.get(id);
    if (!file)
      throw new Error(`ReportImageStore: image ${id} has no persisted file`);
    return file.relativePath;
  }

  /** Keep diagnostic bytes without changing the screenshot's report location. */
  persistFileCopy(screenshot: ScreenshotItem): Promise<ScreenshotRef> {
    return this.persistToSharedFileIfNeeded(screenshot, {
      markAsPersisted: false,
    });
  }

  async persist(screenshot: ScreenshotItem): Promise<ScreenshotRef> {
    await this.ensureExistingInlineImageIdsLoaded();
    const shouldWriteFileCopy =
      this.mode === 'directory' || this.alsoWriteFileCopy;
    const fileRef = shouldWriteFileCopy
      ? await this.persistToSharedFileIfNeeded(screenshot, {
          markAsPersisted: this.mode === 'directory',
        })
      : null;

    if (this.mode === 'inline') {
      if (!this.writeInlineImage) {
        throw new Error(
          'ReportImageStore: writeInlineImage is required in inline mode',
        );
      }

      const existingInlineRef = this.persistedInlineRefs.get(screenshot.id);
      if (existingInlineRef) {
        return existingInlineRef;
      }

      const resolveInMemoryBase64 = this.inlineEncoder
        ? (id: string) => this.inlineEncoder?.getCachedJpeg(id)
        : undefined;

      if (this.writtenInlineIds.has(screenshot.id)) {
        const ref = screenshot.markPersistedInline(
          this.reportPath,
          undefined,
          undefined,
          resolveInMemoryBase64,
        );
        this.persistedInlineRefs.set(screenshot.id, ref);
        return ref;
      }

      const preEncoded = screenshot.encodedInlineAsset;
      const canUsePreEncoded =
        preEncoded &&
        this.inlineEncoder &&
        preEncoded.encoderId === this.inlineEncoder.encoderId &&
        (!preEncoded.baseId || this.writtenInlineIds.has(preEncoded.baseId)) &&
        (!preEncoded.reused || this.writtenInlineIds.has(preEncoded.id));

      const encoded = canUsePreEncoded
        ? preEncoded
        : this.inlineEncoder
          ? await this.inlineEncoder.encodeDataUri(
              screenshot.id,
              await screenshot.loadBase64Async(),
              {
                isRefAvailable: (id) => this.writtenInlineIds.has(id),
              },
            )
          : {
              id: screenshot.id,
              reused: false,
              content: await screenshot.loadBase64Async(),
              mimeType: (screenshot.format === 'jpeg'
                ? 'image/jpeg'
                : 'image/png') as ScreenshotRef['mimeType'],
              encoderId: '',
            };

      if (!encoded.reused && !this.writtenInlineIds.has(encoded.id)) {
        if (encoded.encoding) {
          await this.writeInlineImage(
            encoded.id,
            encoded.content,
            encoded.encoding,
          );
        } else {
          await this.writeInlineImage(encoded.id, encoded.content);
        }
        this.writtenInlineIds.add(encoded.id);
      }
      const ref = screenshot.markPersistedInline(
        this.reportPath,
        encoded.id,
        encoded.mimeType,
        resolveInMemoryBase64,
      );
      this.persistedInlineRefs.set(screenshot.id, ref);
      return ref;
    }

    if (!fileRef) {
      throw new Error(
        'ReportImageStore: file persistence is required in directory mode',
      );
    }
    return fileRef;
  }

  /** Persist a base64 multimodal prompt image and return its content-addressed ref. */
  async persistReferenceImage(imageUrl: string): Promise<ImageUrlRef> {
    await this.ensureExistingInlineImageIdsLoaded();
    const { mimeType, extension, rawBase64 } =
      parseBase64ImageDataUrl(imageUrl);
    const id = `reference-${createHash('sha256')
      .update(mimeType)
      .update('\0')
      .update(Buffer.from(rawBase64, 'base64'))
      .digest('hex')}`;
    const shouldWriteFileCopy =
      this.mode === 'directory' || this.alsoWriteFileCopy;
    const fileLocation = shouldWriteFileCopy
      ? await this.writeImageFileIfNeeded({ id, extension, rawBase64 })
      : null;

    let ref: ImageUrlRef;
    if (this.mode === 'inline') {
      if (!this.writeInlineImage) {
        throw new Error(
          'ReportImageStore: writeInlineImage is required in inline mode',
        );
      }
      if (!this.writtenInlineIds.has(id)) {
        await this.writeInlineImage(id, imageUrl);
        this.writtenInlineIds.add(id);
      }
      ref = {
        type: 'midscene_image_url_ref',
        id,
        mimeType,
        storage: 'inline',
      };
    } else {
      if (!fileLocation) {
        throw new Error(
          'ReportImageStore: file persistence is required in directory mode',
        );
      }
      ref = {
        type: 'midscene_image_url_ref',
        id,
        mimeType,
        storage: 'file',
        path: fileLocation.relativePath,
      };
    }
    return ref;
  }

  private async ensureExistingInlineImageIdsLoaded(): Promise<void> {
    if (!this.shouldReuseExistingInlineReport) return;
    if (!this.existingInlineImageIdsPromise) {
      this.existingInlineImageIdsPromise = (async () => {
        try {
          const imageIds = await collectImageScriptIds(this.reportPath);
          for (const imageId of imageIds) this.writtenInlineIds.add(imageId);
        } catch (error) {
          if (
            typeof error === 'object' &&
            error !== null &&
            'code' in error &&
            error.code === 'ENOENT'
          ) {
            return;
          }
          throw new Error(
            `ReportImageStore: failed to index existing inline images from ${this.reportPath}`,
            { cause: error },
          );
        }
      })();
    }
    await this.existingInlineImageIdsPromise;
  }

  private async persistToSharedFileIfNeeded(
    screenshot: ScreenshotItem,
    options: {
      markAsPersisted: boolean;
    },
  ): Promise<ScreenshotRef> {
    let location = this.fileLocations.get(screenshot.id);
    if (!location) {
      const dataUri = await screenshot.loadBase64Async();
      const parsed = parseBase64ImageDataUrl(dataUri);
      location = await this.writeImageFileIfNeeded({
        id: screenshot.id,
        extension: parsed.extension,
        rawBase64: parsed.rawBase64,
      });
    }
    const { relativePath, absolutePath } = location;

    if (options.markAsPersisted) {
      return screenshot.markPersistedToPath(relativePath, absolutePath);
    }

    return screenshot.registerPersistedFileCopy(relativePath, absolutePath);
  }

  private async writeImageFileIfNeeded(image: {
    id: string;
    extension: string;
    rawBase64: string;
  }): Promise<{ relativePath: string; absolutePath: string }> {
    const screenshotsDir = this.screenshotsDir;
    if (!screenshotsDir) {
      throw new Error(
        'ReportImageStore: screenshotsDir is required when file persistence is enabled',
      );
    }
    if (!existsSync(screenshotsDir)) {
      mkdirSync(screenshotsDir, { recursive: true });
    }

    const known = this.fileLocations.get(image.id);
    if (known) return known;
    const bytes = Buffer.from(image.rawBase64, 'base64');
    const fileName = reportImageFileName(image.extension, bytes);
    const relativePath = `./screenshots/${fileName}`;
    const absolutePath = join(screenshotsDir, fileName);
    let publication = this.pendingFiles.get(fileName);
    if (!publication) {
      publication = (async () => {
        if (!this.writtenFileIds.has(fileName)) {
          await writeReportArtifactFile(absolutePath, bytes);
          this.writtenFileIds.add(fileName);
        }
        return { relativePath, absolutePath };
      })();
      this.pendingFiles.set(fileName, publication);
    }
    try {
      const location = await publication;
      this.fileLocations.set(image.id, location);
      return location;
    } finally {
      this.pendingFiles.delete(fileName);
    }
  }

  /** Resolve any stored report image reference to a data URI. */
  loadDataUri(refInput: unknown): string {
    const ref = normalizeStoredImageRef(refInput);
    if (!ref) {
      throw new Error('ReportImageStore: invalid image reference');
    }

    const resolved = resolveImageSource(ref, {
      reportPath: this.reportPath,
      imageDirectory: this.screenshotsDir,
    });

    if (resolved.type === 'data-uri') {
      return resolved.dataUri;
    }

    const data = readFileSync(resolved.filePath);
    return `data:${resolved.mimeType};base64,${data.toString('base64')}`;
  }

  /** @deprecated Use loadDataUri. */
  loadBase64(refInput: unknown): string {
    const screenshotRef = normalizeScreenshotRef(refInput);
    if (!screenshotRef) {
      throw new Error('ReportImageStore: invalid screenshot reference');
    }
    return this.loadDataUri(screenshotRef);
  }

  cleanup(): void {
    if (
      this.mode === 'directory' &&
      this.screenshotsDir &&
      existsSync(this.screenshotsDir)
    ) {
      rmSync(this.screenshotsDir, { recursive: true, force: true });
    }
    this.writtenInlineIds.clear();
    this.persistedInlineRefs.clear();
    this.writtenFileIds.clear();
    this.fileLocations.clear();
    this.pendingFiles.clear();
    this.existingInlineImageIdsPromise = undefined;
    this.inlineEncoder?.clear();
  }
}

/** @deprecated Use ReportImageStore. */
export { ReportImageStore as ScreenshotStore };
