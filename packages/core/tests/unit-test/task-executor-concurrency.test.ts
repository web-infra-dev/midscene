import { afterEach, beforeEach, describe, expect, it, rs } from '@rstest/core';

import * as planningActual from '@/ai-model/workflows/planning' with {
  rstest: 'importActual',
};

rs.mock('@/ai-model/workflows/planning', () => ({
  ...planningActual,
  standardPlan: rs.fn(),
}));

rs.mock('@/ai-model/workflows/insight/analyze-failure', () => ({
  analyzeFailure: rs.fn(),
}));

import * as sharedImgActual from '@midscene/shared/img' with {
  rstest: 'importActual',
};

rs.mock('@midscene/shared/img', () => ({
  ...sharedImgActual,
  preProcessImageUrl: rs.fn(async (url: string) => `prepared:${url}`),
}));

import { buildLocateCacheKey } from '@/agent/prompt-context';
import { TaskCache } from '@/agent/task-cache';
import { TaskExecutor } from '@/agent/tasks';
import { getMidsceneLocationSchema } from '@/ai-model';
import { getModelRuntime } from '@/ai-model/models';
import { analyzeFailure } from '@/ai-model/workflows/insight/analyze-failure';
import { standardPlan } from '@/ai-model/workflows/planning';
import type { AbstractInterface } from '@/device';
import { ScreenshotItem } from '@/screenshot-item';
import type { AIUsageInfo, DeviceAction, ExecutorContext } from '@/types';
import { preProcessImageUrl } from '@midscene/shared/img';
import { z } from 'zod';
import type Service from '../../src';

const validBase64Image =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const createDeferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });

  return { promise, resolve };
};

const planningModel = () =>
  getModelRuntime({
    modelName: 'planning-model',
    modelDescription: 'planning-model',
    intent: 'planning',
    slot: 'planning',
  });
const defaultModel = () =>
  getModelRuntime({
    modelName: 'default-model',
    modelDescription: 'default-model',
    intent: 'default',
    slot: 'default',
  });
const emptyParamActionSpace: DeviceAction[] = [
  {
    name: 'Noop',
    description: 'noop',
    paramSchema: z.object({}),
    call: async () => undefined,
  },
];

describe('TaskExecutor concurrency isolation', () => {
  let taskExecutor: TaskExecutor;
  let mockInterface: AbstractInterface;
  let mockService: Service;

  beforeEach(() => {
    mockInterface = {
      interfaceType: 'web',
      actionSpace: rs.fn().mockReturnValue(emptyParamActionSpace),
    } as unknown as AbstractInterface;

    mockService = {
      contextRetrieverFn: rs.fn().mockResolvedValue({
        screenshot: ScreenshotItem.create(validBase64Image, Date.now()),
        shotSize: { width: 1920, height: 1080 },
        shrunkShotToLogicalRatio: 1,
        tree: {
          id: 'root',
          attributes: {},
          children: [],
        },
      }),
    } as unknown as Service;

    taskExecutor = new TaskExecutor(mockInterface, mockService, {
      getDefaultModelRuntime: defaultModel,
      replanningCycleLimit: 1,
      actionSpace: emptyParamActionSpace,
    });

    rs.spyOn(taskExecutor, 'convertPlanToExecutable').mockResolvedValue({
      tasks: [],
      yamlFlow: [],
    } as any);
  });

  afterEach(() => {
    rs.restoreAllMocks();
    rs.useRealTimers();
  });

  it('persists failure-analysis usage and forwards the model usage callback', async () => {
    const usage: AIUsageInfo = {
      prompt_tokens: 120,
      completion_tokens: 15,
      total_tokens: 135,
      cached_input: undefined,
      time_cost: 20,
      model_name: 'default-model',
      model_description: undefined,
      response_model_name: undefined,
      intent: undefined,
      slot: 'default',
      request_id: undefined,
    };
    const onUsage = rs.fn();
    const onSnapshotChange = rs.fn();
    const runtime = { ...defaultModel(), onUsage };
    const executor = new TaskExecutor(mockInterface, mockService, {
      getDefaultModelRuntime: defaultModel,
      actionSpace: [],
      hooks: {
        getInsightModelRuntime: () => runtime,
        onSnapshotChange,
      },
    });
    rs.mocked(analyzeFailure).mockImplementationOnce(async (_input, model) => {
      model.onUsage?.(usage);
      return 'The expected button is missing.';
    });

    await expect(
      executor._runFailureAnalysis({
        title: 'Diagnose failed tap',
        intent: 'Tap the submit button',
        error: 'Target not found',
        uiContext: await mockService.contextRetrieverFn(),
        abortSignal: new AbortController().signal,
      }),
    ).resolves.toBe('The expected button is missing.');

    const runner = onSnapshotChange.mock.calls.at(-1)?.[0];
    expect(runner.tasks).toHaveLength(1);
    expect(runner.tasks[0]).toMatchObject({
      subType: 'FailureAnalysis',
      status: 'finished',
      output: 'The expected button is missing.',
      usages: [{ usage: { ...usage, intent: 'insight' } }],
    });
    expect(onUsage).toHaveBeenCalledTimes(1);
    expect(onUsage).toHaveBeenCalledWith(usage);
  });

  it('keeps a failed replay action and AI recovery in the same execution', async () => {
    const session = taskExecutor.createActionSession(
      '注册 Tom',
      undefined,
      'Replay',
    );
    rs.mocked(taskExecutor.convertPlanToExecutable).mockResolvedValueOnce({
      tasks: [
        {
          type: 'Action Space',
          subType: 'Tap',
          executor: async () => {
            throw new Error('target lost');
          },
        },
      ],
    });
    const runTap = () =>
      taskExecutor.runPlans('点击注册', [], planningModel(), defaultModel(), {
        session,
        resolvedLocators: true,
      });
    await expect(runTap()).rejects.toThrow('target lost');
    expect(session.isInErrorState()).toBe(true);
    await expect(runTap()).rejects.toThrow('task runner is in error state');
    expect(taskExecutor.convertPlanToExecutable).toHaveBeenCalledWith(
      [],
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ resolvedLocators: true }),
    );

    rs.mocked(standardPlan)
      .mockResolvedValueOnce({
        actions: [],
        log: 'recheck',
        shouldContinuePlanning: true,
      })
      .mockResolvedValueOnce({
        actions: [],
        log: '',
        shouldContinuePlanning: false,
        finalizeSuccess: true,
      });
    const replayFallback = {
      stepId: 7,
      reason: 'ACTION_FAILED',
      actionState: 'execution unknown',
    } as const;
    const handoffContext = {
      prompt: 'Check whether the tap took effect.',
      images: [{ name: 'Roadbook before step', url: validBase64Image }],
    };
    const { runner } = await taskExecutor.action(
      '点击注册',
      planningModel(),
      defaultModel(),
      undefined,
      false,
      undefined,
      'balance',
      undefined,
      undefined,
      undefined,
      { session, handoffContext, replayFallback },
    );

    expect(runner).toBe(session.getRunner());
    expect(session.isInErrorState()).toBe(false);
    const dump = runner.dump();
    expect(dump.name).toBe('Replay - 注册 Tom');
    expect(dump.tasks.map((task) => [task.subType, task.status])).toEqual([
      ['Tap', 'failed'],
      ['Plan', 'finished'],
      ['Plan', 'finished'],
    ]);
    expect(dump.tasks[1].param).toMatchObject({
      replayFallback,
      handoffContext,
    });
    expect(dump.tasks[2].param).not.toHaveProperty('replayFallback');
    expect(dump.tasks[2].param).not.toHaveProperty('handoffContext');
    expect(dump.getReferenceImageUrls()).toEqual([validBase64Image]);
  });

  it.each([
    '订单',
    {
      prompt: '订单',
      images: [{ name: 'reference', url: 'https://example.com/order.png' }],
    },
  ])(
    'replaces only the consumed context-qualified cache after replanning: %j',
    async (prompt) => {
      const cache = new TaskCache('context-replan', true);
      const context = '选择第二项';
      const cacheKey = buildLocateCacheKey(prompt, context);
      const otherContextKey = buildLocateCacheKey(prompt, '选择第一项');
      cache.cache.caches = [
        { type: 'locate', prompt, cache: { xpaths: ['plain'] } },
        {
          type: 'locate',
          prompt: otherContextKey,
          cache: { xpaths: ['first'] },
        },
        { type: 'locate', prompt: cacheKey, cache: { xpaths: ['wrong'] } },
      ];
      cache.cacheOriginalLength = 3;
      // Consume the controls too: an incorrect stale key must not replace them.
      cache.matchLocateCache(prompt);
      cache.matchLocateCache(otherContextKey);
      taskExecutor.taskCache = cache;
      rs.mocked(standardPlan)
        .mockResolvedValueOnce({
          actions: [],
          shouldContinuePlanning: true,
        } as any)
        .mockResolvedValueOnce({
          actions: [],
          shouldContinuePlanning: false,
        } as any);
      rs.mocked(taskExecutor.convertPlanToExecutable)
        .mockResolvedValueOnce({
          tasks: [
            {
              type: 'Planning',
              subType: 'Locate',
              param: { prompt, userContext: context },
              executor: async ({ task }: ExecutorContext) => {
                expect(
                  cache.matchLocateCache(cacheKey)?.cacheContent.cache?.xpaths,
                ).toEqual(['wrong']);
                task.hitBy = { from: 'Cache', context: {} };
              },
            },
          ],
          yamlFlow: [],
        } as any)
        .mockResolvedValueOnce({
          tasks: [
            {
              type: 'Planning',
              subType: 'Locate',
              param: { prompt, userContext: context },
              executor: async () => {
                expect(cache.matchLocateCache(cacheKey)).toBeUndefined();
                cache.updateOrAppendCacheRecord({
                  type: 'locate',
                  prompt: cacheKey,
                  cache: { xpaths: ['correct'] },
                });
              },
            },
          ],
          yamlFlow: [],
        } as any);
      await taskExecutor.action('选择订单', planningModel(), defaultModel());
      expect(cache.cache.caches).toEqual([
        { type: 'locate', prompt, cache: { xpaths: ['plain'] } },
        {
          type: 'locate',
          prompt: otherContextKey,
          cache: { xpaths: ['first'] },
        },
        { type: 'locate', prompt: cacheKey, cache: { xpaths: ['correct'] } },
      ]);
    },
  );

  it.each([
    { limit: 0, reason: 'planning cycle limit (0)' },
    { limit: 10, reason: 'Too many errors in one planning loop' },
  ])(
    'records the AI Act stop reason after a failed action: %j',
    async ({ limit, reason }) => {
      const session = taskExecutor.createActionSession('Submit');
      rs.mocked(standardPlan).mockImplementation(async (_, opts) => {
        opts.conversationHistory.resetPendingFeedbackMessageIfExists();
        return {
          actions: [{ type: 'Tap', param: { locate: { prompt: 'Submit' } } }],
          log: 'Tap Submit',
          shouldContinuePlanning: true,
        };
      });
      rs.mocked(taskExecutor.convertPlanToExecutable).mockResolvedValue({
        tasks: [
          {
            type: 'Action Space',
            subType: 'Tap',
            executor: async () => {
              throw new Error('target lost');
            },
          },
        ],
      });

      await expect(
        taskExecutor.action(
          'Submit',
          planningModel(),
          defaultModel(),
          undefined,
          false,
          limit,
          'balance',
          undefined,
          undefined,
          undefined,
          { session },
        ),
      ).rejects.toMatchObject({
        message: expect.stringContaining(reason),
        task: { subType: 'Error' },
      });
      expect(session.getRunner().dump().tasks.slice(-3)).toMatchObject([
        { subType: 'Plan', status: 'finished' },
        { subType: 'Tap', status: 'failed', errorMessage: 'target lost' },
        {
          subType: 'Error',
          status: 'failed',
          errorMessage: expect.stringContaining(reason),
        },
      ]);
    },
  );

  it.each([
    { fails: false, limit: 1 },
    { fails: true, limit: 1 },
    { fails: false, limit: 0 },
  ])('records separate planning cycles: %j', async ({ fails, limit }) => {
    const runners: import('@/task-runner').TaskRunner[] = [];
    const executor = new TaskExecutor(mockInterface, mockService, {
      getDefaultModelRuntime: () => ({
        ...defaultModel(),
        adapter: {
          ...defaultModel().adapter,
          planning: {
            ...defaultModel().adapter.planning,
            kind: 'custom',
            planFn: fallback,
          },
        },
      }),
      replanningCycleLimit: limit,
      actionSpace: emptyParamActionSpace,
      hooks: {
        onExecutionCreated: (runner) => {
          runners.push(runner);
        },
      },
    });
    const convert = rs
      .spyOn(executor, 'convertPlanToExecutable')
      .mockResolvedValue({ tasks: [], yamlFlow: [] } as any);
    const usageFields = {
      prompt_tokens: undefined,
      completion_tokens: undefined,
      cached_input: undefined,
      time_cost: undefined,
      model_description: undefined,
      response_model_name: undefined,
      intent: undefined,
      slot: undefined,
      request_id: undefined,
    };
    const fallback = rs.fn(async () => {
      if (fails) {
        throw new Error('Default planner unavailable');
      }
      return {
        actions: [],
        log: 'Default planner finished',
        rawResponse: 'default response',
        usage: {
          ...usageFields,
          model_name: 'default-model',
          total_tokens: 20,
        },
        shouldContinuePlanning: false,
        finalizeSuccess: true,
        finalizeMessage: 'done',
      };
    });
    const base = planningModel();
    const runtime = {
      ...base,
      adapter: {
        ...base.adapter,
        planning: {
          ...base.adapter.planning,
          kind: 'custom' as const,
          planFn: async () => ({
            actions: [],
            log: 'Jev selected delegate:Input',
            rawResponse: 'jev response',
            usage: { ...usageFields, model_name: 'jev', total_tokens: 10 },
            shouldContinuePlanning: true,
            delegation: { reason: 'Input needs the default model' },
          }),
        },
      },
    };
    const pending = executor.action('Fill the form', runtime, defaultModel());
    if (limit === 0) {
      await expect(pending).rejects.toThrow('planning cycle limit (0)');
      expect(fallback).not.toHaveBeenCalled();
      expect(convert).not.toHaveBeenCalled();
      expect(
        runners[0].tasks.filter((task) => task.subType === 'Plan'),
      ).toHaveLength(1);
      return;
    }
    if (fails) {
      await expect(pending).rejects.toThrow('Default planner unavailable');
      expect(convert).not.toHaveBeenCalled();
    } else {
      await pending;
      expect(convert).toHaveBeenCalledTimes(1);
    }
    const plans = runners[0].tasks.filter((task) => task.subType === 'Plan');
    expect(plans).toHaveLength(2);
    expect(plans[0]).toMatchObject({
      status: 'finished',
      output: { actions: [], log: 'Jev selected delegate:Input' },
      usages: [
        { usage: { model_name: 'jev', total_tokens: 10, intent: 'planning' } },
      ],
      log: { rawResponse: 'jev response' },
    });
    expect(plans[1].status).toBe(fails ? 'failed' : 'finished');
    if (!fails) {
      expect(plans[1]).toMatchObject({
        output: { log: 'Default planner finished', output: 'done' },
        usages: [{ usage: { model_name: 'default-model', total_tokens: 20 } }],
        log: { rawResponse: 'default response' },
      });
      expect(plans[0].timing?.callAiEnd).toBeLessThanOrEqual(
        plans[1].timing?.callAiStart!,
      );
    }
    expect(fallback).toHaveBeenCalledTimes(1);
  });
  it.each([false, true])(
    'uses the normal planner entry and returns to the configured model (custom default: %s)',
    async (customDefault) => {
      const historySeen: unknown[] = [];
      const url = 'https://example.com/reference.png';
      const images = [
        { name: 'previous', url },
        { name: 'same image', url },
      ];
      rs.mocked(preProcessImageUrl).mockImplementation(
        async (source, convert) => (convert ? validBase64Image : source),
      );
      const fallback = rs.fn(async (_instruction, options) => {
        expect(_instruction.text).toBe('Fill the form');
        expect(_instruction.referenceImages).toEqual(images);
        expect(options.actionSpace).toEqual(emptyParamActionSpace);
        expect(options.includeLocateInPlanning).toBe(false);
        expect(options.planningAdvice).toContain(
          'action "Noop". This suggestion',
        );
        expect(options.planningAdvice).toContain('advisory only');
        expect(options.modelRuntime).toMatchObject({
          config: {
            modelName: 'default-model',
            slot: 'default',
            intent: 'planning',
          },
          modelFallback: {
            requestedModel: 'planning-model',
            requestedSlot: 'planning',
            taskType: 'planning',
            reason: 'Generated input needed',
          },
        });
        historySeen.push(options.conversationHistory);
        expect(options.conversationHistory.pendingFeedbackMessage).toBe(
          'Original feedback',
        );
        return {
          actions: [],
          log: 'Default step',
          shouldContinuePlanning: true,
        };
      });
      rs.mocked(standardPlan).mockImplementation(fallback);
      const base = planningModel();
      const planFn = rs
        .fn()
        .mockImplementationOnce(async (_instruction, options) => {
          historySeen.push(options.conversationHistory);
          options.conversationHistory.pendingFeedbackMessage =
            'Original feedback';
          return {
            actions: [],
            log: 'Delegate',
            delegation: {
              reason: 'Generated input needed',
              suggestedAction: 'Noop',
            },
            shouldContinuePlanning: true,
          };
        })
        .mockResolvedValueOnce({
          actions: [],
          log: 'Complete',
          shouldContinuePlanning: false,
        });
      const executor = new TaskExecutor(mockInterface, mockService, {
        getDefaultModelRuntime: () => ({
          ...defaultModel(),
          adapter: {
            ...base.adapter,
            planning: customDefault
              ? { ...base.adapter.planning, kind: 'custom', planFn: fallback }
              : base.adapter.planning,
          },
        }),
        replanningCycleLimit: 2,
        actionSpace: emptyParamActionSpace,
      });
      rs.spyOn(executor, 'convertPlanToExecutable').mockResolvedValue({
        tasks: [],
        yamlFlow: [],
      } as any);
      const result = await executor.action(
        { prompt: 'Fill the form', images },
        {
          ...base,
          config: { ...base.config, modelFamily: 'jev' },
          adapter: {
            ...base.adapter,
            planning: { ...base.adapter.planning, kind: 'custom', planFn },
          },
        },
        defaultModel(),
      );
      expect(
        result.runner.tasks
          .filter((task) => task.subType === 'Plan')
          .map((task) => task.output.log),
      ).toEqual(['Delegate', 'Default step', 'Complete']);
      expect(planFn).toHaveBeenCalledTimes(2);
      for (const [instruction] of planFn.mock.calls) {
        expect(instruction.referenceImages).toEqual(
          images.map((image) => ({ ...image, url: validBase64Image })),
        );
      }
      expect(
        rs
          .mocked(preProcessImageUrl)
          .mock.calls.filter(([source, convert]) => source === url && convert),
      ).toHaveLength(1);
      expect(fallback).toHaveBeenCalledTimes(1);
      expect(historySeen[0]).toBe(historySeen[1]);
    },
  );

  it.each([
    {
      effort: 'balance' as const,
      useDefaultAsPlanning: true,
      expectedIncludeLocateInPlanning: true,
      expectedImagesIncludeCount: 1,
    },
    {
      effort: 'balance' as const,
      useDefaultAsPlanning: false,
      expectedIncludeLocateInPlanning: false,
      expectedImagesIncludeCount: 1,
    },
    {
      effort: 'fast' as const,
      useDefaultAsPlanning: true,
      expectedIncludeLocateInPlanning: true,
      expectedImagesIncludeCount: 1,
    },
    {
      effort: 'deepThink' as const,
      useDefaultAsPlanning: true,
      expectedIncludeLocateInPlanning: false,
      expectedImagesIncludeCount: 2,
    },
  ])(
    'derives planning options for $effort effort',
    async ({
      effort,
      useDefaultAsPlanning,
      expectedIncludeLocateInPlanning,
      expectedImagesIncludeCount,
    }) => {
      rs.mocked(standardPlan).mockResolvedValue({
        actions: [],
        yamlFlow: [],
        shouldContinuePlanning: false,
        log: '',
        rawResponse: '',
        finalizeSuccess: true,
        finalizeMessage: 'done',
      });

      const resolvedPlanningModel = useDefaultAsPlanning
        ? defaultModel()
        : planningModel();
      const result = await taskExecutor.action(
        'prompt',
        resolvedPlanningModel,
        defaultModel(),
        undefined,
        undefined,
        undefined,
        effort,
      );

      expect(standardPlan).toHaveBeenCalledWith(
        { text: 'prompt', referenceImages: [] },
        expect.objectContaining({
          effort,
          includeLocateInPlanning: expectedIncludeLocateInPlanning,
          imagesIncludeCount: expectedImagesIncludeCount,
        }),
      );
      expect(result.runner.tasks[0].param).toEqual(
        expect.objectContaining({ effort }),
      );
    },
  );

  it.each([
    { effort: 'balance' as const, differentKey: false, expected: true },
    {
      effort: 'balance' as const,
      endpoint: 'https://example.com/v1/systemone',
      differentBaseURL: true,
      expected: true,
    },
    {
      effort: 'balance' as const,
      endpoint: 'https://example.com/v2/systemone',
      expected: false,
    },
    { effort: 'deepThink' as const, differentKey: false, expected: false },
    { effort: 'balance' as const, differentKey: true, expected: true },
    { effort: 'balance' as const, differentModel: true, expected: false },
    { effort: 'balance' as const, differentBaseURL: true, expected: false },
    { effort: 'balance' as const, differentFamily: true, expected: false },
    { effort: 'balance' as const, generativeLocate: true, expected: false },
  ])(
    'combines matching Jev configurations: %j',
    async ({
      effort,
      differentKey,
      differentModel,
      differentBaseURL,
      differentFamily,
      generativeLocate,
      endpoint,
      expected,
    }) => {
      const planFn = rs.fn().mockResolvedValue({
        actions: [],
        log: '',
        shouldContinuePlanning: false,
        finalizeSuccess: true,
      });
      const planning = getModelRuntime({
        ...defaultModel().config,
        modelFamily: 'jev',
        modelName: 'jev-test',
        openaiApiKey: 'planning-key',
        openaiBaseURL: 'https://example.com/v1',
        slot: 'planning',
        intent: 'planning',
      });
      const locate = getModelRuntime({
        ...planning.config,
        openaiApiKey: differentKey ? 'other-key' : 'planning-key',
        slot: 'locate',
        intent: 'locate',
      });
      const locateRuntime = {
        ...locate,
        config: {
          ...locate.config,
          endpoint,
          modelName: differentModel ? 'another-jev' : locate.config.modelName,
          openaiBaseURL: differentBaseURL
            ? 'https://other.example.com/v1'
            : locate.config.openaiBaseURL,
          modelFamily: differentFamily
            ? defaultModel().config.modelFamily
            : locate.config.modelFamily,
        },
        adapter: generativeLocate ? defaultModel().adapter : locate.adapter,
      };
      await taskExecutor.action(
        'prompt',
        {
          ...planning,
          adapter: {
            ...planning.adapter,
            planning: { ...planning.adapter.planning, kind: 'custom', planFn },
          },
        },
        locateRuntime,
        undefined,
        undefined,
        undefined,
        effort,
      );
      expect(planFn).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ includeLocateInPlanning: expected }),
      );
    },
  );

  it('stores raw aiAct context while rendering it for the planning model', async () => {
    rs.mocked(standardPlan).mockResolvedValue({
      actions: [],
      yamlFlow: [],
      shouldContinuePlanning: false,
      log: '',
      rawResponse: '',
      finalizeSuccess: true,
      finalizeMessage: 'done',
    });

    const result = await taskExecutor.action(
      'prompt',
      planningModel(),
      defaultModel(),
      'Use checkout rules.',
    );

    expect(standardPlan).toHaveBeenCalledWith(
      { text: 'prompt', referenceImages: [] },
      expect.objectContaining({
        userContext: 'Use checkout rules.',
      }),
    );
    expect(result.runner.tasks[0].param).toEqual(
      expect.objectContaining({ userContext: 'Use checkout rules.' }),
    );
  });

  it('registers aiAct reference images when the execution is created', async () => {
    rs.mocked(standardPlan).mockResolvedValue({
      actions: [],
      yamlFlow: [],
      shouldContinuePlanning: false,
      log: '',
      rawResponse: '',
      finalizeSuccess: true,
      finalizeMessage: 'done',
    });

    const result = await taskExecutor.action(
      {
        prompt: 'compare with the reference image',
        images: [{ name: 'reference', url: validBase64Image }],
      },
      planningModel(),
      defaultModel(),
    );

    expect(result.runner.dump().getReferenceImageUrls()).toEqual([
      validBase64Image,
    ]);
  });

  it.each(['balance', 'deepThink'] as const)(
    'passes aiAct reference images to independent locating with %s effort',
    async (effort) => {
      const tap = {
        name: 'Tap',
        description: 'tap target',
        paramSchema: z.object({ locate: getMidsceneLocationSchema() }),
        delayBeforeRunner: 0,
        delayAfterRunner: 0,
        call: rs.fn(),
      };
      const locate = rs.fn().mockResolvedValue({
        element: {
          center: [50, 50],
          rect: { left: 40, top: 40, width: 20, height: 20 },
          description: 'target icon',
        },
      });
      mockService.locate = locate;
      rs.mocked(mockInterface.actionSpace).mockReturnValue([tap]);
      const executor = new TaskExecutor(mockInterface, mockService, {
        getDefaultModelRuntime: defaultModel,
        replanningCycleLimit: 1,
        actionSpace: [tap],
      });
      rs.mocked(standardPlan).mockResolvedValue({
        actions: [
          { type: 'Tap', param: { locate: { prompt: 'target icon' } } },
        ],
        yamlFlow: [],
        shouldContinuePlanning: false,
        log: '',
        rawResponse: '',
      });
      const images = [{ name: 'target', url: 'https://example.com/icon.png' }];

      await executor.action(
        {
          prompt: 'Click the matching icon',
          images,
          convertHttpImage2Base64: true,
        },
        effort === 'deepThink' ? defaultModel() : planningModel(),
        defaultModel(),
        undefined,
        undefined,
        undefined,
        effort,
      );

      expect(locate).toHaveBeenCalledTimes(1);
      expect(locate).toHaveBeenCalledWith(
        expect.objectContaining({
          prompt: {
            prompt: 'target icon',
            images,
            convertHttpImage2Base64: true,
          },
        }),
        expect.any(Object),
        expect.any(Object),
        undefined,
      );
      expect(tap.call).toHaveBeenCalledTimes(1);
    },
  );

  it('prepares aiAct reference images once across replanning cycles', async () => {
    rs.mocked(standardPlan)
      .mockResolvedValueOnce({
        actions: [],
        yamlFlow: [],
        shouldContinuePlanning: true,
        log: 'continue',
        rawResponse: '',
      })
      .mockResolvedValueOnce({
        actions: [],
        yamlFlow: [],
        shouldContinuePlanning: false,
        log: '',
        rawResponse: '',
        finalizeSuccess: true,
        finalizeMessage: 'done',
      });

    await taskExecutor.action(
      {
        prompt: 'compare with the reference image',
        images: [{ name: 'reference', url: 'https://example.com/image.png' }],
        convertHttpImage2Base64: true,
      },
      planningModel(),
      defaultModel(),
    );

    expect(preProcessImageUrl).toHaveBeenCalledTimes(1);
    expect(standardPlan).toHaveBeenCalledTimes(2);
    expect(standardPlan).toHaveBeenNthCalledWith(
      2,
      {
        text: 'compare with the reference image',
        referenceImages: [
          {
            name: 'reference',
            url: 'prepared:https://example.com/image.png',
          },
        ],
      },
      expect.any(Object),
    );
  });

  it('should isolate conversation history between concurrent action calls', async () => {
    const waitForBothCalls = createDeferred();
    const releasePlans = createDeferred();

    const seenHistories: any[] = [];

    rs.mocked(standardPlan).mockImplementation(
      async (_instruction, opts: any) => {
        seenHistories.push(opts.conversationHistory);
        if (seenHistories.length === 2) {
          waitForBothCalls.resolve();
        }

        if (seenHistories.length < 2) {
          await releasePlans.promise;
        }

        return {
          actions: [],
          yamlFlow: [],
          shouldContinuePlanning: false,
          log: '',
          rawResponse: '',
          finalizeSuccess: true,
          finalizeMessage: 'done',
        };
      },
    );

    const actionPromiseA = taskExecutor.action(
      'first prompt',
      planningModel(),
      defaultModel(),
    );
    const actionPromiseB = taskExecutor.action(
      'second prompt',
      planningModel(),
      defaultModel(),
    );

    await waitForBothCalls.promise;
    expect(seenHistories).toHaveLength(2);
    expect(seenHistories[0]).not.toBe(seenHistories[1]);

    releasePlans.resolve();
    await Promise.all([actionPromiseA, actionPromiseB]);
  });

  it('isolates aiAct progress between concurrent action calls on one executor', async () => {
    // Two concurrent action() calls share one executor. Call A is held mid-
    // action while call B runs to completion (and tears down its own batch
    // state). The per-call reporter must stay isolated so A still reports its
    // own action_done with its own plan limit after B finishes.
    const aInBatch = createDeferred();
    const releaseA = createDeferred();

    const progress: Array<{
      phase: string;
      name?: string;
      planLimit?: number;
    }> = [];

    const taskExecutorLocal = new TaskExecutor(mockInterface, mockService, {
      getDefaultModelRuntime: defaultModel,
      replanningCycleLimit: 1,
      actionSpace: emptyParamActionSpace,
      hooks: {
        onProgress: async (_scope, phase, data) => {
          const payload = (data ?? {}) as Record<string, any>;
          progress.push({
            phase,
            name: payload.action?.name,
            planLimit: payload.planLimit,
          });
        },
      },
    });

    rs.mocked(standardPlan).mockImplementation(async (instruction: any) => {
      // Gate B's plan until A is executing inside its action batch, so the
      // two batches are guaranteed to overlap.
      if (instruction.text === 'B') {
        await aInBatch.promise;
      }
      return {
        actions: [
          { type: instruction.text === 'A' ? 'TapA' : 'TapB', param: {} },
        ],
        yamlFlow: [],
        shouldContinuePlanning: false,
        log: '',
        rawResponse: '',
        finalizeSuccess: true,
        finalizeMessage: 'done',
      } as any;
    });

    rs.spyOn(taskExecutorLocal, 'convertPlanToExecutable').mockImplementation(
      (async (plans: any[]) => {
        const type = plans[0]?.type;
        if (type === 'TapA') {
          return {
            tasks: [
              {
                type: 'Action Space',
                subType: 'TapA',
                param: {},
                executor: async () => {
                  aInBatch.resolve();
                  await releaseA.promise;
                  return undefined;
                },
              },
            ],
            yamlFlow: [],
          };
        }
        return {
          tasks: [
            {
              type: 'Action Space',
              subType: 'TapB',
              param: {},
              executor: async () => undefined,
            },
          ],
          yamlFlow: [],
        };
      }) as any,
    );

    const promiseA = taskExecutorLocal.action(
      'A',
      planningModel(),
      defaultModel(),
      undefined,
      undefined,
      5,
    );
    const promiseB = taskExecutorLocal.action(
      'B',
      planningModel(),
      defaultModel(),
      undefined,
      undefined,
      9,
    );

    // B completes (and tears down its batch) while A is still blocked.
    await promiseB;
    releaseA.resolve();
    await promiseA;

    const tapA = progress.filter((event) => event.name === 'TapA');
    const tapB = progress.filter((event) => event.name === 'TapB');

    // A's action_done survives B's teardown, and each call keeps its own limit.
    expect(tapA.map((event) => event.phase)).toEqual([
      'plan_action',
      'action_running',
      'action_done',
    ]);
    expect(tapA.every((event) => event.planLimit === 5)).toBe(true);
    expect(tapB.map((event) => event.phase)).toEqual([
      'plan_action',
      'action_running',
      'action_done',
    ]);
    expect(tapB.every((event) => event.planLimit === 9)).toBe(true);
  });

  it('emits semantic aiAct progress events from planning and action execution', async () => {
    const progressEvents: string[] = [];
    const progressScopes = new Set<string>();
    taskExecutor = new TaskExecutor(mockInterface, mockService, {
      getDefaultModelRuntime: defaultModel,
      replanningCycleLimit: 3,
      actionSpace: emptyParamActionSpace,
      hooks: {
        // The executor is a pure producer: it publishes (scope, phase, data)
        // and the bus stamps the sequence. aiAct is just a scope; the
        // structured payload lives in `data`.
        onProgress: async (scope, phase, data) => {
          progressScopes.add(scope);
          const payload = (data ?? {}) as Record<string, any>;
          const semantic =
            payload.output ??
            payload.log ??
            payload.thought ??
            payload.error ??
            payload.prompt;
          progressEvents.push(
            [
              phase,
              payload.planIndex,
              payload.planLimit,
              semantic,
              payload.action?.name,
              payload.durationMs === undefined
                ? undefined
                : Math.round(payload.durationMs),
            ]
              .filter((item) => item !== undefined)
              .join('|'),
          );
        },
      },
    });

    rs.mocked(standardPlan).mockResolvedValue({
      actions: [
        {
          type: 'Noop',
          param: {},
        },
      ],
      yamlFlow: [],
      shouldContinuePlanning: false,
      log: 'Need to run the noop action.',
      rawResponse: '',
      finalizeSuccess: true,
      finalizeMessage: 'Noop done.',
    });
    rs.spyOn(taskExecutor, 'convertPlanToExecutable').mockResolvedValue({
      tasks: [
        {
          type: 'Action Space',
          subType: 'Noop',
          executor: async () => undefined,
        },
      ],
      yamlFlow: [],
    } as any);

    await taskExecutor.action('run noop', planningModel(), defaultModel());

    expect(progressEvents).toEqual([
      'start|3|run noop',
      'plan_thinking|1|3',
      'plan_planned|1|3|Need to run the noop action.',
      'plan_action|1|3|Noop',
      'action_running|1|3|Noop',
      expect.stringMatching(/^action_done\|1\|3\|Noop\|\d+$/),
      'complete|1|3|Noop done.',
    ]);
    // Every event flows through the generic bus tagged with the aiAct scope.
    expect([...progressScopes]).toEqual(['aiAct']);
  });

  it('should use device-local formatted time for replanning feedback', async () => {
    const seenPendingFeedback: string[] = [];
    mockInterface.getDeviceLocalTimeString = rs
      .fn()
      .mockResolvedValue('2023-10-15 15:37:00 (YYYY-MM-DD HH:mm:ss)');
    taskExecutor = new TaskExecutor(mockInterface, mockService, {
      getDefaultModelRuntime: defaultModel,
      replanningCycleLimit: 1,
      actionSpace: emptyParamActionSpace,
      useDeviceTime: true,
    });
    rs.spyOn(taskExecutor, 'convertPlanToExecutable').mockResolvedValue({
      tasks: [],
      yamlFlow: [],
    } as any);

    rs.mocked(standardPlan)
      .mockImplementationOnce(async (_instruction, opts: any) => {
        seenPendingFeedback.push(
          opts.conversationHistory.pendingFeedbackMessage,
        );
        opts.conversationHistory.resetPendingFeedbackMessageIfExists();
        return {
          actions: [],
          yamlFlow: [],
          shouldContinuePlanning: true,
          log: 'first plan',
          rawResponse: '',
        };
      })
      .mockImplementationOnce(async (_instruction, opts: any) => {
        seenPendingFeedback.push(
          opts.conversationHistory.pendingFeedbackMessage,
        );
        opts.conversationHistory.resetPendingFeedbackMessageIfExists();
        return {
          actions: [],
          yamlFlow: [],
          shouldContinuePlanning: false,
          log: '',
          rawResponse: '',
          finalizeSuccess: true,
          finalizeMessage: 'done',
        };
      });

    await taskExecutor.action('prompt', planningModel(), defaultModel());

    expect(mockInterface.getDeviceLocalTimeString).toHaveBeenCalledWith(
      undefined,
    );
    expect(seenPendingFeedback).toEqual([
      '',
      'Current time: 2023-10-15 15:37:00 (YYYY-MM-DD HH:mm:ss)',
    ]);
  });

  it('should pass RunAdbShell planning feedback into the next planning request', async () => {
    const seenPendingFeedback: string[] = [];
    const planningFeedback = `RunAdbShell returned stdout. The stdout may indicate success or failure.
Command: settings get system screen_brightness
Stdout:
0`;

    rs.spyOn(taskExecutor, 'convertPlanToExecutable')
      .mockResolvedValueOnce({
        tasks: [
          {
            type: 'Action Space',
            subType: 'RunAdbShell',
            param: { command: 'settings get system screen_brightness' },
            executor: async (context: ExecutorContext) => {
              context.task.planningFeedback = planningFeedback;
              return {
                output: '0',
              };
            },
          },
        ],
        yamlFlow: [],
      } as any)
      .mockResolvedValue({
        tasks: [],
        yamlFlow: [],
      } as any);

    rs.mocked(standardPlan)
      .mockImplementationOnce(async (_instruction, opts: any) => {
        seenPendingFeedback.push(
          opts.conversationHistory.pendingFeedbackMessage,
        );
        opts.conversationHistory.resetPendingFeedbackMessageIfExists();
        return {
          actions: [
            {
              type: 'RunAdbShell',
              param: { command: 'settings get system screen_brightness' },
              thought: 'read brightness state from adb shell',
            },
          ],
          yamlFlow: [],
          shouldContinuePlanning: true,
          log: 'first plan',
          rawResponse: '',
        };
      })
      .mockImplementationOnce(async (_instruction, opts: any) => {
        seenPendingFeedback.push(
          opts.conversationHistory.pendingFeedbackMessage,
        );
        opts.conversationHistory.resetPendingFeedbackMessageIfExists();
        return {
          actions: [],
          yamlFlow: [],
          shouldContinuePlanning: false,
          log: '',
          rawResponse: '',
          finalizeSuccess: true,
          finalizeMessage: 'done',
        };
      });

    await taskExecutor.action(
      'check brightness with adb shell',
      planningModel(),
      defaultModel(),
    );

    expect(seenPendingFeedback[0]).toBe('');
    expect(seenPendingFeedback[1]).toContain(planningFeedback);
  });

  it('should use the default feedback limit unless a task requests a larger limit', async () => {
    const seenPendingFeedback: string[] = [];
    const longFeedback = 'x'.repeat(600);
    const structuredFeedback = 'y'.repeat(11_000);
    const boundedFeedback = 'z'.repeat(800);

    rs.spyOn(taskExecutor, 'convertPlanToExecutable')
      .mockResolvedValueOnce({
        tasks: [
          {
            type: 'Action Space',
            subType: 'RunAdbShell',
            param: { command: 'cat big-file' },
            executor: async (context: ExecutorContext) => {
              context.task.planningFeedback = longFeedback;
              return {
                output: longFeedback,
              };
            },
          },
          {
            type: 'Action Space',
            subType: 'BoundedFeedback',
            param: {},
            planningFeedbackMaxLength: 700,
            executor: async (context: ExecutorContext) => {
              context.task.planningFeedback = boundedFeedback;
              return {
                output: boundedFeedback,
              };
            },
          },
          {
            type: 'Action Space',
            subType: 'StructuredFeedback',
            param: {},
            planningFeedbackMaxLength: 'unlimited',
            executor: async (context: ExecutorContext) => {
              context.task.planningFeedback = structuredFeedback;
              return {
                output: structuredFeedback,
              };
            },
          },
        ],
        yamlFlow: [],
      } as any)
      .mockResolvedValue({
        tasks: [],
        yamlFlow: [],
      } as any);

    rs.mocked(standardPlan)
      .mockImplementationOnce(async (_instruction, opts: any) => {
        seenPendingFeedback.push(
          opts.conversationHistory.pendingFeedbackMessage,
        );
        opts.conversationHistory.resetPendingFeedbackMessageIfExists();
        return {
          actions: [
            {
              type: 'RunAdbShell',
              param: { command: 'cat big-file' },
              thought: 'read a large file',
            },
          ],
          yamlFlow: [],
          shouldContinuePlanning: true,
          log: 'first plan',
          rawResponse: '',
        };
      })
      .mockImplementationOnce(async (_instruction, opts: any) => {
        seenPendingFeedback.push(
          opts.conversationHistory.pendingFeedbackMessage,
        );
        opts.conversationHistory.resetPendingFeedbackMessageIfExists();
        return {
          actions: [],
          yamlFlow: [],
          shouldContinuePlanning: false,
          log: '',
          rawResponse: '',
          finalizeSuccess: true,
          finalizeMessage: 'done',
        };
      });

    await taskExecutor.action(
      'read big file with adb shell',
      planningModel(),
      defaultModel(),
    );

    expect(seenPendingFeedback[1]).toContain('x'.repeat(500));
    expect(seenPendingFeedback[1]).not.toContain('x'.repeat(600));
    expect(seenPendingFeedback[1]).toContain(
      '...[truncated, 100 more characters]',
    );
    expect(seenPendingFeedback[1]).toContain(structuredFeedback);
    expect(seenPendingFeedback[1]).toContain('z'.repeat(700));
    expect(seenPendingFeedback[1]).not.toContain(boundedFeedback);
  });

  it('should collect all planning feedback instead of the final task output', async () => {
    const seenPendingFeedback: string[] = [];
    rs.setSystemTime(new Date(2023, 9, 15, 8, 30, 0));
    const firstPlanningFeedback = `RunAdbShell returned stdout. The stdout may indicate success or failure.
Command: settings get system screen_brightness
Stdout:
0`;
    const secondPlanningFeedback = `RunAdbShell returned stdout. The stdout may indicate success or failure.
Command: settings get system screen_off_timeout
Stdout:
30000`;
    const thirdPlanningFeedback = `RunAdbShell returned stdout. The stdout may indicate success or failure.
Command: dumpsys window
Stdout:
mCurrentFocus=Window{abc}`;
    const finalActionOutput = 'tap-output';

    rs.spyOn(taskExecutor, 'convertPlanToExecutable')
      .mockResolvedValueOnce({
        tasks: [
          {
            type: 'Action Space',
            subType: 'RunAdbShell',
            param: { command: 'settings get system screen_brightness' },
            executor: async (context: ExecutorContext) => {
              context.task.planningFeedback = firstPlanningFeedback;
              return {
                output: '0',
              };
            },
          },
          {
            type: 'Action Space',
            subType: 'RunAdbShell',
            param: { command: 'settings get system screen_off_timeout' },
            executor: async (context: ExecutorContext) => {
              context.task.planningFeedback = secondPlanningFeedback;
              return {
                output: '30000',
              };
            },
          },
          {
            type: 'Action Space',
            subType: 'RunAdbShell',
            param: { command: 'dumpsys window' },
            executor: async (context: ExecutorContext) => {
              context.task.planningFeedback = thirdPlanningFeedback;
              return {
                output: 'mCurrentFocus=Window{abc}',
              };
            },
          },
          {
            type: 'Action Space',
            subType: 'Tap',
            param: { x: 10, y: 20 },
            executor: async () => ({
              output: finalActionOutput,
            }),
          },
        ],
        yamlFlow: [],
      } as any)
      .mockResolvedValue({
        tasks: [],
        yamlFlow: [],
      } as any);

    rs.mocked(standardPlan)
      .mockImplementationOnce(async (_instruction, opts: any) => {
        seenPendingFeedback.push(
          opts.conversationHistory.pendingFeedbackMessage,
        );
        opts.conversationHistory.resetPendingFeedbackMessageIfExists();
        return {
          actions: [
            {
              type: 'RunAdbShell',
              param: { command: 'settings get system screen_brightness' },
              thought: 'read brightness state from adb shell',
            },
            {
              type: 'RunAdbShell',
              param: { command: 'settings get system screen_off_timeout' },
              thought: 'read screen timeout state from adb shell',
            },
            {
              type: 'RunAdbShell',
              param: { command: 'dumpsys window' },
              thought: 'read current focus from adb shell',
            },
            {
              type: 'Tap',
              param: { x: 10, y: 20 },
              thought: 'tap after adb shell',
            },
          ],
          yamlFlow: [],
          shouldContinuePlanning: true,
          log: 'first plan',
          rawResponse: '',
        };
      })
      .mockImplementationOnce(async (_instruction, opts: any) => {
        seenPendingFeedback.push(
          opts.conversationHistory.pendingFeedbackMessage,
        );
        opts.conversationHistory.resetPendingFeedbackMessageIfExists();
        return {
          actions: [],
          yamlFlow: [],
          shouldContinuePlanning: false,
          log: '',
          rawResponse: '',
          finalizeSuccess: true,
          finalizeMessage: 'done',
        };
      });

    await taskExecutor.action(
      'check brightness',
      planningModel(),
      defaultModel(),
    );

    expect(
      seenPendingFeedback[1],
    ).toBe(`Time: 2023-10-15 08:30:00 (YYYY-MM-DD HH:mm:ss), ${firstPlanningFeedback}

${secondPlanningFeedback}

${thirdPlanningFeedback}`);
    expect(seenPendingFeedback[1]).not.toContain(finalActionOutput);
  });

  it('should not pass empty planning feedback into the next planning request', async () => {
    const seenPendingFeedback: string[] = [];
    taskExecutor = new TaskExecutor(mockInterface, mockService, {
      getDefaultModelRuntime: defaultModel,
      replanningCycleLimit: 1,
      actionSpace: [],
    });
    rs.spyOn(taskExecutor, 'convertPlanToExecutable')
      .mockResolvedValueOnce({
        tasks: [
          {
            type: 'Action Space',
            subType: 'WriteState',
            param: { key: 'clipboard' },
            executor: async (context: ExecutorContext) => {
              context.task.planningFeedback = '';
              return {
                output: '',
              };
            },
          },
        ],
        yamlFlow: [],
      } as any)
      .mockResolvedValue({
        tasks: [],
        yamlFlow: [],
      } as any);

    rs.mocked(standardPlan)
      .mockImplementationOnce(async (_instruction, opts: any) => {
        seenPendingFeedback.push(
          opts.conversationHistory.pendingFeedbackMessage,
        );
        opts.conversationHistory.resetPendingFeedbackMessageIfExists();
        return {
          actions: [
            {
              type: 'WriteState',
              param: { key: 'clipboard' },
              thought: 'write state',
            },
          ],
          yamlFlow: [],
          shouldContinuePlanning: true,
          log: 'first plan',
          rawResponse: '',
        };
      })
      .mockImplementationOnce(async (_instruction, opts: any) => {
        seenPendingFeedback.push(
          opts.conversationHistory.pendingFeedbackMessage,
        );
        opts.conversationHistory.resetPendingFeedbackMessageIfExists();
        return {
          actions: [],
          yamlFlow: [],
          shouldContinuePlanning: false,
          log: '',
          rawResponse: '',
          finalizeSuccess: true,
          finalizeMessage: 'done',
        };
      });

    await taskExecutor.action(
      'copy clipboard',
      planningModel(),
      defaultModel(),
    );

    expect(seenPendingFeedback[1]).not.toContain('WriteState');
  });

  it('should fall back to runtime time instead of device timestamp when device-local time is unavailable', async () => {
    rs.useFakeTimers();
    rs.setSystemTime(new Date(2023, 9, 15, 8, 30, 0));

    const seenPendingFeedback: string[] = [];
    taskExecutor = new TaskExecutor(mockInterface, mockService, {
      getDefaultModelRuntime: defaultModel,
      replanningCycleLimit: 1,
      actionSpace: emptyParamActionSpace,
      useDeviceTime: true,
    });
    rs.spyOn(taskExecutor, 'convertPlanToExecutable').mockResolvedValue({
      tasks: [],
      yamlFlow: [],
    } as any);

    rs.mocked(standardPlan)
      .mockImplementationOnce(async (_instruction, opts: any) => {
        seenPendingFeedback.push(
          opts.conversationHistory.pendingFeedbackMessage,
        );
        opts.conversationHistory.resetPendingFeedbackMessageIfExists();
        return {
          actions: [],
          yamlFlow: [],
          shouldContinuePlanning: true,
          log: 'first plan',
          rawResponse: '',
        };
      })
      .mockImplementationOnce(async (_instruction, opts: any) => {
        seenPendingFeedback.push(
          opts.conversationHistory.pendingFeedbackMessage,
        );
        opts.conversationHistory.resetPendingFeedbackMessageIfExists();
        return {
          actions: [],
          yamlFlow: [],
          shouldContinuePlanning: false,
          log: '',
          rawResponse: '',
          finalizeSuccess: true,
          finalizeMessage: 'done',
        };
      });

    await taskExecutor.action('prompt', planningModel(), defaultModel());

    expect(seenPendingFeedback).toEqual([
      '',
      'Current time: 2023-10-15 08:30:00 (YYYY-MM-DD HH:mm:ss)',
    ]);
  });
});
