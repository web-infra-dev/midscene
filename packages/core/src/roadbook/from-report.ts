import { readFile } from 'node:fs/promises';
import { imageInfoOfBase64 } from '@midscene/shared/img';
import { z } from 'zod';
import {
  type RecordedAction,
  generateStepDescriptions,
} from '../ai-model/workflows/roadbook-generation';
import { readReportActionDump } from '../dump/report-artifact-reader';
import {
  normalizeScreenshotRef,
  resolveImageSource,
} from '../dump/screenshot-store';
import { deriveTaskStatus } from '../dump/task-status';
import type { ExecutionTask } from '../types';
import { getRoadbookHtmlTemplate, renderRoadbookHtml } from './html';
import {
  type Roadbook,
  type RoadbookSnapshot,
  assertRoadbookPoint,
} from './schema';

function isPlan(task: ExecutionTask) {
  return task.type === 'Planning' && task.subType === 'Plan';
}

function description(value: unknown) {
  return typeof value === 'string' ? value.trim() || undefined : undefined;
}

/** Experimental report export. Only the selected Act's actual actions become steps. */
export async function reportFileToRoadbook(
  reportPath: string,
  executionId?: string,
): Promise<string> {
  const dump = await readReportActionDump(reportPath);
  const candidates = dump.executions.filter(
    ({ tasks }) =>
      tasks.some(isPlan) &&
      !tasks.some((t) => t.type === 'Planning' && t.subType === 'Step'),
  );
  const matches =
    executionId === undefined
      ? candidates
      : candidates.filter((e) => e.id === executionId);
  if (matches.length !== 1) {
    throw new Error(
      `Select one aiAct execution by ID. Available IDs: ${candidates.map((e) => e.id).join(', ') || 'none'}`,
    );
  }
  const { tasks } = matches[0];
  const prompt = tasks.find(isPlan)?.param?.userInstruction;
  if (typeof prompt !== 'string' || !prompt.trim())
    throw new Error('Missing original aiAct instruction');
  const story: Roadbook = {
    schemaVersion: 1,
    meta: {
      title: prompt,
      createdAt: new Date().toISOString(),
      platform: dump.deviceType,
    },
    task: { prompt },
    steps: [],
    screenshots: {},
  };
  const imageIds = new Map<string, string>();
  async function snapshot(
    value: unknown,
    phase: string,
  ): Promise<RoadbookSnapshot> {
    const ref = normalizeScreenshotRef(value);
    if (!ref) throw new Error(`Missing ${phase} screenshot`);
    const source = resolveImageSource(ref, { reportPath });
    const dataUrl =
      source.type === 'data-uri'
        ? source.dataUri
        : `data:${source.mimeType};base64,${(await readFile(source.filePath)).toString('base64')}`;
    let screenshotRef = imageIds.get(dataUrl);
    if (!screenshotRef) {
      const { width, height } = await imageInfoOfBase64(dataUrl);
      screenshotRef = `shot-${imageIds.size + 1}`;
      imageIds.set(dataUrl, screenshotRef);
      story.screenshots[screenshotRef] = { width, height, dataUrl };
    }
    return { screenshotRef, capturedAt: ref.capturedAt };
  }

  const records: {
    action: RecordedAction;
    before: RoadbookSnapshot;
    after: RoadbookSnapshot;
  }[] = [];
  let planLog: string | undefined;
  for (const task of tasks) {
    const id = records.length + 1;
    const type = task.subType;
    if (deriveTaskStatus(task) !== 'passed')
      throw new Error(`Cannot export step ${id}: ${type} did not succeed`);
    if (isPlan(task)) {
      planLog =
        task.output?.actions?.length === 1
          ? description(task.output.log)
          : undefined;
    }
    if (task.type !== 'Action Space' || type === 'Finished') continue;
    try {
      if (!type) throw new Error('Missing action type');
      if (
        task.param != null &&
        (typeof task.param !== 'object' || Array.isArray(task.param))
      )
        throw new Error('Invalid action parameters');
      const before = await snapshot(task.uiContext?.screenshot, 'before');
      const after = await snapshot(
        task.recorder?.find((r) => r.timing === 'after-calling')?.screenshot,
        'after',
      );
      const param = { ...task.param };
      const targets: Record<string, string> = {};
      if (!task.locateFields)
        throw new Error(
          'Missing action locator metadata. Regenerate the report before exporting a roadbook.',
        );
      for (const key of task.locateFields) {
        if (!Object.hasOwn(param, key)) continue;
        const point = param[key]?.center;
        assertRoadbookPoint(
          point,
          story.screenshots[before.screenshotRef],
          key,
        );
        const target = description(param[key].description);
        if (target) targets[key] = target;
        param[key] = point;
      }
      if (
        ['Scroll', 'Swipe', 'Pinch'].includes(type) &&
        param.distance != null
      ) {
        const ratio = task.uiContext?.shrunkShotToLogicalRatio;
        if (!ratio || ratio <= 0 || !Number.isFinite(param.distance))
          throw new Error('Invalid distance or screenshot ratio');
        param.distance /= ratio;
      }
      records.push({
        before,
        after,
        action: {
          id,
          type,
          param,
          log: description(task.thought) ?? planLog,
          targets,
        },
      });
      planLog = undefined;
    } catch (error) {
      throw new Error(
        `Cannot export step ${id} (${type}): ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  }
  if (tasks.filter(isPlan).at(-1)?.output?.shouldContinuePlanning === true)
    throw new Error('Cannot export incomplete aiAct execution');
  const actions = records.map((record) => record.action);
  if (!actions.length)
    throw new Error('No actions in selected aiAct execution');
  // Check the viewer before spending a model call on step descriptions.
  const template = getRoadbookHtmlTemplate();
  const generated = z
    .object({
      steps: z
        .array(
          z.object({
            id: z.number().int().positive(),
            desc: z.string().trim().min(1),
          }),
        )
        .length(actions.length),
    })
    .safeParse(await generateStepDescriptions(prompt, actions));
  if (!generated.success)
    throw new Error('Expected one non-empty description per roadbook step');
  const descriptions = new Map(
    generated.data.steps.map(({ id, desc }) => [id, desc]),
  );
  story.steps = records.map(
    ({ action: { id, type, param }, before, after }) => {
      const desc = descriptions.get(id);
      if (!desc) throw new Error(`Missing description for roadbook step ${id}`);
      return { id, desc, action: { type, param }, before, after };
    },
  );
  return renderRoadbookHtml(story, template);
}
