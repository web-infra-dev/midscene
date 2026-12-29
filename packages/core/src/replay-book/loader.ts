import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { imageInfoOfBase64 } from '@midscene/shared/img';
import { type EchoSidecar, parseEchoSidecarYaml } from './echo-sidecar';
import {
  type ReplayBook,
  deriveEchoSidecarPath,
  getImageMimeType,
  parseReplayBookYaml,
} from './schema';

export interface LoadedReplayFrame {
  relativePath: string;
  filePath: string;
  echoSidecarPath: string;
  width: number;
  height: number;
  dataUrl: string;
  echoSidecar?: EchoSidecar;
}

export interface LoadedReplayBook {
  filePath: string;
  baseDir: string;
  book: ReplayBook;
  /** Keyed by resolved absolute filePath of each `before` screenshot. */
  frames: Map<string, LoadedReplayFrame>;
}

function resolveContainedAssetPath(
  baseDir: string,
  relativeRef: string,
  label: string,
): string {
  const trimmed = relativeRef.trim();
  if (path.isAbsolute(trimmed)) {
    throw new Error(
      `Invalid ReplayBook ${label} path "${relativeRef}": expected a relative path inside the ReplayBook directory`,
    );
  }
  const resolved = path.resolve(baseDir, trimmed);
  const rel = path.relative(baseDir, resolved);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(
      `Invalid ReplayBook ${label} path "${relativeRef}": path must stay within "${baseDir}"`,
    );
  }
  getImageMimeType(resolved);
  return resolved;
}

async function assertFileExists(
  filePath: string,
  label: string,
): Promise<void> {
  try {
    const info = await stat(filePath);
    if (!info.isFile()) {
      throw new Error(`Expected a file at "${filePath}"`);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      throw new Error(`Missing ReplayBook ${label}: "${filePath}"`, {
        cause: error,
      });
    }
    throw error;
  }
}

async function loadEchoSidecarIfPresent(
  echoSidecarPath: string,
  width: number,
  height: number,
): Promise<EchoSidecar | undefined> {
  let content: string;
  try {
    content = await readFile(echoSidecarPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return undefined;
    }
    throw error;
  }
  try {
    const sidecar = parseEchoSidecarYaml(content);
    for (const [key, entry] of Object.entries(sidecar.points)) {
      const [x, y] = key.split(',').map(Number);
      if (x >= width || y >= height) {
        throw new Error(
          `Point "${key}" is outside image bounds (${width}x${height})`,
        );
      }
      for (const { bbox } of [entry.query, ...(entry.references ?? [])]) {
        if (bbox.x >= width || bbox.y >= height) {
          throw new Error(
            `BBox origin for "${key}" is outside image bounds (${width}x${height})`,
          );
        }
      }
    }
    return sidecar;
  } catch (error) {
    throw new Error(
      `Invalid Echo sidecar "${echoSidecarPath}": ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}

async function loadBeforeFrame(
  relativePath: string,
  filePath: string,
): Promise<LoadedReplayFrame> {
  let buffer: Buffer;
  try {
    buffer = await readFile(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      throw new Error(`Missing ReplayBook before screenshot: "${filePath}"`, {
        cause: error,
      });
    }
    throw error;
  }

  const mime = getImageMimeType(filePath);
  const dataUrl = `data:${mime};base64,${buffer.toString('base64')}`;
  const { width, height } = await imageInfoOfBase64(dataUrl);
  const echoSidecarPath = deriveEchoSidecarPath(filePath);
  const echoSidecar = await loadEchoSidecarIfPresent(
    echoSidecarPath,
    width,
    height,
  );

  return {
    relativePath,
    filePath,
    echoSidecarPath,
    width,
    height,
    dataUrl,
    echoSidecar,
  };
}

export async function loadReplayBook(
  replayBookPath: string,
): Promise<LoadedReplayBook> {
  if (typeof replayBookPath !== 'string' || !replayBookPath.trim()) {
    throw new Error('Replay requires a path to a .replay.yaml file');
  }
  const filePath = path.resolve(replayBookPath);
  const baseDir = path.dirname(filePath);

  let yamlText: string;
  try {
    yamlText = await readFile(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      throw new Error(`ReplayBook file not found: "${filePath}"`, {
        cause: error,
      });
    }
    throw error;
  }

  const book = parseReplayBookYaml(yamlText);
  const frames = new Map<string, LoadedReplayFrame>();
  const checkedAfterPaths = new Set<string>();

  for (const [index, step] of book.steps.entries()) {
    const stepNum = index + 1;
    const beforePath = resolveContainedAssetPath(
      baseDir,
      step.before,
      `step ${stepNum} before`,
    );
    const afterPath = resolveContainedAssetPath(
      baseDir,
      step.after,
      `step ${stepNum} after`,
    );

    if (!frames.has(beforePath)) {
      frames.set(beforePath, await loadBeforeFrame(step.before, beforePath));
    }
    if (!checkedAfterPaths.has(afterPath) && !frames.has(afterPath)) {
      await assertFileExists(afterPath, `step ${stepNum} after screenshot`);
      checkedAfterPaths.add(afterPath);
    }
  }

  return {
    filePath,
    baseDir,
    book,
    frames,
  };
}
