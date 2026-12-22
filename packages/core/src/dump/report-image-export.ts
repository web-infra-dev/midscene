import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  IMAGE_ENCODING_DELTA,
  streamInlineReportImagesAsync,
} from './html-utils';
import { type StoredImageRef, imageRefFileExtension } from './image-reference';
import {
  type RawInlineImageEntry,
  decodeInlineImageEntryAsync,
} from './report-image-codec';
import {
  parseBase64ImageDataUrl,
  reportImageFileName,
  resolveImageSource,
} from './screenshot-store';

/** Export image bytes once while keeping every observation's own metadata. */
export class ReportImageExporter {
  private readonly locations = new Map<string, string>();
  private readonly writtenFiles = new Set<string>();
  private readonly decodedInlineImages = new Map<string, string>();

  constructor(
    private readonly reportPath: string,
    private readonly screenshotsDir: string,
  ) {}

  /**
   * Asynchronously decode any delta-encoded inline images in `reportPath`
   * so subsequent synchronous `write()` calls receive standalone raster data URIs.
   */
  async prepareAsync(): Promise<void> {
    const rawEntries = new Map<string, RawInlineImageEntry>();
    let hasDelta = false;
    for await (const image of streamInlineReportImagesAsync(this.reportPath)) {
      if (image.encoding === IMAGE_ENCODING_DELTA) hasDelta = true;
      rawEntries.set(image.id, {
        content: image.data,
        encoding: image.encoding,
      });
    }
    if (!hasDelta) return;

    const rgbCache = new Map<string, { rgb: Buffer; w: number; h: number }>();
    for (const [id, entry] of rawEntries) {
      if (entry.encoding === IMAGE_ENCODING_DELTA) {
        this.decodedInlineImages.set(
          id,
          await decodeInlineImageEntryAsync(id, rawEntries, rgbCache),
        );
      }
    }
  }

  write(ref: StoredImageRef, dataUri?: string): string {
    const key = JSON.stringify([ref.id, ref.mimeType, ref.storage, ref.path]);
    const known = this.locations.get(key);
    if (known) return known;
    const preDecoded = this.decodedInlineImages.get(ref.assetId ?? ref.id);
    const source = dataUri
      ? { type: 'data-uri' as const, dataUri }
      : preDecoded
        ? { type: 'data-uri' as const, dataUri: preDecoded }
        : resolveImageSource(ref, { reportPath: this.reportPath });
    const parsedData =
      source.type === 'data-uri'
        ? parseBase64ImageDataUrl(source.dataUri)
        : null;
    const bytes =
      source.type === 'file'
        ? readFileSync(source.filePath)
        : Buffer.from(parsedData!.rawBase64, 'base64');
    const extension = parsedData
      ? parsedData.extension
      : imageRefFileExtension(ref);
    const name = reportImageFileName(extension, bytes);
    if (!this.writtenFiles.has(name)) {
      writeFileSync(join(this.screenshotsDir, name), bytes);
      this.writtenFiles.add(name);
    }
    this.locations.set(key, name);
    return name;
  }

  get files(): string[] {
    return [...this.writtenFiles]
      .sort()
      .map((name) => join(this.screenshotsDir, name));
  }
}
