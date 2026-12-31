import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { type EchoFramePoints, parseEchoFrameObject } from '@midscene/echo';
import { imageInfoOfBase64 } from '@midscene/shared/img';
import {
  type ReplayBook,
  getImageMimeType,
  parseReplayBookYaml,
} from './schema';

export interface LoadedReplayFrame {
  relativePath: string;
  filePath: string;
  width: number;
  height: number;
  dataUrl: string;
  echo?: EchoFramePoints;
}

export interface LoadedReplayBook {
  filePath: string;
  baseDir: string;
  book: ReplayBook;
  /** Keyed by resolved absolute filePath of each `frames.before` image. */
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

async function loadImageFrame(
  relativePath: string,
  filePath: string,
  label: string,
  rawEchoEntry?: EchoFramePoints,
): Promise<LoadedReplayFrame> {
  let buffer: Buffer;
  try {
    buffer = await readFile(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      throw new Error(`Missing ReplayBook ${label}: "${filePath}"`, {
        cause: error,
      });
    }
    throw error;
  }

  const mime = getImageMimeType(filePath);
  const dataUrl = `data:${mime};base64,${buffer.toString('base64')}`;
  const { width, height } = await imageInfoOfBase64(dataUrl);

  let echo: EchoFramePoints | undefined;
  if (rawEchoEntry) {
    try {
      echo = parseEchoFrameObject(rawEchoEntry, { width, height });
    } catch (error) {
      throw new Error(
        `Invalid Echo annotation for "${relativePath}": ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  }

  return {
    relativePath,
    filePath,
    width,
    height,
    dataUrl,
    ...(echo ? { echo } : {}),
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
  const echoByAbsPath = new Map<
    string,
    { rawKey: string; entry: EchoFramePoints }
  >();
  for (const [rawKey, entry] of Object.entries(book.echo ?? {})) {
    const absPath = resolveContainedAssetPath(
      baseDir,
      rawKey,
      `echo["${rawKey}"]`,
    );
    const existing = echoByAbsPath.get(absPath);
    if (existing) {
      throw new Error(
        `Duplicate ReplayBook echo frame entry: "${existing.rawKey}" and "${rawKey}" resolve to the same image`,
      );
    }
    echoByAbsPath.set(absPath, { rawKey, entry });
  }

  const frames = new Map<string, LoadedReplayFrame>();
  const checkedAfterPaths = new Set<string>();

  for (const [index, step] of book.steps.entries()) {
    const stepNum = index + 1;
    const beforePath = resolveContainedAssetPath(
      baseDir,
      step.frames.before,
      `step ${stepNum} frames.before`,
    );
    const afterPath = resolveContainedAssetPath(
      baseDir,
      step.frames.after,
      `step ${stepNum} frames.after`,
    );

    if (!frames.has(beforePath)) {
      frames.set(
        beforePath,
        await loadImageFrame(
          step.frames.before,
          beforePath,
          'before frame',
          echoByAbsPath.get(beforePath)?.entry,
        ),
      );
    }
    if (!checkedAfterPaths.has(afterPath) && !frames.has(afterPath)) {
      await assertFileExists(afterPath, `step ${stepNum} after frame`);
      checkedAfterPaths.add(afterPath);
    }
  }

  for (const [absPath, { rawKey, entry }] of echoByAbsPath.entries()) {
    if (!frames.has(absPath)) {
      await loadImageFrame(rawKey, absPath, `echo frame "${rawKey}"`, entry);
    }
  }

  return {
    filePath,
    baseDir,
    book,
    frames,
  };
}
