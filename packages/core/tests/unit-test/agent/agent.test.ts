import { Agent as PageAgent } from '@/agent';
import { beforeEach, describe, expect, it, rs } from '@rstest/core';
import { mockPage, mockedModelConfig } from './agent-fixture';
describe('Agent RightClick', () => {
  it.each([
    {
      options: { deepLocate: true, cacheable: false },
      deepLocate: true,
      cacheable: false,
    },
    { options: undefined, deepLocate: false, cacheable: true },
  ])(
    'forwards locate options $options to the RightClick plan',
    async ({ options, deepLocate, cacheable }) => {
      const agent = new PageAgent(mockPage, {
        generateReport: false,
        modelConfig: mockedModelConfig,
      });
      const runPlans = rs.fn().mockResolvedValue({ output: {} });
      agent.taskExecutor.runPlans = runPlans;
      await agent.aiRightClick('right click target', options);
      expect(runPlans).toHaveBeenCalledTimes(1);
      expect(runPlans.mock.calls[0][1]).toMatchObject([
        {
          type: 'RightClick',
          param: {
            locate: { prompt: 'right click target', deepLocate, cacheable },
          },
        },
      ]);
    },
  );
});

describe('PageAgent aiWaitFor', () => {
  let agent: PageAgent;
  let mockTaskExecutor: any;

  beforeEach(() => {
    rs.clearAllMocks();

    // Create agent instance
    agent = new PageAgent(mockPage, {
      generateReport: false,
      autoPrintReportMsg: false,
      modelConfig: mockedModelConfig,
    });

    // Mock the task executor with waitFor method
    mockTaskExecutor = {
      waitFor: rs.fn(),
    };

    // Replace the taskExecutor with our mock
    agent.taskExecutor = mockTaskExecutor;
  });

  it('should call waitFor with provided timeout options', async () => {
    // Mock the waitFor method to return a successful runner
    const mockExecutorResult = {
      runner: {
        dump: () => ({ name: 'waitFor test', tasks: [] }),
        isInErrorState: () => false,
        latestErrorTask: () => null,
      },
    };

    mockTaskExecutor.waitFor.mockResolvedValue(mockExecutorResult);

    // Call aiWaitFor
    await agent.aiWaitFor('test assertion', {
      timeoutMs: 5000,
      checkIntervalMs: 1000,
    });

    // Verify that waitFor was called with the correct parameters
    expect(mockTaskExecutor.waitFor).toHaveBeenCalledWith(
      'test assertion',
      {
        timeoutMs: 5000,
        checkIntervalMs: 1000,
      },
      expect.objectContaining({
        config: expect.objectContaining({
          modelName: 'mock-model',
          modelFamily: 'qwen3-vl',
          intent: 'insight',
          slot: 'default',
        }),
      }),
    );
  });

  it('should surface executor errors', async () => {
    mockTaskExecutor.waitFor.mockRejectedValue(
      new Error('Test executor failure'),
    );

    await expect(agent.aiWaitFor('test assertion')).rejects.toThrow(
      'Test executor failure',
    );

    // Verify that waitFor was called
    expect(mockTaskExecutor.waitFor).toHaveBeenCalled();
  });

  it('should use default timeout and checkInterval values', async () => {
    const mockExecutorResult = {
      runner: {
        dump: () => ({ name: 'waitFor test', tasks: [] }),
        isInErrorState: () => false,
        latestErrorTask: () => null,
      },
    };

    mockTaskExecutor.waitFor.mockResolvedValue(mockExecutorResult);

    // Call aiWaitFor without options
    await agent.aiWaitFor('test assertion');

    // Verify that waitFor was called with default values
    expect(mockTaskExecutor.waitFor).toHaveBeenCalledWith(
      'test assertion',
      {
        timeoutMs: 15000, // 15 * 1000
        checkIntervalMs: 3000, // 3 * 1000
      },
      expect.objectContaining({
        config: expect.objectContaining({
          modelName: 'mock-model',
          modelFamily: 'qwen3-vl',
          intent: 'insight',
          slot: 'default',
        }),
      }),
    );
  });

  it('should pass through custom timeout and checkInterval values', async () => {
    const mockExecutorResult = {
      runner: {
        dump: () => ({ name: 'waitFor test', tasks: [] }),
        isInErrorState: () => false,
        latestErrorTask: () => null,
      },
    };

    mockTaskExecutor.waitFor.mockResolvedValue(mockExecutorResult);

    const customOptions = {
      timeoutMs: 30000,
      checkIntervalMs: 5000,
    };

    // Call aiWaitFor with custom options
    await agent.aiWaitFor('test assertion', customOptions);

    // Verify that waitFor was called with custom values
    expect(mockTaskExecutor.waitFor).toHaveBeenCalledWith(
      'test assertion',
      {
        timeoutMs: 30000,
        checkIntervalMs: 5000,
      },
      expect.objectContaining({
        config: expect.objectContaining({
          modelName: 'mock-model',
          modelFamily: 'qwen3-vl',
          intent: 'insight',
          slot: 'default',
        }),
      }),
    );
  });
});

describe('PageAgent aiAct abortSignal', () => {
  let agent: PageAgent;
  let mockTaskExecutor: any;

  beforeEach(() => {
    rs.clearAllMocks();

    agent = new PageAgent(mockPage, {
      generateReport: false,
      autoPrintReportMsg: false,
      modelConfig: mockedModelConfig,
    });

    mockTaskExecutor = {
      action: rs.fn(),
      loadYamlFlowAsPlanning: rs.fn(),
    };

    agent.taskExecutor = mockTaskExecutor;
  });

  it('should throw immediately if abortSignal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort('cancelled by user');

    await expect(
      agent.aiAct('click the button', {
        abortSignal: controller.signal,
      }),
    ).rejects.toThrow('act aborted');
    expect(mockTaskExecutor.action).not.toHaveBeenCalled();
  });

  it('should pass abortSignal to taskExecutor.action', async () => {
    const controller = new AbortController();
    const mockExecutorResult = {
      output: { output: 'done', yamlFlow: [] },
      runner: {
        dump: () => ({ name: 'test', tasks: [] }),
        isInErrorState: () => false,
      },
    };
    mockTaskExecutor.action.mockResolvedValue(mockExecutorResult);

    await agent.aiAct('click the button', {
      abortSignal: controller.signal,
    });

    // Verify the abortSignal argument is passed before report options.
    const callArgs = mockTaskExecutor.action.mock.calls[0];
    expect(callArgs[callArgs.length - 2]).toBe(controller.signal);
  });

  it('should work normally without abortSignal', async () => {
    const mockExecutorResult = {
      output: { output: 'done', yamlFlow: [] },
      runner: {
        dump: () => ({ name: 'test', tasks: [] }),
        isInErrorState: () => false,
      },
    };
    mockTaskExecutor.action.mockResolvedValue(mockExecutorResult);

    await agent.aiAct('click the button');

    // AbortSignal argument should be undefined when no signal is provided.
    const callArgs = mockTaskExecutor.action.mock.calls[0];
    expect(callArgs[callArgs.length - 2]).toBeUndefined();
  });

  it('should throw with default reason when aborted without reason', async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(
      agent.aiAct('click the button', {
        abortSignal: controller.signal,
      }),
    ).rejects.toThrow('act aborted');
    expect(mockTaskExecutor.action).not.toHaveBeenCalled();
  });
});
