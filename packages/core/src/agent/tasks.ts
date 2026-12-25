import { AIResponseParseError, ConversationHistory } from '@/ai-model';
import type { ModelRuntime } from '@/ai-model/models';
import {
  type PreparedUserPrompt,
  prepareReferenceImages,
  prepareUserPrompt,
} from '@/ai-model/shared/multimodal-prompt';
import { analyzeFailure } from '@/ai-model/workflows/insight/analyze-failure';
import { standardPlan } from '@/ai-model/workflows/planning';
import { scrollReviewFeedback } from '@/ai-model/workflows/planning/scroll-review';
import {
  type TMultimodalPrompt,
  type TUserPrompt,
  getReadableTimeString,
  userPromptToMultimodalPrompt,
  userPromptToString,
} from '@/common';
import { type AbstractInterface, defineActionSleep } from '@/device';
import type { DistanceUnit } from '@/distance-schema';
import type Service from '@/service';
import type {
  ExecutionReferenceImage,
  TaskRunner,
  TaskRunnerEvent,
} from '@/task-runner';
import { TaskExecutionError } from '@/task-runner';
import type {
  AiActEffort,
  AiActProgressData,
  AiActProgressPhase,
  DetailedLocateParam,
  DeviceAction,
  ExecutionRecorderItem,
  ExecutionTask,
  ExecutionTaskApply,
  ExecutionTaskInsightQueryApply,
  ExecutionTaskPlanningApply,
  ExecutionTaskProgressOptions,
  MidsceneYamlFlowItem,
  PlanningAIResponse,
  PlanningAction,
  PlanningActionParamWaitFor,
  ServiceDump,
  UIContext,
} from '@/types';
import { ServiceError, aiActProgressScope } from '@/types';
import { getDebug } from '@midscene/shared/logger';
import { assert } from '@midscene/shared/utils';
import { resolveSystemOneEndpoint } from '../ai-model/service-caller/system-one';
import {
  type ActionReadiness,
  isActionReadinessError,
} from './action-readiness';
import { ExecutionSession } from './execution-session';
import { withFileChooser } from './file-chooser';
import {
  type AgentProgressPublisher,
  createAiActActionReporter,
  errorMessageForAiAct,
} from './progress';
import { buildLocateCacheKey } from './prompt-context';
import { ScrollRecovery } from './scroll-recovery';
import { type ModelRuntimeSource, TaskBuilder } from './task-builder';
import type { TaskCache } from './task-cache';
export { locatePlanForLocate } from './task-builder';
import {
  type InsightOptions,
  type InsightTaskType,
  type QueryInput,
  insightResultKey,
  queryInputFromPrompt,
} from '@/ai-model/workflows/insight/query-input';
import { setTimingFieldOnce } from '@/task-timing';
import { descriptionOfTree } from '@midscene/shared/extractor';
import { type TaskTitleType, taskTitleStr } from './ui-utils';
import { withUsageIntent } from './usage-intent';

interface ExecutionResult<OutputType = any> {
  output: OutputType;
  thought?: string;
  runner: TaskRunner;
}

interface TaskExecutorHooks {
  getInsightModelRuntime?: () => ModelRuntime;
  onExecutionCreated?: (runner: TaskRunner) => void;
  onSnapshotChange?: (
    runner: TaskRunner,
    error?: TaskExecutionError,
    options?: { abortSignal?: AbortSignal },
  ) => Promise<void> | void;
  // Publish onto the agent's progress bus. The bus owns sequencing, so the
  // executor is a pure producer: it names the scope/phase and hands over data.
  onProgress?: AgentProgressPublisher;
}

export type ActionReportOptions = {
  type?: TaskTitleType;
  prompt?: string;
};

const debug = getDebug('device-task-executor');
const warnLog = getDebug('device-task-executor', { console: true });
const maxErrorCountAllowedInOnePlanningLoop = 5;

// Cap planning feedback by default so a large action output (e.g. a long adb
// shell stdout) cannot blow up the next planning request's context. Actions
// that require lossless structured feedback can explicitly choose their limit.
const maxPlanningFeedbackLength = 500;

function truncatePlanningFeedback(
  feedback: string,
  requestedLimit?: number | 'unlimited',
): string {
  if (requestedLimit === 'unlimited') {
    return feedback;
  }
  const limit =
    requestedLimit && Number.isFinite(requestedLimit) && requestedLimit > 0
      ? Math.floor(requestedLimit)
      : maxPlanningFeedbackLength;
  if (feedback.length <= limit) {
    return feedback;
  }

  return `${feedback.slice(0, limit)}
...[truncated, ${feedback.length - limit} more characters]`;
}

export { TaskExecutionError };
export { withFileChooser } from './file-chooser';

export class TaskExecutor {
  interface: AbstractInterface;

  service: Service;

  taskCache?: TaskCache;

  private readonly getDefaultModelRuntime: () => ModelRuntime;
  private readonly providedActionSpace: DeviceAction[];

  private readonly taskBuilder: TaskBuilder;

  onTaskStartCallback?: ExecutionTaskProgressOptions['onTaskStart'];

  private readonly hooks?: TaskExecutorHooks;
  private readonly getAbortSignal?: () => AbortSignal | undefined;

  replanningCycleLimit?: number;

  waitAfterAction?: number;

  useDeviceTime?: boolean;

  // @deprecated use .interface instead
  get page() {
    return this.interface;
  }

  constructor(
    interfaceInstance: AbstractInterface,
    service: Service,
    opts: {
      taskCache?: TaskCache;
      getDefaultModelRuntime: () => ModelRuntime;
      onTaskStart?: ExecutionTaskProgressOptions['onTaskStart'];
      replanningCycleLimit?: number;
      waitAfterAction?: number;
      actionReadiness?: ActionReadiness;
      useDeviceTime?: boolean;
      hooks?: TaskExecutorHooks;
      getAbortSignal?: () => AbortSignal | undefined;
      operationResource?: object;
      actionSpace: DeviceAction[];
    },
  ) {
    this.getDefaultModelRuntime = opts.getDefaultModelRuntime;
    this.interface = interfaceInstance;
    this.service = service;
    this.taskCache = opts.taskCache;
    this.onTaskStartCallback = opts?.onTaskStart;
    this.replanningCycleLimit = opts.replanningCycleLimit;
    this.waitAfterAction = opts.waitAfterAction;
    this.useDeviceTime = opts.useDeviceTime;
    this.hooks = opts.hooks;
    this.getAbortSignal = opts.getAbortSignal;
    this.providedActionSpace = opts.actionSpace;
    this.taskBuilder = new TaskBuilder({
      getDefaultModelRuntime: opts.getDefaultModelRuntime,
      interfaceInstance,
      service,
      taskCache: opts.taskCache,
      actionSpace: this.getActionSpace(),
      waitAfterAction: opts.waitAfterAction,
      actionReadiness: opts.actionReadiness,
      operationResource: opts.operationResource,
    });
  }

  private createExecutionSession(
    title: string,
    options?: {
      tasks?: ExecutionTaskApply[];
      abortSignal?: AbortSignal;
      skipSnapshotsOnAbort?: boolean;
      uiContext?: UIContext;
      referenceImages?: readonly ExecutionReferenceImage[];
      onSnapshotChange?: (
        runner: TaskRunner,
        error?: TaskExecutionError,
      ) => Promise<void> | void;
      onTaskEvent?: (event: TaskRunnerEvent) => Promise<void> | void;
    },
  ) {
    const effectiveAbortSignal =
      options?.abortSignal ?? this.getAbortSignal?.();
    const skipSnapshotsOnAbort = Boolean(
      options?.skipSnapshotsOnAbort && effectiveAbortSignal,
    );
    const session = new ExecutionSession(
      title,
      (signal) =>
        options?.uiContext
          ? Promise.resolve(options.uiContext)
          : Promise.resolve(this.service.contextRetrieverFn(signal)),
      {
        abortSignal: effectiveAbortSignal,
        onTaskStart: this.onTaskStartCallback,
        tasks: options?.tasks,
        referenceImages: options?.referenceImages,
        onSnapshotChange: async (runner, error) => {
          if (skipSnapshotsOnAbort && effectiveAbortSignal?.aborted) {
            return;
          }
          await this.hooks?.onSnapshotChange?.(
            runner,
            error,
            skipSnapshotsOnAbort
              ? { abortSignal: effectiveAbortSignal }
              : undefined,
          );
          if (skipSnapshotsOnAbort && effectiveAbortSignal?.aborted) {
            return;
          }
          await options?.onSnapshotChange?.(runner, error);
        },
        ...(options?.onTaskEvent ? { onTaskEvent: options.onTaskEvent } : {}),
      },
    );
    this.hooks?.onExecutionCreated?.(session.getRunner());
    return session;
  }

  private getActionSpace(): DeviceAction[] {
    return this.providedActionSpace;
  }

  /**
   * Publish one event onto the agent's progress bus. The task layer is a pure
   * producer here: it names the scope/phase and forwards the structured
   * payload; the bus stamps the sequence and isolates listener errors. It has
   * no knowledge of how the event is rendered or consumed.
   */
  private async emitProgress(
    scope: string,
    phase: string,
    data: unknown,
  ): Promise<void> {
    await this.hooks?.onProgress?.(scope, phase, data);
  }

  /**
   * aiAct-flavored convenience over {@link emitProgress}: aiAct is the first
   * producer ("pilot") on the generic bus, so its events are simply tagged with
   * the `aiAct` scope.
   */
  private emitAiActProgress(
    phase: AiActProgressPhase,
    data: AiActProgressData,
  ): Promise<void> {
    return this.emitProgress(aiActProgressScope, phase, data);
  }

  /**
   * Set the pending feedback message consumed by the next planning round.
   * The message is always prefixed with the current time. When a body is
   * provided it is appended after the timestamp; otherwise only the time
   * context is recorded. This is the single entry point for writing
   * `pendingFeedbackMessage` so the time prefix stays consistent.
   */
  private setPendingFeedbackMessage(
    conversationHistory: ConversationHistory,
    timeString: string,
    body?: string,
  ) {
    conversationHistory.pendingFeedbackMessage = body
      ? `Time: ${timeString}, ${body}`
      : `Current time: ${timeString}`;
  }

  /**
   * Record commands only after execution returns. A returned command does not
   * establish that its intended business outcome was achieved.
   */
  private recordExecutedCommands(
    history: ConversationHistory,
    tasks: ExecutionTask[],
    effort: AiActEffort,
  ): string | undefined {
    const completed = tasks.filter(
      (task) =>
        task.type === 'Action Space' &&
        (task.status === 'finished' ||
          task.timing?.callActionEnd !== undefined),
    );
    if (!completed.length) return undefined;
    const commands = completed
      .map((task) => {
        const target =
          task.param?.locate?.description ?? task.param?.locate?.prompt;
        return `${task.subType}${typeof target === 'string' ? ` (planned target: ${JSON.stringify(target.slice(0, 500))})` : ''}`;
      })
      .join('; ');
    const fact = `Executed UI commands: ${commands}. The commands returned without an execution error; this alone does not verify the business outcome.`;
    if (effort === 'deepThink') history.appendSubGoalLog(fact);
    else history.appendHistoricalLog(fact);
    return fact;
  }

  private collectPlanningFeedback(tasks: ExecutionTask[]): string | undefined {
    const feedbackMessages = tasks.flatMap(
      ({ planningFeedback, planningFeedbackMaxLength }) =>
        planningFeedback
          ? [
              truncatePlanningFeedback(
                planningFeedback,
                planningFeedbackMaxLength,
              ),
            ]
          : [],
    );
    return feedbackMessages.length > 0
      ? feedbackMessages.join('\n\n')
      : undefined;
  }

  /**
   * Get a readable time string. When device time is enabled, use the
   * device-formatted wall-clock time directly so host timezone formatting does
   * not reinterpret a device timestamp.
   * @param format - Optional format string
   * @returns A formatted time string
   */
  private async getTimeString(format?: string): Promise<string> {
    if (this.useDeviceTime) {
      if (this.interface.getDeviceLocalTimeString) {
        try {
          return await this.interface.getDeviceLocalTimeString(format);
        } catch (error) {
          warnLog(
            `Failed to get device time string, falling back to runtime time: ${error}`,
          );
        }
      } else {
        warnLog(
          'useDeviceTime is enabled but getDeviceLocalTimeString is not implemented, falling back to runtime time.',
        );
      }
    }

    return getReadableTimeString(format);
  }

  public async convertPlanToExecutable(
    plans: PlanningAction[],
    planningModel: ModelRuntimeSource,
    locateModel: ModelRuntimeSource,
    options?: {
      observeScrollProgress?: boolean;
      distanceUnit?: DistanceUnit;
      cacheable?: boolean;
      multimodalPrompt?: TMultimodalPrompt;
      deepLocate?: boolean;
      abortSignal?: AbortSignal;
    },
  ) {
    return this.taskBuilder.build(plans, planningModel, locateModel, options);
  }

  async loadYamlFlowAsPlanning(
    userInstruction: TUserPrompt,
    yamlString: string,
    reportOptions?: ActionReportOptions,
  ) {
    const session = this.createExecutionSession(
      taskTitleStr(
        reportOptions?.type || 'Act',
        reportOptions?.prompt || userPromptToString(userInstruction),
      ),
      {
        referenceImages: userPromptToMultimodalPrompt(userInstruction)?.images,
      },
    );

    const task: ExecutionTaskPlanningApply = {
      type: 'Planning',
      subType: 'LoadYaml',
      param: {
        userInstruction,
        ...(reportOptions?.prompt
          ? { userInstructionDisplay: reportOptions.prompt }
          : {}),
      },
      executor: async (executorContext) => {
        const { uiContext } = executorContext;
        assert(uiContext, 'uiContext is required for Planning task');
        return {
          output: {
            actions: [],
            shouldContinuePlanning: false,
            log: '',
            yamlString,
          },
          cache: {
            hit: true,
          },
          hitBy: {
            from: 'Cache',
            context: {
              yamlString,
            },
          },
        };
      },
    };
    const runner = session.getRunner();
    await session.appendAndRun(task);

    return {
      runner,
    };
  }

  async sleep(ms: number, abortSignal?: AbortSignal): Promise<void> {
    abortSignal ??= this.getAbortSignal?.();
    const session = this.createExecutionSession('Sleep', { abortSignal });
    const action = defineActionSleep(abortSignal);
    await session.appendAndRun({
      type: 'Action Space',
      subType: action.name,
      param: { timeMs: ms },
      executor: async ({ task }) => {
        assert(
          Number.isFinite(ms) && ms > 0,
          `ms for sleep must be a finite number greater than 0, but got ${ms}`,
        );
        setTimingFieldOnce(task.timing, 'callActionStart');
        try {
          await action.call({ timeMs: ms });
        } finally {
          setTimingFieldOnce(task.timing, 'callActionEnd');
        }
      },
    });
  }

  async runPlans(
    title: string,
    plans: PlanningAction[],
    planningModel: ModelRuntimeSource,
    locateModel: ModelRuntimeSource,
    options?: {
      uiContext?: UIContext;
      abortSignal?: AbortSignal;
    },
  ): Promise<ExecutionResult> {
    const abortSignal = options?.abortSignal ?? this.getAbortSignal?.();
    const session = this.createExecutionSession(title, {
      ...options,
      abortSignal,
    });
    const runner = session.getRunner();
    // Direct actions and resolved locators need no model. Resolve only when a
    // task actually falls through to AI, keeping usage tied to this execution.
    const forExecution = (source: ModelRuntimeSource): ModelRuntimeSource => {
      if (typeof source !== 'function')
        return { ...source, executionId: runner.id };
      let resolved: ModelRuntime | undefined;
      return () => {
        resolved ??= { ...source(), executionId: runner.id };
        return resolved;
      };
    };
    const { tasks } = await this.convertPlanToExecutable(
      plans,
      forExecution(planningModel),
      forExecution(locateModel),
      {
        distanceUnit: 'device-logical',
        abortSignal,
      },
    );
    const result = await session.appendAndRun(tasks);
    const { output } = result ?? {};
    return {
      output,
      runner,
    };
  }

  async action(
    userPrompt: TUserPrompt,
    planningModel: ModelRuntime,
    locateModel: ModelRuntime,
    userContext?: string,
    cacheable?: boolean,
    replanningCycleLimitOverride?: number,
    effort: AiActEffort = 'balance',
    fileChooserAccept?: string[],
    deepLocate?: boolean,
    abortSignal?: AbortSignal,
    reportOptions?: ActionReportOptions,
  ): Promise<
    ExecutionResult<
      | {
          yamlFlow?: MidsceneYamlFlowItem[]; // for cache use
          output?: string;
        }
      | undefined
    >
  > {
    abortSignal?.throwIfAborted();
    return withFileChooser(this.interface, fileChooserAccept, async () => {
      return this.runAction(
        userPrompt,
        planningModel,
        locateModel,
        userContext,
        cacheable,
        replanningCycleLimitOverride,
        effort,
        deepLocate,
        abortSignal,
        reportOptions,
      );
    });
  }

  /**
   * Called when the task is about to replan. Marks every cache-hit locate task
   * in the just-run batch (tasks at index >= fromIndex) as stale: that batch
   * did not finish the task, so the element each cache hit produced is suspect.
   * The upcoming re-locate of the same prompt then replaces the bad entry in
   * place instead of appending a duplicate that would re-poison the cache on the
   * next run (#2529).
   *
   * Marking a locate that was actually fine is harmless: the step is only ever
   * replaced if the same prompt is located again (i.e. the step is redone),
   * which does not happen for a locate that already succeeded.
   */
  private invalidateFailedCacheHitLocates(
    runner: TaskRunner,
    fromIndex: number,
  ) {
    if (!this.taskCache) {
      return;
    }
    for (let i = fromIndex; i < runner.tasks.length; i++) {
      const task = runner.tasks[i];
      if (
        task.type === 'Planning' &&
        task.subType === 'Locate' &&
        task.hitBy?.from === 'Cache'
      ) {
        const locateParam = task.param as DetailedLocateParam | undefined;
        if (locateParam?.prompt) {
          const cacheKey = buildLocateCacheKey(
            locateParam.prompt,
            locateParam.userContext,
          );
          this.taskCache.markLocateCacheStale(cacheKey);
        }
      }
    }
  }

  private async runAction(
    userPrompt: TUserPrompt,
    planningModel: ModelRuntime,
    locateModel: ModelRuntime,
    userContext?: string,
    cacheable?: boolean,
    replanningCycleLimitOverride?: number,
    effort: AiActEffort = 'balance',
    deepLocate?: boolean,
    abortSignal?: AbortSignal,
    reportOptions?: ActionReportOptions,
  ): Promise<
    ExecutionResult<
      | {
          yamlFlow?: MidsceneYamlFlowItem[]; // for cache use
          output?: string;
        }
      | undefined
    >
  > {
    abortSignal ??= this.getAbortSignal?.();
    const conversationHistory = new ConversationHistory();
    const promptTitle = reportOptions?.prompt || userPromptToString(userPrompt);

    // Per-call reporter that maps the runner's native task events to aiAct
    // action progress for the action batch currently running. Kept local (not
    // on the instance) so concurrent aiAct() calls on the same executor stay
    // isolated; it is set while a planned batch runs and cleared afterwards.
    let activeActionReporter:
      | ((event: TaskRunnerEvent) => Promise<void>)
      | undefined;

    const session = this.createExecutionSession(
      taskTitleStr(reportOptions?.type || 'Act', promptTitle),
      {
        abortSignal,
        referenceImages: userPromptToMultimodalPrompt(userPrompt)?.images,
        onTaskEvent: async (event) => {
          await activeActionReporter?.(event);
        },
      },
    );
    const runner = session.getRunner();
    planningModel = { ...planningModel, executionId: runner.id };
    locateModel = { ...locateModel, executionId: runner.id };

    const noIndividualLocateModel =
      planningModel.config.slot === 'default' &&
      locateModel.config.slot === 'default';
    const planningConfig = planningModel.config;
    const locateConfig = locateModel.config;
    const sameSystemOneModel =
      planningModel.adapter.modelType === 'system-one' &&
      locateModel.adapter.modelType === 'system-one' &&
      planningConfig.modelName === locateConfig.modelName &&
      resolveSystemOneEndpoint(planningConfig) ===
        resolveSystemOneEndpoint(locateConfig);
    const bothJev =
      planningConfig.modelFamily === 'jev' &&
      locateConfig.modelFamily === 'jev';
    const includeLocateInPlanning =
      effort !== 'deepThink' &&
      (noIndividualLocateModel || (sameSystemOneModel && bothJev));
    const imagesIncludeCount = effort === 'deepThink' ? 2 : 1;

    debug('setting includeLocateInPlanning to', includeLocateInPlanning, {
      effort,
      noIndividualLocateModel,
    });

    let replanCount = 0;
    const yamlFlow: MidsceneYamlFlowItem[] = [];
    const replanningCycleLimit =
      replanningCycleLimitOverride ?? this.replanningCycleLimit;
    if (replanningCycleLimit === undefined) {
      throw new Error(
        'replanningCycleLimit is required for TaskExecutor.action',
      );
    }

    await this.emitAiActProgress('start', {
      prompt: promptTitle,
      planLimit: replanningCycleLimit,
    });

    const appendFailedPlan = async (
      errorMsg: string,
      planIndex?: number,
    ): Promise<{
      output: undefined;
      runner: TaskRunner;
    }> => {
      await this.emitAiActProgress('failed', {
        ...(planIndex ? { planIndex } : {}),
        planLimit: replanningCycleLimit,
        error: errorMsg,
      });
      return session.appendErrorPlan(errorMsg);
    };

    let errorCountInOnePlanningLoop = 0; // count the number of errors in one planning loop
    let outputString: string | undefined;
    let latestPlanResult: PlanningAIResponse | undefined;
    let latestPlanIndex = 0;
    const scrollRecovery =
      planningModel.adapter.planning.kind === 'standard' &&
      typeof this.interface.captureScrollState === 'function'
        ? new ScrollRecovery(session)
        : undefined;

    if (abortSignal?.aborted) {
      return appendFailedPlan(
        `Task aborted: ${abortSignal.reason || 'abort signal received'}`,
      );
    }
    const getPreparedUserPrompt = (() => {
      let preparedPromptPromise:
        | ReturnType<typeof prepareUserPrompt>
        | undefined;
      let jevPrompt: PreparedUserPrompt | undefined;

      return async (modelRuntime: ModelRuntime) => {
        preparedPromptPromise ??= prepareUserPrompt(userPrompt);
        const preparedPrompt = await preparedPromptPromise;
        if (modelRuntime.config.modelFamily !== 'jev') {
          return preparedPrompt;
        }
        // Jev needs inline images; reuse them across planning rounds in this action.
        jevPrompt ??= {
          ...preparedPrompt,
          referenceImages: await prepareReferenceImages({
            images: preparedPrompt.referenceImages,
            convertHttpImage2Base64: true,
          }),
        };
        return jevPrompt;
      };
    })();

    // Main planning loop - unified plan/replan logic
    while (true) {
      const delegation = latestPlanResult?.delegation;
      const planIndex = replanCount + 1;
      latestPlanIndex = planIndex;

      // Check abort signal before each planning cycle
      if (abortSignal?.aborted) {
        return appendFailedPlan(
          `Task aborted: ${abortSignal.reason || 'abort signal received'}`,
          planIndex,
        );
      }

      if (scrollRecovery && !delegation) {
        try {
          const observation = await scrollRecovery.review(
            () =>
              this.emitAiActProgress('plan_thinking', {
                planIndex,
                planLimit: replanningCycleLimit,
              }),
            abortSignal,
          );
          if (observation?.progress === 'unchanged') {
            conversationHistory.pendingFeedbackMessage += `\n${scrollReviewFeedback(observation)}`;
          }
        } catch (error) {
          await this.emitAiActProgress('plan_failed', {
            planIndex,
            planLimit: replanningCycleLimit,
            error: errorMessageForAiAct(error),
          });
          throw error;
        }
      }

      // Get sub-goal status text if available
      const subGoalStatus = conversationHistory.subGoalsToText() || undefined;

      // Get memories text if available
      const memoriesStatus = conversationHistory.memoriesToText() || undefined;

      const result = await session.appendAndRun(
        {
          type: 'Planning',
          subType: 'Plan',
          param: {
            userInstruction: userPrompt,
            ...(reportOptions?.prompt
              ? { userInstructionDisplay: reportOptions.prompt }
              : {}),
            replanningCycleLimit,
            userContext,
            imagesIncludeCount,
            effort,
            ...(subGoalStatus ? { subGoalStatus } : {}),
            ...(memoriesStatus ? { memoriesStatus } : {}),
          },
          executor: async (executorContext) => {
            const { uiContext } = executorContext;
            assert(uiContext, 'uiContext is required for Planning task');
            const planningUiContext = uiContext as UIContext;
            const timing = executorContext.task.timing;
            await this.emitAiActProgress('plan_thinking', {
              planIndex,
              planLimit: replanningCycleLimit,
              screenshot: planningUiContext.screenshot,
            });

            const actionSpace = this.getActionSpace();
            debug(
              'actionSpace for this interface is:',
              actionSpace.map((action) => action.name).join(', '),
            );
            assert(Array.isArray(actionSpace), 'actionSpace must be an array');
            if (actionSpace.length === 0) {
              console.warn(
                `ActionSpace for ${this.interface.interfaceType} is empty. This may lead to unexpected behavior.`,
              );
            }

            const modelRuntime: ModelRuntime = (() => {
              if (!delegation) {
                return planningModel;
              }
              // For delegated planning, build a default-model runtime for this cycle.
              const base = this.getDefaultModelRuntime();
              assert(
                base.config.modelFamily !== 'jev',
                'The default planner cannot use the Jev model family',
              );
              return {
                ...base,
                config: { ...base.config, intent: 'planning' },
                executionId: planningModel.executionId,
                onUsage: base.onUsage
                  ? (usage) => base.onUsage?.({ ...usage, intent: 'planning' })
                  : undefined,
                modelFallback: {
                  requestedModel: planningModel.config.modelName,
                  requestedSlot: planningModel.config.slot,
                  taskType: 'planning',
                  reason: delegation.reason,
                },
              };
            })();
            const suggestedAction = delegation?.suggestedAction;
            const planningAdvice = suggestedAction
              ? `The preceding planner suggested that the next step may require action ${JSON.stringify(suggestedAction)}. This suggestion has NOT been executed and is advisory only. Independently determine the next step from the original goal, current screenshot, history and execution feedback. You may choose a different action or finish the task.`
              : undefined;
            const planImpl =
              modelRuntime.adapter.planning.kind === 'custom'
                ? modelRuntime.adapter.planning.planFn
                : standardPlan;

            let planResult: Awaited<ReturnType<typeof planImpl>>;
            try {
              const preparedUserPrompt =
                await getPreparedUserPrompt(modelRuntime);

              setTimingFieldOnce(timing, 'callAiStart');
              planResult = await planImpl(preparedUserPrompt, {
                uiContext: planningUiContext,
                userContext,
                actionSpace,
                modelRuntime,
                planningAdvice,
                executionFeedback: !delegation
                  ? scrollRecovery?.planningFeedback(planningUiContext)
                  : undefined,
                getDefaultModelRuntime: this.getDefaultModelRuntime,
                conversationHistory,
                includeLocateInPlanning: !delegation && includeLocateInPlanning,
                imagesIncludeCount,
                effort,
                abortSignal,
              });
            } catch (planError) {
              if (planError instanceof AIResponseParseError) {
                // Record usage and rawResponse even when parsing fails
                executorContext.task.usage = withUsageIntent(
                  planError.usage,
                  'planning',
                );
                executorContext.task.log = {
                  ...(executorContext.task.log || {}),
                  rawResponse: planError.rawResponse,
                  rawAssistantOutput: planError.rawAssistantOutput,
                };
              }
              await this.emitAiActProgress('plan_failed', {
                planIndex,
                planLimit: replanningCycleLimit,
                error: errorMessageForAiAct(planError),
              });
              throw planError;
            } finally {
              setTimingFieldOnce(timing, 'callAiEnd');
            }
            debug('planResult', JSON.stringify(planResult, null, 2));

            const {
              actions,
              thought,
              log,
              memory,
              error,
              usage,
              rawResponse,
              rawAssistantOutput,
              reasoning_content,
              finalizeSuccess,
              finalizeMessage,
              updateSubGoals,
              markFinishedIndexes,
            } = planResult;
            outputString = finalizeMessage;

            executorContext.task.log = {
              ...(executorContext.task.log || {}),
              rawResponse,
              rawAssistantOutput,
            };
            executorContext.task.usage = withUsageIntent(usage, 'planning');
            executorContext.task.reasoning_content = reasoning_content;
            executorContext.task.output = {
              actions: actions || [],
              delegation: planResult.delegation,
              log,
              thought,
              memory,
              yamlFlow: planResult.yamlFlow,
              output: finalizeMessage,
              ...(!error && finalizeSuccess !== undefined
                ? { finalizeSuccess }
                : {}),
              shouldContinuePlanning: planResult.shouldContinuePlanning,
              updateSubGoals,
              markFinishedIndexes,
            };
            executorContext.uiContext = planningUiContext;

            // Forward the raw in-progress reasoning the model produced; the
            // consumer decides which field to surface and how to format it.
            // `finalizeMessage` is intentionally left for the `complete` event.
            if (log || thought) {
              await this.emitAiActProgress('plan_planned', {
                planIndex,
                planLimit: replanningCycleLimit,
                ...(log ? { log } : {}),
                ...(thought ? { thought } : {}),
              });
            }

            if (error) {
              const errorMessage = `Failed to continue: ${error}\n${log || ''}`;
              await this.emitAiActProgress('plan_failed', {
                planIndex,
                planLimit: replanningCycleLimit,
                error: errorMessage,
              });
            }

            assert(!error, `Failed to continue: ${error}\n${log || ''}`);

            // Check if task was finalized with failure
            if (finalizeSuccess === false) {
              const errorMessage = `Task failed: ${finalizeMessage || 'No error message provided'}\n${log || ''}`;
              await this.emitAiActProgress('plan_failed', {
                planIndex,
                planLimit: replanningCycleLimit,
                error: errorMessage,
              });
              assert(false, errorMessage);
            }

            return {
              cache: {
                hit: false,
              },
            } as any;
          },
        },
        {
          allowWhenError: true,
        },
      );

      const planResult = result?.output as PlanningAIResponse | undefined;
      latestPlanResult = planResult;

      if (!planResult?.delegation) {
        // Execute planned actions
        const plans = planResult?.actions || [];
        yamlFlow.push(...(planResult?.yamlFlow || []));

        let executables: Awaited<
          ReturnType<TaskExecutor['convertPlanToExecutable']>
        >;
        try {
          executables = await this.convertPlanToExecutable(
            plans,
            planningModel,
            locateModel,
            {
              distanceUnit: 'model-input-image-pixel',
              cacheable,
              observeScrollProgress: scrollRecovery !== undefined,
              multimodalPrompt: userPromptToMultimodalPrompt(userPrompt),
              deepLocate,
              abortSignal,
            },
          );
        } catch (error) {
          return appendFailedPlan(
            `Error converting plans to executable tasks: ${errorMessageForAiAct(error)}, plans: ${JSON.stringify(
              plans,
            )}`,
            planIndex,
          );
        }
        if (conversationHistory.pendingFeedbackMessage) {
          console.warn(
            'unconsumed pending feedback message detected, this may lead to unexpected planning result:',
            conversationHistory.pendingFeedbackMessage,
          );
        }

        // Capture the time context for the next planning call before running.
        const initialTimeString = await this.getTimeString();

        const taskCountBeforeRun = runner.tasks.length;
        // Scope a reporter to this replanning round so native task events from the
        // runner are mapped to aiAct progress with the right plan context; cleared
        // in `finally` so events fired between batches are ignored.
        activeActionReporter = createAiActActionReporter(
          planIndex,
          replanningCycleLimit,
          (phase, data) => this.emitAiActProgress(phase, data),
        );
        let failureFeedback: string | undefined;
        let feedbackTime = initialTimeString;
        try {
          await session.appendAndRun(executables.tasks);
        } catch (error: any) {
          // A completed action must not be replayed because readiness failed.
          if (isActionReadinessError(error)) throw error;
          errorCountInOnePlanningLoop++;
          feedbackTime = await this.getTimeString();
          failureFeedback = `Error executing running tasks: ${error?.message || String(error)}`;
          debug(
            'error when executing running tasks, but continue to run if it is not too many errors:',
            error instanceof Error ? error.message : String(error),
            'current error count in one planning loop:',
            errorCountInOnePlanningLoop,
          );
        } finally {
          activeActionReporter = undefined;
        }
        const batchTasks = runner.tasks.slice(taskCountBeforeRun);
        const executedFeedback = this.recordExecutedCommands(
          conversationHistory,
          batchTasks,
          effort,
        );
        const feedback = [
          executedFeedback,
          failureFeedback,
          !failureFeedback
            ? this.collectPlanningFeedback(batchTasks)
            : undefined,
        ]
          .filter(Boolean)
          .join('\n\n');
        this.setPendingFeedbackMessage(
          conversationHistory,
          feedbackTime,
          feedback || undefined,
        );

        if (
          errorCountInOnePlanningLoop > maxErrorCountAllowedInOnePlanningLoop
        ) {
          return appendFailedPlan(
            'Too many errors in one planning loop',
            planIndex,
          );
        }

        // Check abort signal after executing actions
        if (abortSignal?.aborted) {
          return appendFailedPlan(
            `Task aborted: ${abortSignal.reason || 'abort signal received'}`,
            planIndex,
          );
        }

        // // Check if task is complete
        if (!planResult?.shouldContinuePlanning) {
          break;
        }

        // We are about to replan, which means the batch we just ran did not finish
        // the task. Any locate task in that batch that was served from cache
        // produced an element that failed to complete the step (the action threw,
        // or it clicked the wrong element and the goal was not reached). Mark those
        // cache entries stale so the re-locate of the same prompt replaces them in
        // place instead of appending a poisoning duplicate that would be matched
        // first on the next run (#2529).
        this.invalidateFailedCacheHitLocates(runner, taskCountBeforeRun);
      }

      // Increment replan count for next iteration
      ++replanCount;

      if (replanCount > replanningCycleLimit) {
        const errorMsg = `Task stopped: the planning cycle limit (${replanningCycleLimit}) has been reached. This limit prevents the model from getting stuck in an endless planning loop. If your task requires more planning cycles, increase replanningCycleLimit or set the environment variable MIDSCENE_REPLANNING_CYCLE_LIMIT to a higher value. See https://www.midscenejs.com/zh/reference/#common for details.`;
        return appendFailedPlan(errorMsg, planIndex);
      }

      if (
        !planResult?.delegation &&
        !conversationHistory.pendingFeedbackMessage
      ) {
        const timeString = await this.getTimeString();
        conversationHistory.pendingFeedbackMessage = `Time: ${timeString}, I have finished the action previously planned.`;
      }
    }

    // Carry the raw final text; the consumer formats it. `outputString` is the
    // model's finalize message, with the latest plan's log/thought as fallback
    // context for consumers that want to show why the run completed.
    await this.emitAiActProgress('complete', {
      planIndex: latestPlanIndex,
      planLimit: replanningCycleLimit,
      ...((outputString ?? latestPlanResult?.output)
        ? { output: outputString ?? latestPlanResult?.output }
        : {}),
      ...(latestPlanResult?.log ? { log: latestPlanResult.log } : {}),
      ...(latestPlanResult?.thought
        ? { thought: latestPlanResult.thought }
        : {}),
    });

    return {
      output: {
        yamlFlow,
        output: outputString,
      },
      runner,
    };
  }

  private createTypeQueryTask(
    type: InsightTaskType,
    input: QueryInput,
    modelRuntime: ModelRuntime,
    opt?: InsightOptions,
    executionOptions?: {
      abortSignal?: AbortSignal;
    },
  ) {
    const { demand, ...referenceOptions } = input;
    const queryTask: ExecutionTaskInsightQueryApply = {
      type: 'Insight',
      subType: type,
      param: {
        domIncluded: opt?.domIncluded,
        ...(opt?.userContext !== undefined
          ? { userContext: opt.userContext }
          : {}),
        dataDemand: demand,
        ...referenceOptions,
      },
      executor: async (taskContext) => {
        const { task } = taskContext;
        let queryDump: ServiceDump | undefined;
        const applyDump = (dump: ServiceDump) => {
          queryDump = dump;
          task.log = {
            dump,
            rawResponse: dump.taskInfo?.rawResponse,
            rawAssistantOutput: dump.taskInfo?.rawAssistantOutput,
            searchAreaRawChoiceMessage:
              dump.taskInfo?.searchAreaRawChoiceMessage,
          };
          task.usage = withUsageIntent(dump.taskInfo?.usage, 'insight');
          if (dump.taskInfo?.reasoning_content) {
            task.reasoning_content = dump.taskInfo.reasoning_content;
          }
        };

        // Get context for query operations
        const uiContext = taskContext.uiContext;
        assert(uiContext, 'uiContext is required for Query task');

        let extractResult;

        let extraPageDescription = '';
        if (opt?.domIncluded && this.interface.getElementsNodeTree) {
          debug('appending tree info for page');
          const tree = await this.interface.getElementsNodeTree();
          extraPageDescription = await descriptionOfTree(
            tree,
            200,
            false,
            opt?.domIncluded === 'visible-only',
          );
        }

        try {
          extractResult = await this.service.extract<any>(
            input,
            modelRuntime,
            type,
            opt,
            extraPageDescription,
            uiContext,
            {
              ...executionOptions,
              abortSignal: executionOptions?.abortSignal ?? taskContext.signal,
            },
          );
        } catch (error) {
          if (error instanceof ServiceError) {
            applyDump(error.dump);
          }
          throw error;
        } finally {
          // Surface the captured screenshot sequence in the report, then release
          // it from the UIContext so its base64 is not retained twice.
          recordAndReleaseScreenshotSequence(task, uiContext);
        }

        const { data, thought, dump } = extractResult;
        applyDump(dump);

        let outputResult = data;
        if (type !== 'Query') {
          const keyOfResult = insightResultKey(type);
          // If AI returned a plain string instead of structured format, use it directly
          if (typeof data === 'string') {
            outputResult = data;
          } else if (type === 'WaitFor') {
            if (data === null || data === undefined) {
              outputResult = false;
            } else {
              outputResult = (data as any)[keyOfResult];
            }
          } else if (data === null || data === undefined) {
            outputResult = null;
          } else {
            // AI model may return {result: ...} instead of {[keyOfResult]: ...}
            if (data?.[keyOfResult] !== undefined) {
              outputResult = (data as any)[keyOfResult];
            } else if (data?.result !== undefined) {
              outputResult = (data as any).result;
            } else {
              assert(false, 'No result in query data');
            }
          }
        }

        // Keep assertion failures in the task result so TaskRunner can persist
        // the model dump before aiAssert turns the result into a thrown error.
        if (type === 'Assert') {
          outputResult = Boolean(outputResult);
        }

        return {
          output: outputResult,
          log: queryDump,
          thought,
        };
      },
    };

    return queryTask;
  }

  /** @internal Record a Node's diagnostic call using its existing failure frame. */
  async _runFailureAnalysis(options: {
    title: string;
    intent?: string;
    error: string;
    uiContext: UIContext;
    abortSignal: AbortSignal;
  }): Promise<string | undefined> {
    const { title, intent, error, uiContext, abortSignal } = options;
    abortSignal.throwIfAborted();
    const runtime = this.hooks?.getInsightModelRuntime?.();
    if (!runtime?.config.modelName) return;
    const session = this.createExecutionSession(title, {
      uiContext: uiContext.screenshotSequence
        ? { ...uiContext, screenshotSequence: undefined }
        : uiContext,
      abortSignal,
      skipSnapshotsOnAbort: true,
    });
    const result = await session.appendAndRun({
      type: 'Insight',
      subType: 'FailureAnalysis',
      executor: async ({ task }) => {
        setTimingFieldOnce(task.timing, 'callAiStart');
        try {
          const output = await analyzeFailure(
            { intent, error, screenshot: uiContext.screenshot.base64 },
            {
              ...runtime,
              executionId: session.getRunner().id,
              onUsage(usage) {
                task.usage = withUsageIntent(usage, 'insight');
                runtime.onUsage?.(usage);
              },
            },
            abortSignal,
          );
          return { output };
        } finally {
          setTimingFieldOnce(task.timing, 'callAiEnd');
        }
      },
    });
    return result?.output;
  }

  async createTypeQueryExecution<T>(
    type: Exclude<InsightTaskType, 'WaitFor'>,
    input: QueryInput,
    modelRuntime: ModelRuntime,
    opt?: InsightOptions,
    executionOptions?: {
      abortSignal?: AbortSignal;
      uiContext?: UIContext;
    },
  ): Promise<ExecutionResult<T>> {
    const { demand } = input;
    const abortSignal =
      executionOptions?.abortSignal ?? this.getAbortSignal?.();
    abortSignal?.throwIfAborted();
    const session = this.createExecutionSession(
      taskTitleStr(
        type,
        typeof demand === 'string' ? demand : JSON.stringify(demand),
      ),
      {
        ...(executionOptions?.uiContext
          ? { uiContext: executionOptions.uiContext }
          : {}),
        referenceImages: input.images,
        abortSignal,
      },
    );

    const runner = session.getRunner();
    const executionModelRuntime = { ...modelRuntime, executionId: runner.id };
    const queryTask = await this.createTypeQueryTask(
      type,
      input,
      executionModelRuntime,
      opt,
      { ...executionOptions, abortSignal },
    );

    const result = await session.appendAndRun(queryTask);

    if (!result) {
      throw new Error(
        'result of taskExecutor.flush() is undefined in function createTypeQueryTask',
      );
    }

    const { output, thought } = result;

    return {
      output,
      thought,
      runner,
    };
  }

  async waitFor(
    assertion: TUserPrompt,
    opt: InsightOptions &
      Pick<PlanningActionParamWaitFor, 'timeoutMs' | 'checkIntervalMs'>,
    modelRuntime: ModelRuntime,
  ): Promise<ExecutionResult<void>> {
    const abortSignal = this.getAbortSignal?.();
    const input = queryInputFromPrompt(assertion);
    const textPrompt = userPromptToString(assertion);

    const description = `waitFor: ${textPrompt}`;
    const session = this.createExecutionSession(
      taskTitleStr('WaitFor', description),
      { referenceImages: input.images, abortSignal },
    );
    const runner = session.getRunner();
    const executionModelRuntime = { ...modelRuntime, executionId: runner.id };
    const {
      timeoutMs,
      checkIntervalMs,
      domIncluded,
      screenshotIncluded,
      ...restOpt
    } = opt;
    const serviceExtractOpt: InsightOptions = {
      domIncluded,
      screenshotIncluded,
      ...restOpt,
    };

    assert(assertion, 'No assertion for waitFor');
    assert(timeoutMs, 'No timeoutMs for waitFor');
    assert(checkIntervalMs, 'No checkIntervalMs for waitFor');

    assert(
      checkIntervalMs <= timeoutMs,
      `wrong config for waitFor: checkIntervalMs must be less than timeoutMs, config: {checkIntervalMs: ${checkIntervalMs}, timeoutMs: ${timeoutMs}}`,
    );

    const overallStartTime = Date.now();
    let lastCheckStart = overallStartTime;
    let errorThought = '';
    // Continue checking as long as the previous iteration began within the timeout window.
    while (lastCheckStart - overallStartTime <= timeoutMs) {
      const currentCheckStart = Date.now();
      lastCheckStart = currentCheckStart;
      abortSignal?.throwIfAborted();
      const queryTask = await this.createTypeQueryTask(
        'WaitFor',
        input,
        executionModelRuntime,
        serviceExtractOpt,
        { abortSignal },
      );

      const result = (await session.appendAndRun(queryTask)) as
        | {
            output: boolean;
            thought?: string;
          }
        | undefined;

      if (result?.output) {
        return {
          output: undefined,
          runner,
        };
      }

      errorThought =
        result?.thought ||
        (!result && `No result from assertion: ${textPrompt}`) ||
        `unknown error when waiting for assertion: ${textPrompt}`;
      const now = Date.now();
      if (now - currentCheckStart < checkIntervalMs) {
        const elapsed = now - currentCheckStart;
        const timeRemaining = checkIntervalMs - elapsed;
        const thought = `Check interval is ${checkIntervalMs}ms, ${elapsed}ms elapsed since last check, sleeping for ${timeRemaining}ms`;
        const { tasks: sleepTasks } = await this.convertPlanToExecutable(
          [{ type: 'Sleep', param: { timeMs: timeRemaining }, thought }],
          modelRuntime,
          modelRuntime,
          { abortSignal },
        );
        if (sleepTasks[0]) {
          await session.appendAndRun(sleepTasks[0]);
        }
      }
    }

    return session.appendErrorPlan(`waitFor timeout: ${errorThought}`);
  }
}
/**
 * Surface a captured screenshot sequence in the report timeline, then release
 * it from the UIContext.
 *
 * When a UIObservation insight runs, the observed frames live on
 * `uiContext.screenshotSequence` only as a transient model input. This attaches
 * them to the task recorder so the report renders the full sequence the model
 * saw (the report timeline builds one screenshot per recorder item), then drops
 * the field from the UIContext so its base64 is not retained twice for the
 * lifetime of the dump.
 *
 * The last frame is the representative `uiContext.screenshot`, already shown in
 * the report, so only the earlier frames are recorded to avoid duplication.
 * Observed frames are PREPENDED to `task.recorder` (rather than appended) so
 * array order matches chronological order — they were captured before the
 * assertion's before/after screenshots.
 */
export function recordAndReleaseScreenshotSequence(
  task: ExecutionTask,
  uiContext: UIContext | undefined,
): void {
  const frames = uiContext?.screenshotSequence;
  // The execution dump outlives the observation's temporary directory, even
  // without automatic reports. Retain every frame, including the representative
  // already referenced by the task. Report persistence can later release memory.
  for (const frame of frames ?? []) frame.retainForRecording();
  if (frames && frames.length > 1) {
    const recorderItems: ExecutionRecorderItem[] = [];
    for (let i = 0; i < frames.length - 1; i++) {
      const frame = frames[i];
      recorderItems.push({
        type: 'screenshot',
        ts: frame.capturedAt,
        screenshot: frame,
        description: `Observed frame ${i + 1}/${frames.length}`,
        timing: 'observed-frame',
      });
    }
    // Prepend observed frames so they appear before the task's own
    // before/after screenshots in array order. Observed frames have earlier
    // timestamps than the assertion task itself, so this keeps array order
    // aligned with chronological order for consumers that iterate in-place.
    task.recorder = task.recorder
      ? [...recorderItems, ...task.recorder]
      : recorderItems;
  }
  if (uiContext?.screenshotSequence) {
    uiContext.screenshotSequence = undefined;
  }
}
