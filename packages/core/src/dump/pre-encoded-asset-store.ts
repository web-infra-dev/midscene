import { readFile, rm } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import type { StoredImageRef } from './image-reference';
import { writeReportArtifactFile } from './report-artifact-store';
import type { EncodedInlineImage } from './report-image-codec';

export const ENCODED_ASSETS_DIR_NAME = 'encoded-assets';
const BY_FILE_DIR_NAME = 'by-file';

export interface StoredPreEncodedAsset {
  id: string;
  content: string;
  encoding?: 'delta';
  mimeType: StoredImageRef['mimeType'];
  baseId?: string;
}

function isEnoent(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ENOENT'
  );
}

/**
 * Sidecar persistence for pre-encoded WebP/AVIF keyframe and tile-delta payloads
 * produced alongside AI screenshots during a ReportSession. Allows final single-HTML
 * publication to emit the exact encoded assets without a second lossy encode pass.
 */
export class PreEncodedAssetStore {
  private readonly rootDir: string;
  private readonly persistedIds = new Set<string>();

  constructor(
    sessionDirectory: string,
    private readonly encoderId: string,
  ) {
    this.rootDir = join(sessionDirectory, ENCODED_ASSETS_DIR_NAME);
  }

  has(id: string): boolean {
    return this.persistedIds.has(id);
  }

  async saveForFile(
    filePath: string,
    preEncoded: EncodedInlineImage,
  ): Promise<void> {
    if (preEncoded.encoderId !== this.encoderId) return;
    if (preEncoded.baseId && !this.persistedIds.has(preEncoded.baseId)) return;
    if (preEncoded.reused && !this.persistedIds.has(preEncoded.id)) return;

    if (!preEncoded.reused && !this.persistedIds.has(preEncoded.id)) {
      const record: StoredPreEncodedAsset = {
        id: preEncoded.id,
        content: preEncoded.content,
        ...(preEncoded.encoding ? { encoding: preEncoded.encoding } : {}),
        mimeType: preEncoded.mimeType,
        ...(preEncoded.baseId ? { baseId: preEncoded.baseId } : {}),
      };
      await writeReportArtifactFile(
        join(this.rootDir, `${preEncoded.id}.json`),
        JSON.stringify(record),
      );
      this.persistedIds.add(preEncoded.id);
    }

    await writeReportArtifactFile(
      join(this.rootDir, BY_FILE_DIR_NAME, `${basename(filePath)}.json`),
      JSON.stringify({ assetId: preEncoded.id }),
    );
  }

  clear(): void {
    this.persistedIds.clear();
  }

  static async prune(sessionDirectory: string): Promise<void> {
    await rm(join(sessionDirectory, ENCODED_ASSETS_DIR_NAME), {
      recursive: true,
      force: true,
    });
  }
}

/**
 * Resolve any pre-encoded inline asset chain associated with a persisted
 * screenshot file (`<sessionDir>/screenshots/<hash>.<ext>`).
 * Returns assets in emission order (base frames before dependent deltas), or
 * `null` when no complete sidecar chain exists.
 */
export async function loadPreEncodedAssetChain(
  absoluteScreenshotPath: string,
  alreadyWrittenIds: ReadonlySet<string>,
): Promise<{
  assetId: string;
  leafMimeType: StoredImageRef['mimeType'];
  toEmit: StoredPreEncodedAsset[];
} | null> {
  const encodedRoot = resolve(
    dirname(absoluteScreenshotPath),
    '..',
    ENCODED_ASSETS_DIR_NAME,
  );
  const pointerPath = join(
    encodedRoot,
    BY_FILE_DIR_NAME,
    `${basename(absoluteScreenshotPath)}.json`,
  );

  let pointerRaw: string;
  try {
    pointerRaw = await readFile(pointerPath, 'utf-8');
  } catch (error) {
    if (isEnoent(error)) return null;
    throw error;
  }

  let assetId: string | undefined;
  try {
    const parsed = JSON.parse(pointerRaw) as { assetId?: unknown };
    assetId = typeof parsed?.assetId === 'string' ? parsed.assetId : undefined;
  } catch {
    return null;
  }
  if (!assetId) return null;

  const loadAsset = async (
    id: string,
  ): Promise<StoredPreEncodedAsset | null> => {
    try {
      const raw = await readFile(join(encodedRoot, `${id}.json`), 'utf-8');
      const parsed = JSON.parse(raw) as Partial<StoredPreEncodedAsset>;
      if (
        !parsed ||
        typeof parsed.id !== 'string' ||
        typeof parsed.content !== 'string' ||
        typeof parsed.mimeType !== 'string'
      ) {
        return null;
      }
      return parsed as StoredPreEncodedAsset;
    } catch (error) {
      if (isEnoent(error) || error instanceof SyntaxError) return null;
      throw error;
    }
  };

  const reverseChain: StoredPreEncodedAsset[] = [];
  const seen = new Set<string>();
  let currentId: string | undefined = assetId;
  while (currentId) {
    if (alreadyWrittenIds.has(currentId)) break;
    if (seen.has(currentId)) return null;
    seen.add(currentId);
    const asset = await loadAsset(currentId);
    if (!asset) return null;
    reverseChain.push(asset);
    currentId = asset.baseId;
  }

  const leafAsset = reverseChain[0] ?? (await loadAsset(assetId));
  if (!leafAsset) return null;

  return {
    assetId,
    leafMimeType: leafAsset.mimeType,
    toEmit: reverseChain.reverse(),
  };
}
