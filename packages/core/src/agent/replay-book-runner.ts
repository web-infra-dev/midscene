import path from 'node:path';
import type { ModelRuntime } from '@/ai-model/models';
import { _matchEcho } from '@/ai-model/workflows/replay/echo-match';
import { findAllMidsceneLocatorField } from '@/common';
import { type LoadedReplayBook, loadReplayBook } from '@/replay-book';
import { ScreenshotItem } from '@/screenshot-item';
import { setTimingFieldOnce } from '@/task-timing';
import type {
  AIUsageInfo,
  DeviceAction,
  LocateResultElement,
  ReplaySelfHealingInfo,
} from '@/types';
import { findEchoPointEntry, toEchoPointKey } from '@midscene/echo';
import type { IModelConfig } from '@midscene/shared/env';
import { assert } from '@midscene/shared/utils';
import type { ReplayOptions, ReplaySelfHealing } from './agent';
import type { ExecutionSession } from './execution-session';
import {
  type PreparedReplayStep,
  type ResolvedStepTarget,
  buildReplayHandoffContext,
  canRecoverActionFailure,
  synthesizeStepDescription,
} from './replay-handoff';
import type { TaskExecutor } from './tasks';
import { withUsageIntent } from './usage-intent';

export interface ReplayRunnerDependencies {
  actionSpace: DeviceAction[];
  taskExecutor: TaskExecutor;
  replayLocateModel: IModelConfig;
  onReplayUsage?: (usage: AIUsageInfo) => void;
  getPlanningModel: () => ModelRuntime;
  getLocateModel: () => ModelRuntime;
  getUserContext: () => string | undefined;
  getReplanningCycleLimit: (planning: ModelRuntime) => number;
}

function assertStepPoint(
  value: unknown,
  width: number,
  height: number,
  stepId: number,
  field: string,
): [number, number] {
  if (
    !Array.isArray(value) ||
    value.length !== 2 ||
    typeof value[0] !== 'number' ||
    typeof value[1] !== 'number' ||
    !Number.isFinite(value[0]) ||
    !Number.isFinite(value[1]) ||
    value[0] < 0 ||
    value[1] < 0 ||
    value[0] >= width ||
    value[1] >= height
  ) {
    throw new Error(
      `Invalid ReplayBook point at step ${stepId} (${field}): expected [x, y] inside before frame (${width}x${height})`,
    );
  }
  return [value[0], value[1]];
}

function prepareValidatedSteps(
  loaded: LoadedReplayBook,
  actionSpace: DeviceAction[],
): PreparedReplayStep[] {
  return loaded.book.steps.map((step, index) => {
    const stepId = index + 1;
    const beforeAbsPath = path.resolve(
      loaded.baseDir,
      step.frames.before.trim(),
    );
    const frame = loaded.frames.get(beforeAbsPath);
    assert(
      frame,
      `Missing loaded frame for step ${stepId}: ${step.frames.before}`,
    );

    const action = actionSpace.find((a) => a.name === step.action);
    if (!action) {
      return {
        stepId,
        step,
        frame,
        description: synthesizeStepDescription(step.action, step.param),
      };
    }

    const paramForValidation: Record<string, unknown> = { ...step.param };
    const targets = new Map<string, ResolvedStepTarget>();

    for (const field of findAllMidsceneLocatorField(action.paramSchema)) {
      if (!Object.hasOwn(paramForValidation, field)) continue;
      const recordedPoint = assertStepPoint(
        paramForValidation[field],
        frame.width,
        frame.height,
        stepId,
        field,
      );
      if (!frame.echo) {
        throw new Error(
          `Replay step ${stepId} (${step.action}.${field}) requires Echo annotations for "${step.frames.before}" in ReplayBook echo`,
        );
      }
      const entry = findEchoPointEntry(frame.echo, recordedPoint);
      if (!entry) {
        throw new Error(
          `Replay step ${stepId} (${step.action}.${field}): missing precompiled point "${toEchoPointKey(recordedPoint)}" for "${step.frames.before}" in ReplayBook echo`,
        );
      }
      const desc = entry.desc ?? entry.query.control_type;
      targets.set(field, { recordedPoint, target: { ...entry, desc } });
      paramForValidation[field] = { prompt: desc };
    }

    action.paramSchema?.parse(paramForValidation);

    return {
      stepId,
      step,
      frame,
      targets,
      description: synthesizeStepDescription(step.action, step.param, targets),
    };
  });
}

function mergeTaskUsages(usages: AIUsageInfo[]): AIUsageInfo | undefined {
  if (usages.length === 0) return undefined;
  if (usages.length === 1) return usages[0];
  const first = usages[0];
  const sumField = (
    key:
      | 'prompt_tokens'
      | 'completion_tokens'
      | 'total_tokens'
      | 'cached_input'
      | 'time_cost',
  ) => {
    let hasValue = false;
    let total = 0;
    for (const u of usages) {
      const val = u[key];
      if (typeof val === 'number' && Number.isFinite(val)) {
        hasValue = true;
        total += val;
      }
    }
    return hasValue ? total : undefined;
  };
  return {
    ...first,
    prompt_tokens: sumField('prompt_tokens'),
    completion_tokens: sumField('completion_tokens'),
    total_tokens: sumField('total_tokens'),
    cached_input: sumField('cached_input'),
    time_cost: sumField('time_cost'),
  };
}

export async function runReplayBook(
  replayBookPath: string,
  options: ReplayOptions,
  dependencies: ReplayRunnerDependencies,
): Promise<void> {
  options.abortSignal?.throwIfAborted();
  const loaded = await loadReplayBook(replayBookPath);
  options.abortSignal?.throwIfAborted();

  await executeReplaySteps(loaded, options, dependencies);
}

async function executeReplaySteps(
  loaded: LoadedReplayBook,
  {
    abortSignal,
    selfHealing = 'step',
    selfHealingLimit = Number.POSITIVE_INFINITY,
  }: ReplayOptions,
  {
    actionSpace,
    taskExecutor,
    replayLocateModel,
    onReplayUsage,
    getPlanningModel,
    getLocateModel,
    getUserContext,
    getReplanningCycleLimit,
  }: ReplayRunnerDependencies,
): Promise<void> {
  const { book } = loaded;
  const steps = prepareValidatedSteps(loaded, actionSpace);
  const session = taskExecutor.createActionSession(
    book.title,
    abortSignal,
    'Replay',
  );
  const tasks = session.getRunner().tasks;
  const healStepOnly = selfHealing === 'step';
  let selfHealings = 0;

  for (const [index, prepared] of steps.entries()) {
    abortSignal?.throwIfAborted();
    let selfHealingInfo: ReplaySelfHealingInfo;
    try {
      const result = await prepareReplayStep(
        session,
        steps.length,
        prepared,
        replayLocateModel,
        selfHealing,
        onReplayUsage,
        abortSignal,
      );
      assert(result?.output, 'Missing Replay step result');
      await taskExecutor.runPlans(
        prepared.description,
        [
          {
            type: prepared.step.action,
            param: {
              ...prepared.step.param,
              ...result.output.actions[0].param,
            },
            thought: prepared.description,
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
        failedTask.param?.stepId === prepared.stepId &&
        failedTask.output?.miss
      ) {
        selfHealingInfo = {
          stepId: prepared.stepId,
          reason: failedTask.output.miss,
          actionState: 'not executed',
        };
      } else if (canRecoverActionFailure(failedTask)) {
        selfHealingInfo = {
          stepId: prepared.stepId,
          reason: 'ACTION_FAILED',
          actionState: 'execution unknown',
        };
      } else {
        throw error;
      }
      if (selfHealing === false) {
        throw error;
      }
      if (selfHealings >= selfHealingLimit) {
        const message = `Replay self-healing limit reached (${selfHealings}/${selfHealingLimit}). Step ${prepared.stepId} requires another self-healing (${selfHealingInfo.reason}).`;
        await session.appendErrorPlan(message);
        return;
      }
    }

    const handoffContext = await buildReplayHandoffContext({
      book,
      steps,
      index,
      tasks,
      actionSpace,
      selfHealing: selfHealingInfo,
      healStepOnly,
    });
    const planning = getPlanningModel();
    const locate = getLocateModel();
    const userContext = getUserContext();
    const cycleLimit = getReplanningCycleLimit(planning);
    abortSignal?.throwIfAborted();
    selfHealings++;
    await taskExecutor.action(
      healStepOnly ? prepared.description : book.instruction,
      planning,
      locate,
      userContext,
      false,
      cycleLimit,
      'balance',
      undefined,
      undefined,
      abortSignal,
      { session, handoffContext, replaySelfHealing: selfHealingInfo },
    );
    if (session.isInErrorState()) {
      throw new Error(
        session.latestErrorTask()?.errorMessage ?? 'AI handoff failed',
      );
    }
    if (!healStepOnly) return;
  }
}

/** One planning boundary per ReplayBook step, even when there are no targets. */
async function prepareReplayStep(
  session: ExecutionSession,
  totalSteps: number,
  prepared: PreparedReplayStep,
  replayLocateModel: IModelConfig,
  selfHealing: ReplaySelfHealing,
  onReplayUsage?: (usage: AIUsageInfo) => void,
  signal?: AbortSignal,
) {
  const { stepId, step, frame, targets, description } = prepared;
  const images = [
    {
      name: 'ReplayBook',
      url: frame.dataUrl,
      width: frame.width,
      height: frame.height,
    },
  ];
  const runner = session.getRunner();
  runner.addReferenceImages(images);

  return session.appendAndRun({
    type: 'Planning',
    subType: 'Step',
    thought: description,
    param: {
      stepId,
      totalSteps,
      selfHealing,
      images,
      userInstructionDisplay: description,
      action: step.action,
    },
    executor: async ({ task, uiContext }) => {
      assert(uiContext, 'Replay requires a current screenshot');
      const currentSize = uiContext.shotSize;
      assert(
        currentSize &&
          Number.isFinite(currentSize.width) &&
          Number.isFinite(currentSize.height) &&
          currentSize.width > 0 &&
          currentSize.height > 0,
        'Replay requires valid current screenshot dimensions',
      );
      if (!targets) {
        task.output = {
          log: description,
          calls: [],
          miss: 'UNSUPPORTED_ACTION',
        };
        throw new Error(
          `Replay step ${stepId}: device does not support ${step.action}`,
        );
      }

      const callUsages: AIUsageInfo[] = [];
      if (targets.size > 0) {
        setTimingFieldOnce(task.timing, 'callAiStart');
      }
      const results = await Promise.allSettled(
        Array.from(targets, async ([field, { recordedPoint, target }]) => {
          const referencePoint = {
            x: recordedPoint[0],
            y: recordedPoint[1],
          };
          const response = await _matchEcho(
            replayLocateModel,
            {
              reference_image: frame.dataUrl,
              current_image: await ScreenshotItem.loadBase64Async(
                uiContext.screenshot,
              ),
              query: target.query,
              references: target.references ?? [],
            },
            {
              executionId: runner.id,
              signal,
              currentImageSize: currentSize,
              onUsage: (rawAiUsage) => {
                const stamped = withUsageIntent(rawAiUsage, 'replay-locate');
                if (stamped) {
                  callUsages.push(stamped);
                  onReplayUsage?.(stamped);
                }
              },
            },
          );
          return {
            field,
            model: replayLocateModel.modelName,
            referencePoint,
            query: target.query,
            references: target.references ?? [],
            targetDesc: target.desc,
            response,
          };
        }),
      );
      if (targets.size > 0) {
        setTimingFieldOnce(task.timing, 'callAiEnd');
      }

      task.usage = mergeTaskUsages(callUsages);

      const calls = results.flatMap((result) =>
        result.status === 'fulfilled' ? [result.value] : [],
      );
      signal?.throwIfAborted();

      const failure = results.find((result) => result.status === 'rejected');
      if (failure) {
        task.output = { log: description, calls };
        throw failure.reason;
      }

      const notFound = calls.find(
        ({ response }) => response.status !== 'MATCH',
      );
      if (notFound) {
        task.output = {
          log: description,
          calls,
          miss: notFound.response.status,
        };
        throw new Error(
          `Replay step ${stepId}: Echo returned ${notFound.response.status} for ${notFound.field}`,
        );
      }

      const ambiguous = calls.find(
        ({ response }) => response.matches.length > 1,
      );
      if (ambiguous) {
        task.output = {
          log: description,
          calls,
          miss: 'AMBIGUOUS_MATCH',
        };
        throw new Error(
          `Replay step ${stepId}: Echo returned ${ambiguous.response.matches.length} ambiguous matches for ${ambiguous.field}`,
        );
      }

      const locations: Record<string, LocateResultElement> = {};
      for (const { field, targetDesc, response } of calls) {
        assert(response.point, `Missing Echo match point for ${field}`);
        if (
          !Number.isFinite(response.point.x) ||
          !Number.isFinite(response.point.y) ||
          response.point.x < 0 ||
          response.point.y < 0 ||
          response.point.x >= currentSize.width ||
          response.point.y >= currentSize.height
        ) {
          throw new Error(
            `Replay step ${stepId}: Echo match point (${response.point.x}, ${response.point.y}) for ${field} is outside current image bounds (${currentSize.width}x${currentSize.height})`,
          );
        }
        locations[field] = {
          center: [response.point.x, response.point.y],
          description: targetDesc,
        };
      }

      return {
        hitBy: { from: 'Replay', context: {} },
        output: {
          log: description,
          calls,
          actions: [{ type: step.action, param: locations }],
        },
      };
    },
  });
}
