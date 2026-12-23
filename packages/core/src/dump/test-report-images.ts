import { createHash } from 'node:crypto';
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import * as fs from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { assertReportArtifactPath } from '@midscene/shared/report-artifact';
import {
  IMAGE_ENCODING_DELTA,
  generateImageScriptTag,
  streamInlineReportImages,
  streamInlineReportImagesAsync,
} from './html-utils';
import {
  type StoredImageRef,
  imageRefFileExtension,
  normalizeStoredImageRef,
} from './image-reference';
import { loadPreEncodedAssetChain } from './pre-encoded-asset-store';
import {
  type DeltaImagePayload,
  type RawInlineImageEntry,
  TileDeltaImageEncoder,
  decodeInlineImageEntryAsync,
} from './report-image-codec';
import {
  parseBase64ImageDataUrl,
  reportImageFileName,
} from './screenshot-store';

type RewrittenRefUpdate = Partial<
  Pick<StoredImageRef, 'assetId' | 'mimeType' | 'storage' | 'path'>
>;

/** Final delivery format is independent of how Agents stored their source records. */
export class TestReportImages {
  private readonly locations = new Map<string, RewrittenRefUpdate>();
  private readonly files = new Set<string>();
  private readonly writtenInlineIds = new Set<string>();
  private readonly syncInlineHashToId = new Map<string, string>();
  private readonly inlineEncoder?: TileDeltaImageEncoder;

  constructor(
    private readonly reportPath: string,
    private readonly external: boolean,
  ) {
    if (!external) {
      this.inlineEncoder = new TileDeltaImageEncoder();
    }
  }

  private rewrite(serialized: string): string {
    return JSON.stringify(JSON.parse(serialized), (_key, value) => {
      const ref = normalizeStoredImageRef(value);
      if (!ref) return value;
      const update = this.locations.get(ref.id);
      return update ? { ...ref, ...update } : value;
    });
  }

  private collect(serialized: string): StoredImageRef[] {
    const refs = new Map<string, StoredImageRef>();
    JSON.parse(serialized, (_key, value) => {
      const ref = normalizeStoredImageRef(value);
      if (ref?.storage === 'file') assertReportArtifactPath(ref.path);
      if (ref && !this.locations.has(ref.id)) refs.set(ref.id, ref);
      return value;
    });
    return [...refs.values()];
  }

  private inlineAssetId(ref: StoredImageRef): string {
    return ref.assetId ?? ref.id;
  }

  private inlineSources(
    refs: StoredImageRef[],
    sourcePath: string,
    origins?: ReadonlyMap<string, string>,
  ): Map<string, Map<string, StoredImageRef[]>> {
    const sources = new Map<string, Map<string, StoredImageRef[]>>();
    for (const ref of refs)
      if (ref.storage === 'inline') {
        const assetId = this.inlineAssetId(ref);
        const source =
          origins?.get(ref.id) ?? origins?.get(assetId) ?? sourcePath;
        const images =
          sources.get(source) ?? new Map<string, StoredImageRef[]>();
        const list = images.get(assetId) ?? [];
        list.push(ref);
        images.set(assetId, list);
        sources.set(source, images);
      }
    return sources;
  }

  private writeSync(
    ref: StoredImageRef,
    data: string,
    encoding?: string,
  ): void {
    const known = this.locations.get(ref.id);
    if (known) return;

    if (this.external) {
      const fileName = reportImageFileName(
        imageRefFileExtension(ref),
        Buffer.from(parseBase64ImageDataUrl(data).rawBase64, 'base64'),
      );
      const relativePath = `./screenshots/${fileName}`;
      if (!this.files.has(relativePath)) {
        const file = join(dirname(this.reportPath), relativePath);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(
          file,
          Buffer.from(parseBase64ImageDataUrl(data).rawBase64, 'base64'),
        );
        this.files.add(relativePath);
      }
      this.locations.set(ref.id, {
        storage: 'file',
        path: relativePath,
        assetId: undefined,
      });
      return;
    }

    const assetId = this.inlineAssetId(ref);
    // Inline sync path: deduplicate identical non-delta images by content hash.
    if (encoding !== IMAGE_ENCODING_DELTA) {
      const hash = createHash('sha256').update(data).digest('hex');
      const existingId = this.syncInlineHashToId.get(hash);
      if (existingId && this.writtenInlineIds.has(existingId)) {
        this.locations.set(ref.id, {
          assetId: existingId !== ref.id ? existingId : undefined,
          storage: 'inline',
          path: undefined,
        });
        return;
      }
      this.syncInlineHashToId.set(hash, assetId);
    }

    if (!this.writtenInlineIds.has(assetId)) {
      appendFileSync(
        this.reportPath,
        `${generateImageScriptTag(assetId, data, encoding)}\n`,
      );
      this.writtenInlineIds.add(assetId);
    }
    this.locations.set(ref.id, {
      assetId: assetId !== ref.id ? assetId : undefined,
      storage: 'inline',
      path: undefined,
    });
  }

  private async write(ref: StoredImageRef, data: string): Promise<void> {
    const known = this.locations.get(ref.id);
    if (known) return;

    if (this.external) {
      const parsed = parseBase64ImageDataUrl(data);
      const bytes = Buffer.from(parsed.rawBase64, 'base64');
      const fileName = reportImageFileName(parsed.extension, bytes);
      const relativePath = `./screenshots/${fileName}`;
      if (!this.files.has(relativePath)) {
        const file = join(dirname(this.reportPath), relativePath);
        await fs.mkdir(dirname(file), { recursive: true });
        await fs.writeFile(file, bytes);
        this.files.add(relativePath);
      }
      this.locations.set(ref.id, {
        storage: 'file',
        path: relativePath,
        assetId: undefined,
        mimeType:
          ref.type === 'midscene_screenshot_ref'
            ? (parsed.mimeType as StoredImageRef['mimeType'])
            : parsed.mimeType,
      });
      return;
    }

    const targetAssetId = this.inlineAssetId(ref);
    const encoded = this.inlineEncoder
      ? await this.inlineEncoder.encodeDataUri(targetAssetId, data, {
          isRefAvailable: (id) => this.writtenInlineIds.has(id),
        })
      : {
          id: targetAssetId,
          reused: false,
          content: data,
          mimeType: ref.mimeType,
          encoding: undefined,
        };

    if (!encoded.reused && !this.writtenInlineIds.has(encoded.id)) {
      await fs.appendFile(
        this.reportPath,
        `${generateImageScriptTag(encoded.id, encoded.content, encoded.encoding)}\n`,
      );
      this.writtenInlineIds.add(encoded.id);
    }
    this.locations.set(ref.id, {
      assetId: encoded.id !== ref.id ? encoded.id : undefined,
      mimeType: encoded.mimeType,
      storage: 'inline',
      path: undefined,
    });
  }

  private async tryWritePreEncodedFileAsset(
    ref: StoredImageRef,
    absoluteFilePath: string,
  ): Promise<boolean> {
    if (
      this.external ||
      !this.inlineEncoder ||
      this.inlineEncoder.mode === 'off'
    ) {
      return false;
    }
    const resolved = await loadPreEncodedAssetChain(
      absoluteFilePath,
      this.writtenInlineIds,
    );
    if (!resolved) return false;

    for (const asset of resolved.toEmit) {
      if (!this.writtenInlineIds.has(asset.id)) {
        await fs.appendFile(
          this.reportPath,
          `${generateImageScriptTag(asset.id, asset.content, asset.encoding)}\n`,
        );
        this.writtenInlineIds.add(asset.id);
      }
    }

    this.locations.set(ref.id, {
      assetId: resolved.assetId !== ref.id ? resolved.assetId : undefined,
      mimeType: resolved.leafMimeType,
      storage: 'inline',
      path: undefined,
    });
    return true;
  }

  rewriteSync(
    serialized: string,
    sourcePath: string,
    origins?: ReadonlyMap<string, string>,
  ): string {
    const refs = this.collect(serialized);
    for (const ref of refs)
      if (ref.storage === 'file') {
        const bytes = readFileSync(
          resolve(dirname(origins?.get(ref.id) ?? sourcePath), ref.path!),
        );
        this.writeSync(
          ref,
          `data:${ref.mimeType};base64,${bytes.toString('base64')}`,
        );
      }
    for (const [source, images] of this.inlineSources(
      refs,
      sourcePath,
      origins,
    )) {
      const rawEntries = new Map<string, RawInlineImageEntry>();
      let sawDelta = false;
      streamInlineReportImages(source, (id, data, encoding) => {
        if (encoding === IMAGE_ENCODING_DELTA) sawDelta = true;
        rawEntries.set(id, { content: data, encoding });
        if (!sawDelta && images.has(id)) {
          for (const ref of images.get(id)!) {
            this.writeSync(ref, data, encoding);
          }
          images.delete(id);
          return images.size === 0;
        }
        return false;
      });

      if (images.size > 0) {
        const ensureDeltaDependency = (
          depId: string,
          seen = new Set<string>(),
        ) => {
          if (this.writtenInlineIds.has(depId) || seen.has(depId)) return;
          seen.add(depId);
          const entry = rawEntries.get(depId);
          if (!entry) {
            throw new Error(`Missing report image ${depId} in ${source}`);
          }
          if (entry.encoding === IMAGE_ENCODING_DELTA) {
            const payload = JSON.parse(entry.content) as DeltaImagePayload;
            ensureDeltaDependency(payload.b, seen);
          }
          appendFileSync(
            this.reportPath,
            `${generateImageScriptTag(depId, entry.content, entry.encoding)}\n`,
          );
          this.writtenInlineIds.add(depId);
        };

        for (const [assetId, refList] of [...images.entries()]) {
          const entry = rawEntries.get(assetId);
          if (!entry) {
            throw new Error(`Missing report image ${assetId} in ${source}`);
          }
          if (entry.encoding === IMAGE_ENCODING_DELTA) {
            if (this.external) {
              throw new Error(
                `Synchronous export of delta-encoded inline image ${assetId} to external files is unsupported; use async exportReportArtifact.`,
              );
            }
            const payload = JSON.parse(entry.content) as DeltaImagePayload;
            ensureDeltaDependency(payload.b);
          }
          for (const ref of refList) {
            this.writeSync(ref, entry.content, entry.encoding);
          }
          images.delete(assetId);
        }
      }
    }
    return this.rewrite(serialized);
  }

  private async writeInlineVerbatimAsync(
    ref: StoredImageRef,
    data: string,
    encoding?: string,
  ): Promise<void> {
    const known = this.locations.get(ref.id);
    if (known) return;

    const assetId = this.inlineAssetId(ref);
    if (encoding !== IMAGE_ENCODING_DELTA) {
      const hash = createHash('sha256').update(data).digest('hex');
      const existingId = this.syncInlineHashToId.get(hash);
      if (existingId && this.writtenInlineIds.has(existingId)) {
        this.locations.set(ref.id, {
          assetId: existingId !== ref.id ? existingId : undefined,
          storage: 'inline',
          path: undefined,
        });
        return;
      }
      this.syncInlineHashToId.set(hash, assetId);
    }

    if (!this.writtenInlineIds.has(assetId)) {
      await fs.appendFile(
        this.reportPath,
        `${generateImageScriptTag(assetId, data, encoding)}\n`,
      );
      this.writtenInlineIds.add(assetId);
    }
    this.locations.set(ref.id, {
      assetId: assetId !== ref.id ? assetId : undefined,
      storage: 'inline',
      path: undefined,
    });
  }

  private isAlreadyCompressedInlineData(
    data: string,
    encoding?: string,
  ): boolean {
    return (
      encoding === IMAGE_ENCODING_DELTA ||
      data.startsWith('data:image/webp;') ||
      data.startsWith('data:image/avif;')
    );
  }

  async rewriteAsync(
    serialized: string,
    sourcePath: string,
    origins?: ReadonlyMap<string, string>,
  ): Promise<string> {
    const refs = this.collect(serialized);
    for (const ref of refs)
      if (ref.storage === 'file') {
        const absoluteFilePath = resolve(
          dirname(origins?.get(ref.id) ?? sourcePath),
          ref.path!,
        );
        if (await this.tryWritePreEncodedFileAsset(ref, absoluteFilePath)) {
          continue;
        }
        const bytes = await fs.readFile(absoluteFilePath);
        await this.write(
          ref,
          `data:${ref.mimeType};base64,${bytes.toString('base64')}`,
        );
      }
    for (const [source, images] of this.inlineSources(
      refs,
      sourcePath,
      origins,
    )) {
      const rawEntries = new Map<string, RawInlineImageEntry>();
      let sawDelta = false;
      for await (const { id, data, encoding } of streamInlineReportImagesAsync(
        source,
      )) {
        if (encoding === IMAGE_ENCODING_DELTA) sawDelta = true;
        rawEntries.set(id, { content: data, encoding });
        if (!sawDelta && images.has(id)) {
          const copyVerbatim =
            !this.external &&
            this.isAlreadyCompressedInlineData(data, encoding);
          for (const ref of images.get(id)!) {
            if (copyVerbatim) {
              await this.writeInlineVerbatimAsync(ref, data, encoding);
            } else {
              await this.write(ref, data);
            }
          }
          images.delete(id);
          if (!images.size) break;
        }
      }
      if (images.size > 0) {
        if (!this.external) {
          // Single-HTML -> single-HTML: preserve existing compressed keyframes and delta
          // chains verbatim without a second lossy encode pass or RGB decoding overhead.
          const ensureDeltaDependencyAsync = async (
            depId: string,
            seen = new Set<string>(),
          ): Promise<void> => {
            if (this.writtenInlineIds.has(depId) || seen.has(depId)) return;
            seen.add(depId);
            const entry = rawEntries.get(depId);
            if (!entry) {
              throw new Error(`Missing report image ${depId} in ${source}`);
            }
            if (entry.encoding === IMAGE_ENCODING_DELTA) {
              const payload = JSON.parse(entry.content) as DeltaImagePayload;
              await ensureDeltaDependencyAsync(payload.b, seen);
            }
            await fs.appendFile(
              this.reportPath,
              `${generateImageScriptTag(depId, entry.content, entry.encoding)}\n`,
            );
            this.writtenInlineIds.add(depId);
          };

          for (const [assetId, refList] of [...images.entries()]) {
            const entry = rawEntries.get(assetId);
            if (!entry) {
              throw new Error(`Missing report image ${assetId} in ${source}`);
            }
            if (entry.encoding === IMAGE_ENCODING_DELTA) {
              const payload = JSON.parse(entry.content) as DeltaImagePayload;
              await ensureDeltaDependencyAsync(payload.b);
              for (const ref of refList) {
                await this.writeInlineVerbatimAsync(
                  ref,
                  entry.content,
                  entry.encoding,
                );
              }
            } else if (
              this.isAlreadyCompressedInlineData(entry.content, entry.encoding)
            ) {
              for (const ref of refList) {
                await this.writeInlineVerbatimAsync(
                  ref,
                  entry.content,
                  entry.encoding,
                );
              }
            } else {
              for (const ref of refList) {
                await this.write(ref, entry.content);
              }
            }
            images.delete(assetId);
          }
        } else {
          // Directory/external export: decode delta chains with ref-counted RGB eviction
          // so large reports stay memory-bounded instead of retaining every RGB frame.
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

          for (const assetId of images.keys()) {
            if (!rawEntries.has(assetId)) {
              throw new Error(`Missing report image ${assetId} in ${source}`);
            }
            collectDeltaChain(assetId);
          }

          const remainingChildren = new Map<string, number>();
          for (const payload of parsedPayloads.values()) {
            remainingChildren.set(
              payload.b,
              (remainingChildren.get(payload.b) ?? 0) + 1,
            );
          }

          const decodeCache = new Map<
            string,
            { rgb: Buffer; w: number; h: number }
          >();
          const processed = new Set<string>();

          const exportAssetAsync = async (
            assetId: string,
            visiting = new Set<string>(),
          ): Promise<void> => {
            if (processed.has(assetId)) return;
            const payload = parsedPayloads.get(assetId);
            if (payload) {
              if (visiting.has(assetId)) {
                throw new Error(
                  `Circular delta image reference detected at "${assetId}"`,
                );
              }
              visiting.add(assetId);
              try {
                if (
                  parsedPayloads.has(payload.b) &&
                  !processed.has(payload.b)
                ) {
                  await exportAssetAsync(payload.b, visiting);
                }
                const resolvedDataUri = await decodeInlineImageEntryAsync(
                  assetId,
                  rawEntries,
                  decodeCache,
                );
                const refList = images.get(assetId);
                if (refList) {
                  for (const ref of refList) {
                    await this.write(ref, resolvedDataUri);
                  }
                  images.delete(assetId);
                }
                const left = (remainingChildren.get(payload.b) ?? 1) - 1;
                remainingChildren.set(payload.b, left);
                if (left <= 0) {
                  decodeCache.delete(payload.b);
                }
                if ((remainingChildren.get(assetId) ?? 0) <= 0) {
                  decodeCache.delete(assetId);
                }
                processed.add(assetId);
              } finally {
                visiting.delete(assetId);
              }
              return;
            }

            const entry = rawEntries.get(assetId)!;
            const refList = images.get(assetId);
            if (refList) {
              for (const ref of refList) {
                await this.write(ref, entry.content);
              }
              images.delete(assetId);
            }
            processed.add(assetId);
          };

          for (const assetId of [...images.keys()]) {
            await exportAssetAsync(assetId);
          }
          decodeCache.clear();
        }
      }
    }
    return this.rewrite(serialized);
  }

  clear(): void {
    this.inlineEncoder?.clear();
  }
}
