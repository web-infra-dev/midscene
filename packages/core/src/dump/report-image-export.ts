import { readFileSync, writeFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  IMAGE_ENCODING_DELTA,
  streamInlineReportImagesAsync,
} from './html-utils';
import {
  type StoredImageRef,
  imageRefFileExtension,
  normalizeStoredImageRef,
} from './image-reference';
import {
  type DeltaImagePayload,
  type RawInlineImageEntry,
  decodeInlineImageEntryAsync,
} from './report-image-codec';
import {
  parseBase64ImageDataUrl,
  reportImageFileName,
  resolveImageSource,
} from './screenshot-store';

/** Collect all inline image asset IDs referenced anywhere inside a dump/execution tree. */
export function collectReferencedInlineAssetIds(data: unknown): Set<string> {
  const ids = new Set<string>();
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    if (typeof node !== 'object' || node === null) return;
    const ref = normalizeStoredImageRef(node);
    if (ref) {
      if (ref.storage === 'inline') {
        ids.add(ref.assetId ?? ref.id);
      }
      return;
    }
    for (const value of Object.values(node)) {
      visit(value);
    }
  };
  visit(data);
  return ids;
}

/** Export image bytes once while keeping every observation's own metadata. */
export class ReportImageExporter {
  private readonly locations = new Map<string, string>();
  private readonly writtenFiles = new Set<string>();
  private readonly preExportedDeltaFiles = new Map<string, string>();

  constructor(
    private readonly reportPath: string,
    private readonly screenshotsDir: string,
  ) {}

  /**
   * Asynchronously decode delta-encoded inline images in `reportPath` and write
   * them directly to `screenshotsDir` while releasing intermediate RGB buffers
   * via reference counting so peak memory stays bounded on large reports.
   */
  async prepareAsync(referencedAssetIds?: ReadonlySet<string>): Promise<void> {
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

    const targetDeltas = new Set<string>();
    const parsedPayloads = new Map<string, DeltaImagePayload>();
    const collectDeltaChain = (id: string) => {
      const seen = new Set<string>();
      let cur: string | undefined = id;
      while (cur && !seen.has(cur)) {
        seen.add(cur);
        const entry = rawEntries.get(cur);
        if (!entry || entry.encoding !== IMAGE_ENCODING_DELTA) break;
        let payload = parsedPayloads.get(cur);
        if (!payload) {
          payload = JSON.parse(entry.content) as DeltaImagePayload;
          parsedPayloads.set(cur, payload);
        }
        cur = payload.b;
      }
    };

    for (const [id, entry] of rawEntries) {
      if (entry.encoding !== IMAGE_ENCODING_DELTA) continue;
      if (!referencedAssetIds || referencedAssetIds.has(id)) {
        targetDeltas.add(id);
        collectDeltaChain(id);
      }
    }
    if (targetDeltas.size === 0) return;

    const remainingChildren = new Map<string, number>();
    for (const payload of parsedPayloads.values()) {
      remainingChildren.set(
        payload.b,
        (remainingChildren.get(payload.b) ?? 0) + 1,
      );
    }

    const rgbCache = new Map<string, { rgb: Buffer; w: number; h: number }>();
    const processed = new Set<string>();

    const processDelta = async (
      id: string,
      visiting = new Set<string>(),
    ): Promise<void> => {
      if (processed.has(id)) return;
      const payload = parsedPayloads.get(id);
      if (!payload) return;
      if (visiting.has(id)) {
        throw new Error(`Circular delta image reference detected at "${id}"`);
      }
      visiting.add(id);
      try {
        if (parsedPayloads.has(payload.b) && !processed.has(payload.b)) {
          await processDelta(payload.b, visiting);
        }
        const dataUri = await decodeInlineImageEntryAsync(
          id,
          rawEntries,
          rgbCache,
        );
        if (targetDeltas.has(id)) {
          const parsedData = parseBase64ImageDataUrl(dataUri);
          const bytes = Buffer.from(parsedData.rawBase64, 'base64');
          const name = reportImageFileName(parsedData.extension, bytes);
          if (!this.writtenFiles.has(name)) {
            await writeFile(join(this.screenshotsDir, name), bytes);
            this.writtenFiles.add(name);
          }
          this.preExportedDeltaFiles.set(id, name);
        }
        const left = (remainingChildren.get(payload.b) ?? 1) - 1;
        remainingChildren.set(payload.b, left);
        if (left <= 0) {
          rgbCache.delete(payload.b);
        }
        if ((remainingChildren.get(id) ?? 0) <= 0) {
          rgbCache.delete(id);
        }
        processed.add(id);
      } finally {
        visiting.delete(id);
      }
    };

    for (const id of targetDeltas) {
      await processDelta(id);
    }
    rgbCache.clear();
  }

  write(ref: StoredImageRef, dataUri?: string): string {
    const key = JSON.stringify([ref.id, ref.mimeType, ref.storage, ref.path]);
    const known = this.locations.get(key);
    if (known) return known;
    const preExportedName = this.preExportedDeltaFiles.get(
      ref.assetId ?? ref.id,
    );
    if (!dataUri && preExportedName) {
      this.locations.set(key, preExportedName);
      return preExportedName;
    }
    const source = dataUri
      ? { type: 'data-uri' as const, dataUri }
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
