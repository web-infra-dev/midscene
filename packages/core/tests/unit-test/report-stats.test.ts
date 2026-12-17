import { describe, expect, it } from '@rstest/core';
import { collectReportSummary } from '../../src/report-stats';
import {
  collectTestRunReportMetrics,
  sumTestRunReportMetrics,
} from '../../src/test-runner/reporting/metrics';
import type {
  AIUsageInfo,
  ExecutionTask,
  IReportActionDump,
} from '../../src/types';

function createUsage(overrides: Partial<AIUsageInfo>): AIUsageInfo {
  return {
    prompt_tokens: undefined,
    completion_tokens: undefined,
    total_tokens: undefined,
    cached_input: undefined,
    time_cost: undefined,
    model_name: undefined,
    model_description: undefined,
    response_model_name: undefined,
    intent: undefined,
    slot: undefined,
    request_id: undefined,
    ...overrides,
  };
}

function createTask(overrides: Partial<ExecutionTask> = {}): ExecutionTask {
  return {
    taskId: 'task',
    type: 'Log',
    status: 'finished',
    executor: async () => {},
    ...overrides,
  };
}

function createReport(
  tasks: ExecutionTask[],
): Pick<IReportActionDump, 'executions'> {
  return {
    executions: [
      {
        logTime: 100,
        name: 'execution',
        tasks,
      },
    ],
  };
}

describe('collectReportSummary', () => {
  it('retains per-model usage through metric aggregation without double-counting cached input', () => {
    const collect = (model: string) =>
      collectTestRunReportMetrics(
        createReport([
          createTask({
            usages: [
              {
                usage: createUsage({
                  model_name: model,
                  prompt_tokens: 100,
                  completion_tokens: 20,
                  cached_input: 80,
                  total_tokens: 120,
                  time_cost: 10,
                }),
              },
            ],
          }),
        ]),
      );
    const first = collect('planning');
    const total = sumTestRunReportMetrics([first, first, collect('insight')]);
    expect(total).toMatchObject({
      totalTokens: 360,
      cachedInputTokens: 240,
      models: [
        { modelName: 'planning', callCount: 2, totalTokens: 240 },
        { modelName: 'insight', callCount: 1, totalTokens: 120 },
      ],
    });
    expect(first.models?.[0].totalTokens).toBe(120);
  });

  it('distinguishes missing provider fields from actual zero usage', () => {
    const missing = collectTestRunReportMetrics(
      createReport([
        createTask({
          usages: [{ usage: createUsage({ model_name: 'model' }) }],
        }),
      ]),
    );
    expect(missing.collection).toMatchObject({
      status: 'partial',
      fields: {
        modelCallCount: 'complete',
        modelTimeMs: 'unknown',
        totalTokens: 'unknown',
      },
    });
    const zero = collectTestRunReportMetrics(
      createReport([
        createTask({
          usages: [
            {
              usage: createUsage({
                model_name: 'model',
                total_tokens: 0,
                time_cost: 0,
              }),
            },
          ],
        }),
      ]),
    );
    expect(zero).toMatchObject({
      modelCallCount: 1,
      modelTimeMs: 0,
      totalTokens: 0,
      collection: {
        status: 'partial',
        fields: {
          totalTokens: 'complete',
          promptTokens: 'unknown',
          completionTokens: 'unknown',
        },
      },
    });
    expect(
      collectTestRunReportMetrics(createReport([createTask()])).collection
        ?.status,
    ).toBe('complete');
  });

  it('marks live and unrecorded model requests as incomplete without estimating usage', () => {
    const unknown = collectTestRunReportMetrics(
      createReport([
        createTask({ status: 'failed', timing: { start: 1, callAiStart: 2 } }),
      ]),
    );
    expect(unknown).toMatchObject({
      modelCallCount: 0,
      totalTokens: 0,
      collection: { status: 'unknown' },
    });
    const partial = collectTestRunReportMetrics(
      createReport([
        createTask({
          usages: [
            {
              usage: createUsage({
                model_name: 'model',
                total_tokens: 7,
                time_cost: 10,
              }),
            },
          ],
        }),
        createTask({ status: 'running', timing: { start: 0, callAiStart: 1 } }),
      ]),
    );
    expect(partial).toMatchObject({
      modelCallCount: 1,
      totalTokens: 7,
      collection: {
        status: 'partial',
        fields: {
          modelCallCount: 'partial',
          modelTimeMs: 'partial',
          totalTokens: 'partial',
        },
      },
    });
  });
  it('keeps usage complete for a pending device task with no model request', () => {
    expect(
      collectTestRunReportMetrics(
        createReport([createTask({ status: 'running', type: 'Action' })]),
      ).collection,
    ).toMatchObject({
      status: 'complete',
      fields: {
        modelCallCount: 'complete',
        modelTimeMs: 'complete',
        totalTokens: 'complete',
      },
    });
  });
  it('aggregates elapsed time, model call time, and tokens with search-area calls attributed to their own models', () => {
    const report = createReport([
      createTask({
        taskId: 'task-1',
        timing: { start: 100, end: 300 },
        usages: [
          {
            usage: createUsage({
              model_name: 'alpha',
              prompt_tokens: 10,
              cached_input: 2,
              completion_tokens: 3,
              total_tokens: 13,
              time_cost: 80,
            }),
          },
          {
            name: 'searchArea',
            usage: createUsage({
              model_name: 'beta',
              prompt_tokens: 4,
              completion_tokens: 1,
              time_cost: 30,
            }),
          },
        ],
      }),
      createTask({
        taskId: 'task-2',
        timing: { start: 250, end: 500 },
        usages: [
          {
            usage: createUsage({
              model_name: 'alpha',
              prompt_tokens: 5,
              completion_tokens: 2,
              time_cost: 90,
            }),
          },
        ],
      }),
      createTask({
        taskId: 'task-3',
        timing: { start: 150, end: 450 },
        usages: [
          {
            name: 'searchArea',
            usage: createUsage({
              model_name: 'gamma',
              prompt_tokens: 7,
              completion_tokens: 1,
              time_cost: 20,
            }),
          },
        ],
      }),
    ]);

    expect(collectReportSummary(report)).toEqual({
      timing: {
        wallTimeMs: 400,
        wallTimeStart: 100,
        wallTimeEnd: 500,
        wallTimeSource: 'task-timestamps',
        modelCallTimeMs: 220,
        modelCallCount: 4,
      },
      tokens: {
        promptTokens: 26,
        cachedInputTokens: 2,
        completionTokens: 7,
        totalTokens: 33,
      },
      models: [
        {
          modelName: 'alpha',
          callCount: 2,
          promptTokens: 15,
          cachedInputTokens: 2,
          completionTokens: 5,
          totalTokens: 20,
          modelCallTimeMs: 170,
        },
        {
          modelName: 'beta',
          callCount: 1,
          promptTokens: 4,
          cachedInputTokens: 0,
          completionTokens: 1,
          totalTokens: 5,
          modelCallTimeMs: 30,
        },
        {
          modelName: 'gamma',
          callCount: 1,
          promptTokens: 7,
          cachedInputTokens: 0,
          completionTokens: 1,
          totalTokens: 8,
          modelCallTimeMs: 20,
        },
      ],
    });
  });

  it('uses the elapsed-time fallback only when task timestamps are unavailable', () => {
    const noTiming = collectReportSummary(createReport([createTask()]), {
      wallTimeFallbackMs: 1_234,
    });
    const withTiming = collectReportSummary(
      createReport([createTask({ timing: { start: 20, end: 70 } })]),
      { wallTimeFallbackMs: 1_234 },
    );

    expect(noTiming.timing).toMatchObject({
      wallTimeMs: 1_234,
      wallTimeSource: 'fallback',
    });
    expect(withTiming.timing).toMatchObject({
      wallTimeMs: 50,
      wallTimeStart: 20,
      wallTimeEnd: 70,
      wallTimeSource: 'task-timestamps',
    });
  });

  it('reports unavailable elapsed time and zero model time when no data exists', () => {
    expect(collectReportSummary(createReport([]))).toEqual({
      timing: {
        wallTimeMs: undefined,
        wallTimeStart: undefined,
        wallTimeEnd: undefined,
        wallTimeSource: 'unavailable',
        modelCallTimeMs: 0,
        modelCallCount: 0,
      },
      tokens: {
        promptTokens: 0,
        cachedInputTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
      },
      models: [],
    });
  });

  it('throws when executions are not an array', () => {
    expect(() =>
      collectReportSummary({ executions: null } as unknown as Pick<
        IReportActionDump,
        'executions'
      >),
    ).toThrow('collectReportSummary: report.executions must be an array');
  });
});

it('counts recorded Echo requests independently of the Step duration and call log', () => {
  const summary = collectReportSummary(
    createReport([
      createTask({
        type: 'Planning',
        subType: 'Step',
        timing: { start: 0, end: 100 },
        usages: [
          {
            name: 'from',
            usage: createUsage({
              model_name: 'echo',
              time_cost: 80,
              total_tokens: 10,
            }),
          },
          {
            name: 'to',
            usage: createUsage({
              model_name: 'echo',
              time_cost: 60,
              total_tokens: 20,
            }),
          },
        ],
      }),
      createTask({ type: 'Planning', subType: 'Step', output: { calls: [] } }),
    ]),
  );
  expect(summary.timing.modelCallCount).toBe(2);
  expect(summary.timing.modelCallTimeMs).toBe(140);
  expect(summary.timing.wallTimeMs).toBe(100);
  expect(summary.models[0]).toMatchObject({ callCount: 2, totalTokens: 30 });
});
