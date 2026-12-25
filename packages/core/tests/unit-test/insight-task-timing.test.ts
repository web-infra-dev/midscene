import { TaskExecutor } from '@/agent/tasks';
import { getModelRuntime } from '@/ai-model/models';
import { ScreenshotItem } from '@/screenshot-item';
import type { ServiceDump } from '@/types';
import { describe, expect, it, rs } from '@rstest/core';

const createMockUIContext = async () => ({
  screenshot: ScreenshotItem.create('mock-screenshot', Date.now()),
  shotSize: { width: 1280, height: 720 },
  shrunkShotToLogicalRatio: 1,
});

const createMockDump = (data: unknown): ServiceDump => ({
  logTime: Date.now(),
  type: 'extract',
  logId: 'mock-log-id',
  userQuery: {},
  data,
  taskInfo: {
    durationMs: 50,
    rawResponse: JSON.stringify(data),
  },
});

const createMockModelRuntime = () =>
  getModelRuntime({
    modelName: 'mock-model',
    modelDescription: 'mock-model-description',
    intent: 'default',
    slot: 'default',
  });

describe('Insight task callAi timing', () => {
  it('records callAiStart and callAiEnd on successful Insight query/assert', async () => {
    const mockService = {
      contextRetrieverFn: rs.fn(async () => await createMockUIContext()),
      extract: rs.fn(async () => ({
        data: { StatementIsTruthy: true },
        thought: 'verified',
        dump: createMockDump({ StatementIsTruthy: true }),
      })),
    } as any;

    const taskExecutor = new TaskExecutor({} as any, mockService, {
      getDefaultModelRuntime: () => createMockModelRuntime(),
      actionSpace: [],
    });

    const result = await taskExecutor.createTypeQueryExecution(
      'Assert',
      { demand: 'page is loaded' },
      createMockModelRuntime(),
      {},
    );

    const task = result.runner.dump().tasks[0];
    expect(task.type).toBe('Insight');
    expect(task.subType).toBe('Assert');
    expect(typeof task.timing?.callAiStart).toBe('number');
    expect(typeof task.timing?.callAiEnd).toBe('number');
    expect(task.timing!.callAiEnd!).toBeGreaterThanOrEqual(
      task.timing!.callAiStart!,
    );
  });

  it('records callAiStart and callAiEnd even when Insight extract throws', async () => {
    const mockService = {
      contextRetrieverFn: rs.fn(async () => await createMockUIContext()),
      extract: rs.fn(async () => {
        throw new Error('model timeout');
      }),
    } as any;

    let capturedTask: any;
    const taskExecutor = new TaskExecutor({} as any, mockService, {
      getDefaultModelRuntime: () => createMockModelRuntime(),
      actionSpace: [],
      onTaskStart: (task) => {
        capturedTask = task;
      },
    });

    await expect(
      taskExecutor.createTypeQueryExecution(
        'Assert',
        { demand: 'page is loaded' },
        createMockModelRuntime(),
        {},
      ),
    ).rejects.toThrow('model timeout');

    expect(mockService.extract).toHaveBeenCalledTimes(1);
    expect(typeof capturedTask?.timing?.callAiStart).toBe('number');
    expect(typeof capturedTask?.timing?.callAiEnd).toBe('number');
    expect(capturedTask.timing.callAiEnd).toBeGreaterThanOrEqual(
      capturedTask.timing.callAiStart,
    );
  });
});
