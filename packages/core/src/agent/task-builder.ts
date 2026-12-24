import { findAllMidsceneLocatorField, parseActionParam } from '@/ai-model';
import type { ModelRuntime } from '@/ai-model/models';
import { compareScrollStates } from '@/ai-model/workflows/planning/scroll-review';
import {
  type TMultimodalPrompt,
  type TUserPrompt,
  findActionInActionSpaceOrThrow,
  userPromptToMultimodalPrompt,
  userPromptToString,
  validateRequiredLocateFields,
} from '@/common';
import { type AbstractInterface, defineActionSleep } from '@/device';
import type { DistanceUnit } from '@/distance-schema';
import type Service from '@/service';
import { setTimingFieldOnce } from '@/task-timing';
import type {
  AIUsageInfo,
  DetailedLocateParam,
  DeviceAction,
  ElementCacheFeature,
  ExecutionTaskActionApply,
  ExecutionTaskApply,
  ExecutionTaskHitBy,
  ExecutionTaskPlanningLocateApply,
  LocateResultElement,
  LocateResultWithDump,
  PlanningAction,
  Rect,
  ServiceDump,
} from '@/types';
import { ServiceError } from '@/types';
import { getDebug } from '@midscene/shared/logger';
import { assert } from '@midscene/shared/utils';
import type { ActionReadiness } from './action-readiness';
import { buildLocateCacheKey } from './prompt-context';
import type { LocateCache, MatchCacheResult, TaskCache } from './task-cache';
import { withUsageIntent } from './usage-intent';
import {
  ifLocateParamHasLocatedPixelResult,
  matchElementFromCache,
  matchElementFromPlan,
  transformLogicalElementToScreenshot,
} from './utils';

/** A read-only probe must not keep cancellation waiting on a busy page. */
async function observeWithAbort<T>(
  read: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  signal?.throwIfAborted();
  if (!signal) return read();
  let onAbort = () => {};
  try {
    const aborted = new Promise<never>((_resolve, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
    });
    return await Promise.race([aborted, read()]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

const debug = getDebug('agent:task-builder');
const warn = getDebug('agent:task-builder', { console: true });

/**
 * Check if a cache object is non-empty
 */
function hasNonEmptyCache(cache: unknown): boolean {
  return (
    cache !== null &&
    cache !== undefined &&
    typeof cache === 'object' &&
    Object.keys(cache).length > 0
  );
}

function invalidLocateElementReason(
  element: LocateResultElement,
): string | undefined {
  const values = [element.center?.[0], element.center?.[1]];
  if (
    element.center?.length !== 2 ||
    values.some((value) => typeof value !== 'number' || !Number.isFinite(value))
  ) {
    return `Invalid locate result coordinates: ${JSON.stringify(element)}`;
  }
  return undefined;
}

type LocateParamWithDeprecatedAlias = DetailedLocateParam & {
  deepThink?: boolean;
};

function normalizeLocateParam(
  param: string | DetailedLocateParam,
): DetailedLocateParam {
  if (typeof param === 'string') {
    return { prompt: param };
  }

  const { deepThink, ...rest } = param as LocateParamWithDeprecatedAlias;
  const deepLocate = rest.deepLocate ?? deepThink;

  return deepLocate === undefined ? rest : { ...rest, deepLocate };
}

export function locatePlanForLocate(param: string | DetailedLocateParam) {
  const locate = normalizeLocateParam(param);
  const locatePlan: PlanningAction<DetailedLocateParam> = {
    type: 'Locate',
    param: locate,
    thought: '',
  };
  return locatePlan;
}

interface TaskBuilderDeps {
  getDefaultModelRuntime: () => ModelRuntime;
  interfaceInstance: AbstractInterface;
  service: Service;
  taskCache?: TaskCache;
  actionSpace: DeviceAction[];
  waitAfterAction?: number;
  actionReadiness?: ActionReadiness;
  operationResource?: object;
}

interface LocateCacheLookup {
  cacheKey: TUserPrompt;
  record: MatchCacheResult<LocateCache> | undefined;
}

interface BuildOptions {
  observeScrollProgress?: boolean;
  distanceUnit?: DistanceUnit;
  cacheable?: boolean;
  multimodalPrompt?: TMultimodalPrompt;
  deepLocate?: boolean;
  abortSignal?: AbortSignal;
}

export type ModelRuntimeSource = ModelRuntime | (() => ModelRuntime);

interface PlanBuildContext {
  observeScrollProgress?: boolean;
  distanceUnit?: DistanceUnit;
  tasks: ExecutionTaskApply[];
  planningModel: ModelRuntimeSource;
  locateModel: ModelRuntimeSource;
  cacheable?: boolean;
  multimodalPrompt?: TMultimodalPrompt;
  deepLocate?: boolean;
  abortSignal?: AbortSignal;
}

export class TaskBuilder {
  private readonly interface: AbstractInterface;

  private readonly service: Service;
  private readonly getDefaultModelRuntime: () => ModelRuntime;

  private readonly taskCache?: TaskCache;

  private readonly actionSpace: DeviceAction[];

  private readonly waitAfterAction?: number;
  private readonly actionReadiness?: ActionReadiness;
  private readonly operationResource: object;

  constructor({
    getDefaultModelRuntime,
    interfaceInstance,
    service,
    taskCache,
    actionSpace,
    waitAfterAction,
    actionReadiness,
    operationResource,
  }: TaskBuilderDeps) {
    this.getDefaultModelRuntime = getDefaultModelRuntime;
    this.interface = interfaceInstance;
    this.service = service;
    this.taskCache = taskCache;
    this.actionSpace = actionSpace;
    this.waitAfterAction = waitAfterAction;
    this.actionReadiness = actionReadiness;
    this.operationResource = operationResource ?? interfaceInstance;
  }

  public async build(
    plans: PlanningAction[],
    planningModel: ModelRuntimeSource,
    locateModel: ModelRuntimeSource,
    options?: BuildOptions,
  ): Promise<{ tasks: ExecutionTaskApply[] }> {
    const tasks: ExecutionTaskApply[] = [];
    const cacheable = options?.cacheable;

    const context: PlanBuildContext = {
      distanceUnit: options?.distanceUnit,
      tasks,
      observeScrollProgress: options?.observeScrollProgress,
      planningModel,
      locateModel,
      cacheable,
      multimodalPrompt: options?.multimodalPrompt,
      deepLocate: options?.deepLocate,
      abortSignal: options?.abortSignal,
    };

    type PlanHandler = (plan: PlanningAction) => Promise<void> | void;

    const planHandlers = new Map<string, PlanHandler>([
      [
        'Locate',
        (plan) =>
          this.handleLocatePlan(
            plan as PlanningAction<DetailedLocateParam>,
            context,
          ),
      ],
      ['Finished', (plan) => this.handleFinishedPlan(plan, context)],
    ]);

    const defaultHandler: PlanHandler = (plan) =>
      this.handleActionPlan(plan, context);

    for (const plan of plans) {
      context.abortSignal?.throwIfAborted();
      const handler = planHandlers.get(plan.type) ?? defaultHandler;
      await handler(plan);
    }

    return {
      tasks,
    };
  }

  private handleFinishedPlan(
    plan: PlanningAction,
    context: PlanBuildContext,
  ): void {
    const taskActionFinished: ExecutionTaskActionApply<null> = {
      type: 'Action Space',
      subType: 'Finished',
      param: null,
      thought: plan.thought,
      executor: async () => {},
    };
    context.tasks.push(taskActionFinished);
  }

  private async handleLocatePlan(
    plan: PlanningAction<DetailedLocateParam>,
    context: PlanBuildContext,
  ): Promise<void> {
    const taskLocate = this.createLocateTask(plan, plan.param, context);
    context.tasks.push(taskLocate);
  }

  private async handleActionPlan(
    plan: PlanningAction,
    context: PlanBuildContext,
  ): Promise<void> {
    const planType = plan.type;
    const actionSpace = this.actionSpace;
    const action = findActionInActionSpaceOrThrow(planType, actionSpace);
    const param = plan.param;

    const locateFields = findAllMidsceneLocatorField(action.paramSchema);

    validateRequiredLocateFields(param, action.paramSchema);

    locateFields.forEach((field) => {
      if (param?.[field]) {
        // Always use createLocateTask for all locate params.
        // This ensures cache writing happens even when locatedPixelResult is available
        const locatePlan = locatePlanForLocate(param[field]);
        debug(
          'will prepend locate param for field',
          `action.type=${planType}`,
          `param=${JSON.stringify(param[field])}`,
          `locatePlan=${JSON.stringify(locatePlan)}`,
          `hasLocatedPixelResult=${ifLocateParamHasLocatedPixelResult(param[field])}`,
        );
        const locateTask = this.createLocateTask(
          locatePlan,
          param[field],
          context,
          (result) => {
            param[field] = result;
          },
        );
        context.tasks.push(locateTask);
      } else {
        debug(`field '${field}' is not provided for action ${planType}`);
      }
    });

    const task: ExecutionTaskApply<
      'Action Space',
      any,
      { success: boolean; action: string; param: any },
      void
    > = {
      type: 'Action Space',
      subType: planType,
      thought: plan.thought,
      param: plan.param,
      planningFeedbackMaxLength: action.planningFeedbackMaxLength,
      executor: async (taskContext) => {
        const abortSignal = context.abortSignal ?? taskContext.signal;
        const timing = taskContext.task.timing;

        debug(
          'executing action',
          planType,
          param,
          `taskContext.element.center: ${taskContext.element?.center}`,
        );

        const uiContext = taskContext.uiContext;
        assert(uiContext, 'uiContext is required for Action task');

        validateRequiredLocateFields(param, action.paramSchema);

        const { shrunkShotToLogicalRatio } = uiContext;
        if (shrunkShotToLogicalRatio === undefined) {
          throw new Error(
            'shrunkShotToLogicalRatio is not defined in Action task',
          );
        }
        const parsedParam = (() => {
          if (!action.paramSchema) return param;
          try {
            return parseActionParam(param, action.paramSchema, {
              shrunkShotToLogicalRatio,
              distanceUnit: context.distanceUnit,
            });
          } catch (error: any) {
            throw new Error(
              `Invalid parameters for action ${action.name}: ${error.message}\nParameters: ${JSON.stringify(param)}`,
              { cause: error },
            );
          }
        })();

        const useDefaultWait = !this.actionReadiness;
        taskContext.task.actionReadiness = useDefaultWait
          ? 'default'
          : 'custom';
        abortSignal?.throwIfAborted();

        setTimingFieldOnce(timing, 'beforeInvokeActionHookStart');
        const delayBeforeRunner = useDefaultWait
          ? (action.delayBeforeRunner ?? 200)
          : 0;
        try {
          const preparation = await Promise.allSettled([
            this.interface.beforeInvokeAction?.(
              action.name,
              param,
              abortSignal,
            ),
            delayBeforeRunner > 0
              ? defineActionSleep(abortSignal).call({
                  timeMs: delayBeforeRunner,
                })
              : Promise.resolve(),
          ]);
          const rejected = preparation.find(
            (item) => item.status === 'rejected',
          );
          if (rejected?.status === 'rejected') throw rejected.reason;
        } catch (originalError: any) {
          throw new Error(
            `error in running beforeInvokeAction for ${action.name}: ${originalError?.message || String(originalError)}`,
            { cause: originalError },
          );
        } finally {
          setTimingFieldOnce(timing, 'beforeInvokeActionHookEnd');
        }

        abortSignal?.throwIfAborted();
        setTimingFieldOnce(timing, 'callActionStart');
        debug('calling action', action.name);
        const observationErrors: string[] = [];
        const captureScroll =
          context.observeScrollProgress && action.name === 'Scroll'
            ? this.interface.captureScrollState &&
              (async (
                param: Parameters<
                  NonNullable<AbstractInterface['captureScrollState']>
                >[0],
              ) => {
                try {
                  return await observeWithAbort(
                    () => this.interface.captureScrollState!(param),
                    abortSignal,
                  );
                } catch (error) {
                  abortSignal?.throwIfAborted();
                  const message =
                    error instanceof Error ? error.message : String(error);
                  observationErrors.push(message);
                  taskContext.task.scrollProgress = {
                    status: 'uncertain',
                    observationErrors: [...observationErrors],
                  };
                  warn(`Scroll measurement unavailable: ${message}`);
                  return undefined;
                }
              })
            : undefined;
        const scrollBefore = await captureScroll?.(parsedParam);
        abortSignal?.throwIfAborted();
        const actionResult = await action.call.call(
          this.interface,
          parsedParam,
          useDefaultWait
            ? { ...taskContext, signal: abortSignal }
            : { ...taskContext, signal: abortSignal, skipDefaultWait: true },
        );
        setTimingFieldOnce(timing, 'callActionEnd');
        debug('called action', action.name, 'result:', actionResult);
        abortSignal?.throwIfAborted();

        setTimingFieldOnce(timing, 'afterInvokeActionHookStart');
        setTimingFieldOnce(timing, 'waitForActionReadyStart');
        try {
          if (useDefaultWait) {
            const delayAfterRunner =
              action.delayAfterRunner ?? this.waitAfterAction ?? 300;
            if (delayAfterRunner > 0)
              await defineActionSleep(abortSignal).call({
                timeMs: delayAfterRunner,
              });
            await this.interface.defaultActionWait?.(
              action.name,
              parsedParam,
              abortSignal,
            );
          } else {
            await this.actionReadiness!.wait(
              {
                id: taskContext.task.taskId,
                name: action.name,
                param: parsedParam,
              },
              abortSignal,
              this.operationResource,
            );
          }
        } finally {
          setTimingFieldOnce(timing, 'waitForActionReadyEnd');
        }
        abortSignal?.throwIfAborted();
        try {
          await this.interface.afterInvokeAction?.(
            action.name,
            parsedParam,
            abortSignal,
          );
        } catch (originalError: any) {
          throw new Error(
            `error in running afterInvokeAction for ${action.name}: ${originalError?.message || String(originalError)}`,
            { cause: originalError },
          );
        } finally {
          setTimingFieldOnce(timing, 'afterInvokeActionHookEnd');
        }
        if (captureScroll) {
          const scrollAfter = await captureScroll(parsedParam);
          abortSignal?.throwIfAborted();
          taskContext.task.scrollProgress = {
            ...(observationErrors.length ? { observationErrors } : {}),
            before: scrollBefore,
            after: scrollAfter,
            status: compareScrollStates(scrollBefore, scrollAfter, parsedParam),
          };
        }
        return { output: actionResult };
      },
    };

    context.tasks.push(task);
  }

  private createLocateTask(
    plan: PlanningAction<DetailedLocateParam>,
    detailedLocateParam: DetailedLocateParam | string,
    context: PlanBuildContext,
    onResult?: (result: LocateResultElement) => void,
  ): ExecutionTaskPlanningLocateApply {
    const { cacheable, locateModel, deepLocate } = context;

    let locateParam = normalizeLocateParam(detailedLocateParam);

    // Planning produces text locators; carry the user's reference images into
    // independent grounding calls while preserving explicit locator images.
    if (
      context.multimodalPrompt?.images?.length &&
      locateParam.prompt &&
      !userPromptToMultimodalPrompt(locateParam.prompt)?.images?.length
    ) {
      locateParam = {
        ...locateParam,
        prompt: {
          ...context.multimodalPrompt,
          prompt: userPromptToString(locateParam.prompt),
        },
      };
    }

    if (cacheable !== undefined) {
      locateParam = {
        ...locateParam,
        cacheable,
      };
    }

    if (deepLocate && !locateParam.deepLocate) {
      locateParam = {
        ...locateParam,
        deepLocate: true,
      };
    }

    const taskLocator: ExecutionTaskPlanningLocateApply = {
      type: 'Planning',
      subType: 'Locate',
      param: locateParam,
      thought: plan.thought,
      executor: async (taskContext) => {
        const abortSignal = context.abortSignal ?? taskContext.signal;
        abortSignal?.throwIfAborted();
        const { task } = taskContext;
        let { uiContext } = taskContext;
        const paramWithLocatedPixelResult = ifLocateParamHasLocatedPixelResult(
          locateParam,
        )
          ? locateParam
          : undefined;

        assert(
          locateParam?.prompt || paramWithLocatedPixelResult,
          `No prompt or id or position or locatedPixelResult to locate, param=${JSON.stringify(
            locateParam,
          )}`,
        );

        if (!uiContext) {
          uiContext = await this.service.contextRetrieverFn(abortSignal);
          abortSignal?.throwIfAborted();
        }

        assert(uiContext, 'uiContext is required for Service task');

        const { shrunkShotToLogicalRatio } = uiContext;

        if (shrunkShotToLogicalRatio === undefined) {
          throw new Error(
            'shrunkShotToLogicalRatio is not defined in locate task',
          );
        }

        let locateDump: ServiceDump | undefined;
        let locateResult: LocateResultWithDump | undefined;

        const applyDump = (dump?: ServiceDump) => {
          if (!dump) {
            return;
          }
          locateDump = dump;
          task.log = {
            dump,
            rawResponse: dump.taskInfo?.rawResponse,
            rawAssistantOutput: dump.taskInfo?.rawAssistantOutput,
            searchAreaRawChoiceMessage:
              dump.taskInfo?.searchAreaRawChoiceMessage,
          };
          task.usage = withUsageIntent(dump.taskInfo?.usage, 'locate');
          task.searchArea = dump.taskInfo?.searchArea;
          if (dump.taskInfo?.searchAreaUsage) {
            // The deepLocate search-area call belongs to the same locate task,
            // so it shares the companion usage intent.
            task.searchAreaUsage = withUsageIntent(
              dump.taskInfo.searchAreaUsage,
              'locate',
            );
          }
          if (dump.taskInfo?.reasoning_content) {
            task.reasoning_content = dump.taskInfo.reasoning_content;
          }
        };

        const planLocatedElement = paramWithLocatedPixelResult
          ? matchElementFromPlan(paramWithLocatedPixelResult)
          : undefined;

        // Separate planning normally returns target descriptions, but may still
        // return coordinates. Reuse them even with a dedicated Locate model,
        // preserving the existing direct-plan-hit behavior.
        // when deepLocate is enabled, locatedPixelResult should be used as search
        // area hint, not as a final direct hit
        const elementFromPlan = locateParam.deepLocate
          ? undefined
          : planLocatedElement;
        const isPlanDirectHit = !!elementFromPlan;

        // from xpath
        let rectFromXpath: Rect | undefined;
        if (
          !isPlanDirectHit &&
          locateParam.xpath &&
          this.interface.rectMatchesCacheFeature
        ) {
          try {
            rectFromXpath = await this.interface.rectMatchesCacheFeature({
              xpaths: [locateParam.xpath],
            });
          } catch {
            // xpath locate failed, allow fallback to cache or AI locate
          }
        }

        const elementFromXpath = rectFromXpath
          ? transformLogicalElementToScreenshot(
              {
                center: [
                  rectFromXpath.left + rectFromXpath.width / 2,
                  rectFromXpath.top + rectFromXpath.height / 2,
                ],
                description:
                  typeof locateParam.prompt === 'string'
                    ? locateParam.prompt
                    : locateParam.prompt?.prompt || '',
                rect: rectFromXpath,
              },
              shrunkShotToLogicalRatio,
            )
          : undefined;

        const isXpathHit = !!elementFromXpath;

        const locateCache: LocateCacheLookup | undefined = (() => {
          if (!this.taskCache || locateParam.cacheable === false) {
            return undefined;
          }

          const cacheKey = buildLocateCacheKey(
            locateParam.prompt,
            locateParam.userContext,
          );
          return {
            cacheKey,
            record: this.taskCache.matchLocateCache(cacheKey),
          };
        })();
        const cacheEntry = locateCache?.record?.cacheContent?.cache;

        const elementFromCacheResult =
          !locateCache || isPlanDirectHit || isXpathHit
            ? null
            : await matchElementFromCache(
                {
                  taskCache: this.taskCache,
                  interfaceInstance: this.interface,
                },
                cacheEntry,
                locateParam.prompt,
              );

        // elementFromCacheResult is in logical coordinates, which should be transformed to screenshot coordinates;
        const elementFromCache = elementFromCacheResult
          ? transformLogicalElementToScreenshot(
              elementFromCacheResult,
              shrunkShotToLogicalRatio,
            )
          : undefined;

        const isCacheHit = !!elementFromCache;

        let elementFromAiLocate: LocateResultElement | null | undefined;
        const timing = taskContext.task.timing;
        if (!isXpathHit && !isCacheHit && !isPlanDirectHit) {
          try {
            setTimingFieldOnce(timing, 'callAiStart');
            locateResult = await this.service.locate(
              locateParam,
              {
                uiContext,
                planLocatedElement,
              },
              typeof locateModel === 'function' ? locateModel() : locateModel,
              abortSignal,
            );
            applyDump(locateResult.dump);
            elementFromAiLocate = locateResult.element;
          } catch (error) {
            if (error instanceof ServiceError) {
              applyDump(error.dump);
            }
            throw error;
          } finally {
            setTimingFieldOnce(timing, 'callAiEnd');
          }
        }

        const element =
          elementFromPlan ||
          elementFromXpath ||
          elementFromCache ||
          elementFromAiLocate;

        if (element) {
          const invalidElementReason = invalidLocateElementReason(element);
          if (invalidElementReason) {
            if (locateDump) {
              throw new ServiceError(invalidElementReason, locateDump);
            }
            throw new Error(invalidElementReason);
          }
        }

        // Check if locate cache already exists (for planHitFlag case)
        const locateCacheAlreadyExists = hasNonEmptyCache(cacheEntry);

        let currentCacheEntry: ElementCacheFeature | undefined;
        // Write cache if:
        // 1. element found
        // 2. taskCache enabled
        // 3. not a cache hit (otherwise we'd be writing what we just read)
        // 4. not already cached for plan hit case (avoid redundant writes), OR allow update if cache validation failed
        // 5. cacheable is not explicitly false
        if (
          element &&
          this.taskCache &&
          !isCacheHit &&
          (!isPlanDirectHit || !locateCacheAlreadyExists) &&
          locateCache
        ) {
          if (this.interface.cacheFeatureForPoint) {
            try {
              // Transform coordinates to logical space for cacheFeatureForPoint
              // cacheFeatureForPoint needs logical coordinates to locate elements in DOM
              const pointForCache: [number, number] = [
                Math.round(element.center[0] / shrunkShotToLogicalRatio),
                Math.round(element.center[1] / shrunkShotToLogicalRatio),
              ];

              const defaultModel = this.getDefaultModelRuntime();
              const feature = await this.interface.cacheFeatureForPoint(
                pointForCache,
                {
                  userContext: locateParam.userContext,
                  targetDescription:
                    typeof locateParam.prompt === 'string'
                      ? locateParam.prompt
                      : locateParam.prompt?.prompt,
                  modelRuntime: {
                    ...defaultModel,
                    executionId:
                      typeof locateModel === 'function'
                        ? locateModel().executionId
                        : locateModel.executionId,
                  },
                },
              );
              if (hasNonEmptyCache(feature)) {
                debug(
                  'update cache, cacheKey: %s, cache: %o',
                  locateCache.cacheKey,
                  feature,
                );
                currentCacheEntry = feature;
                this.taskCache.updateOrAppendCacheRecord(
                  {
                    type: 'locate',
                    prompt: locateCache.cacheKey,
                    cache: feature,
                  },
                  locateCache.record,
                );
              } else {
                debug(
                  'no cache data returned, skip cache update, cacheKey: %s',
                  locateCache.cacheKey,
                );
              }
            } catch (error) {
              debug('cacheFeatureForPoint failed: %s', error);
            }
          } else {
            debug('cacheFeatureForPoint is not supported, skip cache update');
          }
        }

        if (!element) {
          if (locateDump) {
            throw new ServiceError(
              `Element not found : ${locateParam.prompt}`,
              locateDump,
            );
          }
          throw new Error(`Element not found: ${locateParam.prompt}`);
        }

        let hitBy: ExecutionTaskHitBy | undefined;

        if (isPlanDirectHit && paramWithLocatedPixelResult) {
          hitBy = {
            from: 'Plan',
            context: {
              locatedPixelResult:
                paramWithLocatedPixelResult.locatedPixelResult,
            },
          };
        } else if (isXpathHit) {
          hitBy = {
            from: 'User expected path',
            context: {
              xpath: locateParam.xpath,
            },
          };
        } else if (isCacheHit) {
          hitBy = {
            from: 'Cache',
            context: {
              cacheEntry,
              cacheToSave: currentCacheEntry,
            },
          };
        }

        onResult?.(element);

        return {
          output: {
            element: {
              ...element,
              // backward compatibility for aiLocate, which return value needs a dpr field
              dpr: uiContext.deprecatedDpr,
            },
          },
          hitBy,
        };
      },
    };

    return taskLocator;
  }
}
