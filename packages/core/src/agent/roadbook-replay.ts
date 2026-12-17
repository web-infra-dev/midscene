import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { ModelRuntime } from '@/ai-model/models';
import { matchEcho } from '@/ai-model/workflows/replay/echo-match';
import { findAllMidsceneLocatorField } from '@/common';
import { setTimingFieldOnce } from '@/task-timing';
import type {
  DeviceAction,
  LocateResultElement,
  ReplayFallback,
} from '@/types';
import type { IModelConfig } from '@midscene/shared/env';
import { assert } from '@midscene/shared/utils';
import {
  type Roadbook,
  type RoadbookPoint,
  type RoadbookStep,
  assertRoadbookPoint,
  parseRoadbookHtml,
  validateRoadbookImages,
} from '../roadbook/schema';
import type { ReplayOptions } from './agent';
import type { ExecutionSession } from './execution-session';
import {
  buildReplayHandoffContext,
  canRecoverActionFailure,
} from './replay-handoff';
import type { TaskExecutor } from './tasks';
import { recordTaskUsage } from './usage-intent';

interface ReplayDependencies {
  actionSpace: DeviceAction[];
  taskExecutor: TaskExecutor;
  replayModel: IModelConfig;
  getPlanningModel: () => ModelRuntime;
  getLocateModel: () => ModelRuntime;
  getUserContext: () => string | undefined;
  getReplanningCycleLimit: (planning: ModelRuntime) => number;
}

export async function runRoadbookReplay(
  file: string,
  options: ReplayOptions,
  dependencies: ReplayDependencies,
): Promise<void> {
  options.abortSignal?.throwIfAborted();
  const roadbook = await loadRoadbook(file);
  options.abortSignal?.throwIfAborted();

  await executeReplaySteps(roadbook, options, dependencies);
}

export async function loadRoadbook(file: string): Promise<Roadbook> {
  if (typeof file !== 'string' || !file.trim()) {
    throw new Error('Replay requires a path to a roadbook HTML file');
  }
  const roadbook = parseRoadbookHtml(await readFile(resolve(file), 'utf8'));
  await validateRoadbookImages(roadbook);
  return roadbook;
}

function validateSteps(roadbook: Roadbook, actionSpace: DeviceAction[]) {
  return roadbook.steps.map((step) => {
    const action = actionSpace.find((a) => a.name === step.action.type);
    if (!action) return { step };
    const param = { ...step.action.param };
    const points = new Map<string, RoadbookPoint>();
    for (const field of findAllMidsceneLocatorField(action.paramSchema)) {
      if (!Object.hasOwn(param, field)) continue;
      const value = param[field];
      assertRoadbookPoint(
        value,
        roadbook.screenshots[step.before.screenshotRef],
        field,
      );
      points.set(field, value);
      param[field] = { prompt: step.desc };
    }
    action.paramSchema?.parse(param);
    return { step, points };
  });
}

async function executeReplaySteps(
  roadbook: Roadbook,
  {
    abortSignal,
    fallbackStrategy = 'path-first',
    maxFallbacks = Number.POSITIVE_INFINITY,
  }: ReplayOptions,
  {
    actionSpace,
    taskExecutor,
    replayModel,
    getPlanningModel,
    getLocateModel,
    getUserContext,
    getReplanningCycleLimit,
  }: ReplayDependencies,
) {
  const taskPrompt = roadbook.task.prompt;
  const steps = validateSteps(roadbook, actionSpace);
  const session = taskExecutor.createActionSession(
    taskPrompt,
    abortSignal,
    'Replay',
  );
  const tasks = session.getRunner().tasks;
  const pathFirst = fallbackStrategy === 'path-first';
  let fallbacks = 0;
  for (const [index, { step, points }] of steps.entries()) {
    abortSignal?.throwIfAborted();
    let fallback: ReplayFallback;
    try {
      const result = await prepareReplayStep(
        session,
        roadbook,
        step,
        points,
        replayModel,
        fallbackStrategy,
        abortSignal,
      );
      assert(result?.output, 'Missing Replay step result');
      await taskExecutor.runPlans(
        step.desc,
        [
          {
            type: step.action.type,
            param: {
              ...step.action.param,
              ...result.output.actions[0].param,
            },
            thought: step.desc,
          },
        ],
        getPlanningModel,
        getLocateModel,
        {
          session,
          abortSignal,
          resolvedLocators: true,
        },
      );
      continue;
    } catch (error) {
      abortSignal?.throwIfAborted();
      const failedTask = session.latestErrorTask();
      if (!failedTask) throw error;
      if (
        failedTask.type === 'Planning' &&
        failedTask.subType === 'Step' &&
        failedTask.param?.stepId === step.id &&
        failedTask.output?.miss
      ) {
        fallback = {
          stepId: step.id,
          reason: failedTask.output.miss,
          actionState: 'not executed',
        };
      } else if (canRecoverActionFailure(failedTask)) {
        fallback = {
          stepId: step.id,
          reason: 'ACTION_FAILED',
          actionState: 'execution unknown',
        };
      } else {
        throw error;
      }
      if (fallbacks >= maxFallbacks) {
        const message = `Replay fallback limit reached (${fallbacks}/${maxFallbacks}). Step ${step.id} requires another fallback (${fallback.reason}).`;
        return session.appendErrorPlan(message);
      }
    }

    const handoffContext = await buildReplayHandoffContext({
      roadbook,
      steps,
      index,
      tasks,
      actionSpace,
      fallback,
      pathFirst,
    });
    const planning = getPlanningModel();
    const locate = getLocateModel();
    const userContext = getUserContext();
    const cycleLimit = getReplanningCycleLimit(planning);
    abortSignal?.throwIfAborted();
    fallbacks++;
    await taskExecutor.action(
      pathFirst ? step.desc : taskPrompt,
      planning,
      locate,
      userContext,
      false,
      cycleLimit,
      'balance',
      undefined,
      undefined,
      abortSignal,
      { session, handoffContext, replayFallback: fallback },
    );
    // A final Plan can finish without dispatching any further actions.
    if (session.isInErrorState())
      throw new Error(
        session.latestErrorTask()?.errorMessage ?? 'AI handoff failed',
      );
    if (!pathFirst) return;
  }
}

/** One planning boundary per roadbook step, even when there are no targets. */
async function prepareReplayStep(
  session: ExecutionSession,
  roadbook: Roadbook,
  step: RoadbookStep,
  points: Map<string, RoadbookPoint> | undefined,
  replayModel: IModelConfig,
  fallbackStrategy: 'path-first' | 'goal-first',
  signal?: AbortSignal,
) {
  const reference = roadbook.screenshots[step.before.screenshotRef];
  const images = [
    {
      name: 'Roadbook',
      url: reference.dataUrl,
      width: reference.width,
      height: reference.height,
    },
  ];
  const runner = session.getRunner();
  runner.addReferenceImages(images);

  return session.appendAndRun({
    type: 'Planning',
    subType: 'Step',
    thought: step.desc,
    param: {
      stepId: step.id,
      totalSteps: roadbook.steps.length,
      fallbackStrategy,
      images,
      userInstructionDisplay: step.desc,
      action: step.action.type,
    },
    executor: async ({ task, uiContext }) => {
      assert(uiContext, 'Replay requires a current screenshot');
      if (!points) {
        task.output = { log: step.desc, calls: [], miss: 'UNSUPPORTED_ACTION' };
        throw new Error(
          `Replay step ${step.id}: device does not support ${step.action.type}`,
        );
      }
      // Match every target on the same frame. Collect results in schema order
      // so a fast miss cannot hide another call's usage or request error.
      if (points.size > 1) task.expectedUsageCount = points.size;
      if (points.size) setTimingFieldOnce(task.timing, 'callAiStart');
      const results = await Promise.allSettled(
        Array.from(points, async ([field, [x, y]]) => {
          const referencePoint = { x, y };
          const response = await matchEcho(
            replayModel,
            reference.dataUrl,
            uiContext.screenshot.base64,
            referencePoint,
            { executionId: runner.id, signal },
          );
          return {
            field,
            model: replayModel.modelName,
            referencePoint,
            response,
          };
        }),
      );
      if (points.size) setTimingFieldOnce(task.timing, 'callAiEnd');

      const calls = results.flatMap((result) =>
        result.status === 'fulfilled' ? [result.value] : [],
      );
      for (const { field, response } of calls) {
        recordTaskUsage(task, response.usage, 'replay', field);
      }
      signal?.throwIfAborted();
      const failure = results.find((result) => result.status === 'rejected');
      if (failure) {
        task.output = { log: step.desc, calls };
        throw failure.reason;
      }
      const miss = calls.find(({ response }) => response.status !== 'MATCH');
      if (miss) {
        task.output = { log: step.desc, calls, miss: miss.response.status };
        throw new Error(
          `Replay step ${step.id}: Echo returned ${miss.response.status} for ${miss.field}`,
        );
      }

      const locations: Record<string, LocateResultElement> = {};
      for (const { field, response } of calls) {
        const { x, y } = response.point;
        locations[field] = { center: [x, y], description: step.desc };
      }
      return {
        // The step matched even if the device later fails to execute its action.
        hitBy: { from: 'Replay', context: {} },
        output: {
          log: step.desc,
          calls,
          actions: [{ type: step.action.type, param: locations }],
        },
      };
    },
  });
}
