import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  type LoadedReplayBook,
  type ReplayBookStep,
  loadReplayBook,
} from '@midscene/core';
import { imageInfoOfBase64 } from '@midscene/shared/img';
import { Hono } from 'hono';
import yaml from 'js-yaml';
import type {
  ReplayViewerBox,
  ReplayViewerData,
  ReplayViewerEcho,
  ReplayViewerPoint,
  ReplayViewerStep,
} from './types';

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};

const ACTION_VERB_MAP: Record<string, string> = {
  tap: 'Tap',
  click: 'Click',
  doubleclick: 'Double click',
  rightclick: 'Right click',
  longpress: 'Long press',
  hover: 'Hover',
  input: 'Input',
  clearinput: 'Clear',
  keyboardpress: 'Press',
  scroll: 'Scroll',
  draganddrop: 'Drag',
  swipe: 'Swipe',
  sleep: 'Sleep',
};

interface ResolvedAsset {
  id: string;
  filePath: string;
  mimeType: string;
  width: number;
  height: number;
}

export interface LoadedReplayViewerBundle {
  data: ReplayViewerData;
  assets: Map<string, ResolvedAsset>;
}

function getMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_BY_EXT[ext] ?? 'application/octet-stream';
}

function assetIdForPath(absPath: string): string {
  const hash = createHash('sha256').update(absPath).digest('hex').slice(0, 12);
  const ext = path.extname(absPath).toLowerCase() || '.png';
  return `${hash}${ext}`;
}

function extractPointTuple(value: unknown): [number, number] | undefined {
  if (
    Array.isArray(value) &&
    value.length === 2 &&
    typeof value[0] === 'number' &&
    typeof value[1] === 'number' &&
    Number.isFinite(value[0]) &&
    Number.isFinite(value[1])
  ) {
    return [value[0], value[1]];
  }
  return undefined;
}

function toViewerPoint(
  tuple: [number, number],
  width: number,
  height: number,
  label?: string,
): ReplayViewerPoint {
  const [x, y] = tuple;
  return {
    x,
    y,
    left: width > 0 ? (x / width) * 100 : 0,
    top: height > 0 ? (y / height) * 100 : 0,
    ...(label ? { label } : {}),
  };
}

function toViewerBox(
  bbox: { x: number; y: number; width: number; height: number },
  imageWidth: number,
  imageHeight: number,
  options: { label?: string; controlType?: string; dashed?: boolean } = {},
): ReplayViewerBox {
  const left = imageWidth > 0 ? (bbox.x / imageWidth) * 100 : 0;
  const top = imageHeight > 0 ? (bbox.y / imageHeight) * 100 : 0;
  const width = imageWidth > 0 ? (bbox.width / imageWidth) * 100 : 0;
  const height = imageHeight > 0 ? (bbox.height / imageHeight) * 100 : 0;
  return {
    left,
    top,
    width,
    height,
    pixelBbox: bbox,
    nearTop: top < 12,
    ...(options.label ? { label: options.label } : {}),
    ...(options.controlType ? { controlType: options.controlType } : {}),
    ...(options.dashed ? { dashed: true } : {}),
  };
}

function formatParamValue(value: unknown): string {
  if (typeof value === 'string') {
    const clipped = value.length > 42 ? `${value.slice(0, 42)}…` : value;
    return JSON.stringify(clipped);
  }
  const tuple = extractPointTuple(value);
  if (tuple) {
    return `(${tuple[0]}, ${tuple[1]})`;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return JSON.stringify(value);
}

function buildParamSummary(step: ReplayBookStep): string {
  if (!step.param || Object.keys(step.param).length === 0) {
    return step.action;
  }
  const parts = Object.entries(step.param)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${k}: ${formatParamValue(v)}`);
  return parts.length > 0 ? parts.join(' · ') : step.action;
}

function getVerbLabel(action: string): string {
  const normalized = action.replace(/[\s_-]/g, '').toLowerCase();
  return ACTION_VERB_MAP[normalized] ?? action;
}

function extractActionDetail(step: ReplayBookStep): string | undefined {
  const param = step.param;
  if (!param) return undefined;
  if (typeof param.value === 'string' && param.value.trim()) {
    const clipped =
      param.value.length > 36 ? `${param.value.slice(0, 36)}…` : param.value;
    return `"${clipped}"`;
  }
  if (typeof param.keyName === 'string' && param.keyName.trim()) {
    return param.keyName.trim();
  }
  if (typeof param.direction === 'string' && param.direction.trim()) {
    const dist =
      typeof param.distance === 'number' ? ` ${param.distance}px` : '';
    return `${param.direction}${dist}`;
  }
  if (typeof param.timeMs === 'number') {
    return `${param.timeMs}ms`;
  }
  return undefined;
}

function buildStepNarrative(
  step: ReplayBookStep,
  echoDesc?: string,
): {
  verbLabel: string;
  targetLabel: string;
  actionDetail?: string;
  title: string;
} {
  const verbLabel = getVerbLabel(step.action);
  const actionDetail = extractActionDetail(step);
  const rawDesc = step.desc?.trim() || echoDesc?.trim();

  if (rawDesc) {
    const title = actionDetail
      ? `${verbLabel} ${actionDetail} · ${rawDesc}`
      : `${verbLabel} ${rawDesc}`;
    return {
      verbLabel,
      targetLabel: rawDesc,
      ...(actionDetail ? { actionDetail } : {}),
      title,
    };
  }

  const locate =
    extractPointTuple(step.param?.locate) ??
    extractPointTuple(step.param?.startLocate);
  const fallbackTarget = locate ? `(${locate[0]}, ${locate[1]})` : step.action;
  const title = actionDetail
    ? `${verbLabel} ${actionDetail}`
    : `${verbLabel} ${fallbackTarget}`;

  return {
    verbLabel,
    targetLabel: fallbackTarget,
    ...(actionDetail ? { actionDetail } : {}),
    title,
  };
}

function dumpYamlLines(value: unknown): string[] {
  return yaml
    .dump(value, {
      indent: 2,
      lineWidth: 100,
      noCompatMode: true,
      noRefs: true,
    })
    .trimEnd()
    .split('\n');
}

function formatServeCommand(filePath: string, cwd: string): string {
  const rel = path.relative(cwd, filePath);
  const displayPath =
    rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : filePath;
  const quoted = /\s/.test(displayPath) ? `"${displayPath}"` : displayPath;
  return `midscene replay serve ${quoted}`;
}

async function resolveFrameAsset(
  loaded: LoadedReplayBook,
  absPath: string,
  assets: Map<string, ResolvedAsset>,
): Promise<ResolvedAsset> {
  const id = assetIdForPath(absPath);
  const existing = assets.get(id);
  if (existing) return existing;

  const preloaded = loaded.frames.get(absPath);
  if (preloaded) {
    const asset: ResolvedAsset = {
      id,
      filePath: absPath,
      mimeType: getMimeType(absPath),
      width: preloaded.width,
      height: preloaded.height,
    };
    assets.set(id, asset);
    return asset;
  }

  const buffer = await readFile(absPath);
  const mimeType = getMimeType(absPath);
  const dataUrl = `data:${mimeType};base64,${buffer.toString('base64')}`;
  const { width, height } = await imageInfoOfBase64(dataUrl);
  const asset: ResolvedAsset = {
    id,
    filePath: absPath,
    mimeType,
    width,
    height,
  };
  assets.set(id, asset);
  return asset;
}

export async function loadReplayViewerBundle(
  replayBookPath: string,
  options: { cwd?: string; frameBaseUrl?: string } = {},
): Promise<LoadedReplayViewerBundle> {
  const loaded = await loadReplayBook(replayBookPath);
  const rawYaml = await readFile(loaded.filePath, 'utf8');
  const frameBaseUrl = (options.frameBaseUrl ?? '/frames').replace(/\/$/, '');
  const assets = new Map<string, ResolvedAsset>();

  const headerYamlLines = dumpYamlLines({
    schemaVersion: loaded.book.schemaVersion,
    title: loaded.book.title,
    instruction: loaded.book.instruction,
  });

  const steps: ReplayViewerStep[] = [];
  for (const [idx, step] of loaded.book.steps.entries()) {
    const index = idx + 1;
    const beforeAbs = path.resolve(loaded.baseDir, step.frames.before.trim());
    const afterAbs = path.resolve(loaded.baseDir, step.frames.after.trim());
    const beforeAsset = await resolveFrameAsset(loaded, beforeAbs, assets);
    const afterAsset = await resolveFrameAsset(loaded, afterAbs, assets);

    const beforeLoaded = loaded.frames.get(beforeAbs);
    const primaryTuple =
      extractPointTuple(step.param?.locate) ??
      extractPointTuple(step.param?.startLocate);
    const endTuple = extractPointTuple(step.param?.endLocate);

    const locatePoint = primaryTuple
      ? toViewerPoint(
          primaryTuple,
          beforeAsset.width,
          beforeAsset.height,
          `${getVerbLabel(step.action)}`,
        )
      : undefined;

    const extraPoints = endTuple
      ? [toViewerPoint(endTuple, beforeAsset.width, beforeAsset.height, 'end')]
      : undefined;

    let echo: ReplayViewerEcho | undefined;
    let matchedEchoEntry: unknown;
    if (primaryTuple && beforeLoaded?.echo) {
      const pointKey: `${number},${number}` = `${primaryTuple[0]},${primaryTuple[1]}`;
      const annotation = beforeLoaded.echo.points[pointKey];
      if (annotation) {
        matchedEchoEntry = { [pointKey]: annotation };
        echo = {
          pointKey,
          ...(annotation.desc ? { desc: annotation.desc } : {}),
          controlType: annotation.query.control_type,
          queryBox: toViewerBox(
            annotation.query.bbox,
            beforeAsset.width,
            beforeAsset.height,
            {
              label: `query · ${annotation.query.control_type}`,
              controlType: annotation.query.control_type,
            },
          ),
          references: (annotation.references ?? []).map((ref) => ({
            controlType: ref.control_type,
            targetIs: ref.target_is,
            box: toViewerBox(ref.bbox, beforeAsset.width, beforeAsset.height, {
              label:
                ref.target_is.length > 0
                  ? `reference · ${ref.target_is.join(', ')}`
                  : `reference · ${ref.control_type}`,
              controlType: ref.control_type,
              dashed: true,
            }),
          })),
        };
      }
    }

    const narrative = buildStepNarrative(step, echo?.desc);

    const yamlLines = dumpYamlLines([step]);
    if (matchedEchoEntry) {
      yamlLines.push(
        '',
        `# echo["${step.frames.before}"]`,
        ...dumpYamlLines(matchedEchoEntry),
      );
    }

    steps.push({
      index,
      action: step.action,
      verbLabel: narrative.verbLabel,
      targetLabel: narrative.targetLabel,
      ...(narrative.actionDetail
        ? { actionDetail: narrative.actionDetail }
        : {}),
      title: narrative.title,
      ...(step.desc ? { desc: step.desc } : {}),
      ...(step.param ? { param: step.param } : {}),
      paramSummary: buildParamSummary(step),
      beforeFrame: {
        relativePath: step.frames.before,
        url: `${frameBaseUrl}/${encodeURIComponent(beforeAsset.id)}`,
        width: beforeAsset.width,
        height: beforeAsset.height,
      },
      afterFrame: {
        relativePath: step.frames.after,
        url: `${frameBaseUrl}/${encodeURIComponent(afterAsset.id)}`,
        width: afterAsset.width,
        height: afterAsset.height,
      },
      ...(locatePoint ? { locatePoint } : {}),
      ...(extraPoints ? { extraPoints } : {}),
      ...(echo ? { echo } : {}),
      yamlLines,
    });
  }

  return {
    data: {
      fileName: path.basename(loaded.filePath),
      filePath: loaded.filePath,
      schemaVersion: loaded.book.schemaVersion,
      title: loaded.book.title,
      instruction: loaded.book.instruction,
      serveCommand: formatServeCommand(
        loaded.filePath,
        options.cwd ?? process.cwd(),
      ),
      rawYaml,
      headerYamlLines,
      steps,
    },
    assets,
  };
}

export async function renderReplayViewerHtml(
  data: ReplayViewerData,
  templatePath?: URL,
): Promise<string> {
  const template = await readFile(
    templatePath ?? new URL('./ui-template.html', import.meta.url),
    'utf8',
  );
  const placeholder = '"__MIDSCENE_REPLAY_DATA__"';
  if (template.split(placeholder).length !== 2) {
    throw new Error(
      'Replay viewer UI template must contain exactly one data placeholder',
    );
  }
  const serialized = JSON.stringify(data).replace(
    /[<>&\u2028\u2029]/g,
    (character) =>
      ({
        '<': '\\u003c',
        '>': '\\u003e',
        '&': '\\u0026',
        '\u2028': '\\u2028',
        '\u2029': '\\u2029',
      })[character] as string,
  );
  return template.replace(placeholder, () => serialized);
}

export function createReplayViewerApp(
  replayBookPath: string,
  options: { cwd?: string; templatePath?: URL } = {},
): Hono {
  const app = new Hono();
  let latestAssets = new Map<string, ResolvedAsset>();

  app.get('/frames/:id', async (context) => {
    context.header('Cache-Control', 'no-store');
    const id = context.req.param('id');
    let asset = latestAssets.get(id);
    if (!asset) {
      try {
        const bundle = await loadReplayViewerBundle(replayBookPath, {
          cwd: options.cwd,
        });
        latestAssets = bundle.assets;
        asset = latestAssets.get(id);
      } catch (error) {
        return context.text(
          `Unable to load ReplayBook frame: ${error instanceof Error ? error.message : String(error)}`,
          500,
        );
      }
    }
    if (!asset) {
      return context.notFound();
    }
    try {
      const bytes = await readFile(asset.filePath);
      context.header('Content-Type', asset.mimeType);
      return context.body(new Uint8Array(bytes));
    } catch (error) {
      return context.text(
        `Unable to read frame "${asset.filePath}": ${error instanceof Error ? error.message : String(error)}`,
        500,
      );
    }
  });

  app.get('/api/replay-book', async (context) => {
    context.header('Cache-Control', 'no-store');
    try {
      const bundle = await loadReplayViewerBundle(replayBookPath, {
        cwd: options.cwd,
      });
      latestAssets = bundle.assets;
      return context.json(bundle.data);
    } catch (error) {
      return context.json(
        { error: error instanceof Error ? error.message : String(error) },
        500,
      );
    }
  });

  app.get('*', async (context) => {
    context.header('Cache-Control', 'no-store');
    try {
      const bundle = await loadReplayViewerBundle(replayBookPath, {
        cwd: options.cwd,
      });
      latestAssets = bundle.assets;
      return context.html(
        await renderReplayViewerHtml(bundle.data, options.templatePath),
      );
    } catch (error) {
      return context.text(
        `Unable to load ReplayBook: ${error instanceof Error ? error.message : String(error)}`,
        500,
      );
    }
  });

  return app;
}
