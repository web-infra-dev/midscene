import { Agent } from '@/agent';
import { actionHoverParamSchema } from '@/device';
import { ScreenshotItem } from '@/screenshot-item';
import { TaskExecutionError } from '@/task-runner';
import { describe, expect, it, rs } from '@rstest/core';
import { installAgentReportManager } from './test-helpers/agent-report-manager';

const planningModel = {
  config: { slot: 'default' },
  adapter: { planning: { cacheEnabled: true } },
};

const defaultModel = {
  config: { slot: 'default' },
  adapter: { planning: { cacheEnabled: false } },
};

const createInterfaceStub = () =>
  ({
    interfaceType: 'playwright',
    actionSpace: () => [],
  }) as any;

const createAgentStub = () => {
  const agent = Object.create(Agent.prototype) as Agent<any>;
  installAgentReportManager(agent);
  const taskExecutor = {
    action: rs.fn(async (..._args: unknown[]) => ({
      output: {
        output: 'done',
        yamlFlow: [],
      },
    })),
    createTypeQueryExecution: rs.fn(async (..._args: unknown[]) => ({
      output: true,
      thought: 'ok',
    })),
    runPlans: rs.fn(async (..._args: unknown[]) => ({
      output: {
        element: {
          rect: { left: 0, top: 0, width: 10, height: 10 },
          center: [5, 5],
          dpr: 1,
        },
      },
    })),
    waitFor: rs.fn(async (..._args: unknown[]) => undefined),
  };
  const taskCache = {
    matchPlanCache: rs.fn(),
    isCacheResultUsed: true,
    updateOrAppendCacheRecord: rs.fn(),
  };

  (agent as any).opts = {
    aiContexts: {
      default: 'Default context.',
      aiAct: 'Default action context.',
    },
  };
  const registerFileChooserListener = rs.fn();
  (agent as any).interface = {
    interfaceType: 'playwright',
    registerFileChooserListener,
  };
  (agent as any).taskExecutor = taskExecutor;
  (agent as any).taskCache = taskCache;
  (agent as any).resolveModelRuntime = rs.fn((slot: string) =>
    slot === 'planning' ? planningModel : defaultModel,
  );
  (agent as any).resolveReplanningCycleLimit = rs.fn(() => 3);

  return {
    agent,
    taskExecutor,
    taskCache,
    registerFileChooserListener,
  };
};

describe('Agent per-call context option', () => {
  it('passes a frozen frame and cancellation to the executor only for this ask', async () => {
    const { agent, taskExecutor } = createAgentStub();
    const uiContext = {
      screenshot: ScreenshotItem.create('failure-frame', Date.now()),
      shotSize: { width: 800, height: 600 },
      shrunkShotToLogicalRatio: 1,
    };
    const { signal } = new AbortController();
    await agent.ask('Why did this fail?', {
      uiContext,
      abortSignal: signal,
      reportTitle: 'Failure analysis',
      domIncluded: false,
    });
    const call = taskExecutor.createTypeQueryExecution.mock.calls[0];
    expect(call[3]).not.toHaveProperty('uiContext');
    expect(call[3]).not.toHaveProperty('abortSignal');
    expect(call[3]).not.toHaveProperty('reportTitle');
    expect(call[4]).toEqual({
      uiContext,
      abortSignal: signal,
      reportTitle: 'Failure analysis',
    });
    await agent.ask('Another question');
    expect(
      taskExecutor.createTypeQueryExecution.mock.calls[1][4],
    ).toBeUndefined();
  });

  it.each([
    { supportsCache: false, cacheable: undefined, expected: false },
    { supportsCache: false, cacheable: true, expected: false },
    { supportsCache: false, cacheable: false, expected: false },
    { supportsCache: true, cacheable: undefined, expected: undefined },
    { supportsCache: true, cacheable: true, expected: true },
    { supportsCache: true, cacheable: false, expected: false },
  ])(
    'applies one cache policy to the whole aiAct: %j',
    async ({ supportsCache, cacheable, expected }) => {
      const { agent, taskExecutor, taskCache } = createAgentStub();
      const runtime = {
        ...planningModel,
        adapter: { planning: { cacheEnabled: supportsCache } },
      };
      (agent as any).resolveModelRuntime = rs.fn(() => runtime);
      // A returned workflow must not be written when this action disables caching.
      taskExecutor.action.mockResolvedValue({
        output: { output: 'done', yamlFlow: [{ aiTap: 'target' }] },
      } as never);

      await agent.aiAct('Click target', { cacheable });

      expect(taskExecutor.action.mock.calls[0][4]).toBe(expected);
      expect(taskCache.matchPlanCache).toHaveBeenCalledTimes(
        expected === false ? 0 : 1,
      );
      expect(taskCache.updateOrAppendCacheRecord).toHaveBeenCalledTimes(
        expected === false ? 0 : 1,
      );
    },
  );

  it('does not apply the aiAct planner cache policy to standalone aiTap', async () => {
    const { agent } = createAgentStub();
    (agent as any).resolveModelRuntime = rs.fn(() => defaultModel);
    const dispatch = rs
      .spyOn(agent as any, 'callActionInActionSpace')
      .mockResolvedValue(undefined);

    await agent.aiTap('target');

    expect(dispatch).toHaveBeenCalledWith(
      'Tap',
      expect.objectContaining({
        locate: expect.objectContaining({ cacheable: true }),
      }),
    );
  });

  it.each(['aiBoolean', 'aiNumber', 'aiString', 'aiAsk'] as const)(
    'keeps %s text, images and conversion options in one input',
    async (api) => {
      const { agent, taskExecutor } = createAgentStub();
      const prompt = {
        prompt: 'Compare the visible result with the reference',
        images: [{ name: 'reference', url: 'https://example.com/ref.png' }],
        convertHttpImage2Base64: true,
      };
      await agent[api](prompt, { context: 'Only inspect the main panel.' });

      expect(taskExecutor.createTypeQueryExecution.mock.calls[0]?.[1]).toEqual({
        demand: prompt.prompt,
        images: prompt.images,
        convertHttpImage2Base64: true,
      });
      expect(taskExecutor.createTypeQueryExecution.mock.calls[0]?.[3]).toEqual({
        userContext: 'Only inspect the main panel.',
      });
      expect(prompt.images[0].url).toBe('https://example.com/ref.png');
    },
  );

  it('preserves structured query fields named prompt and images as data demands', async () => {
    const { agent, taskExecutor } = createAgentStub();
    const demand = { prompt: 'The prompt label', images: 'The image count' };
    await agent.aiQuery(demand);
    expect(taskExecutor.createTypeQueryExecution.mock.calls[0]?.[1]).toEqual({
      demand,
    });
  });

  it('applies middle-click context defaults, API overrides and explicit blank context', async () => {
    const { agent } = createAgentStub();
    const dispatch = rs
      .spyOn(agent, 'callActionInActionSpace')
      .mockResolvedValue(undefined);
    await agent.aiMiddleClick('target');
    expect(dispatch).toHaveBeenLastCalledWith(
      'MiddleClick',
      expect.objectContaining({
        locate: expect.objectContaining({ userContext: 'Default context.' }),
      }),
    );
    agent.setAIContext('aiMiddleClick', 'Middle-click context.');
    await agent.aiMiddleClick('target');
    expect(dispatch).toHaveBeenLastCalledWith(
      'MiddleClick',
      expect.objectContaining({
        locate: expect.objectContaining({
          userContext: 'Middle-click context.',
        }),
      }),
    );
    await agent.aiMiddleClick('target', { context: '' });
    expect(dispatch).toHaveBeenLastCalledWith(
      'MiddleClick',
      expect.objectContaining({
        locate: expect.not.objectContaining({
          userContext: expect.any(String),
        }),
      }),
    );
  });

  it('retains caller inputs when planning resolves an action locator', async () => {
    const { agent, taskExecutor } = createAgentStub();
    const params = { locate: { prompt: 'search field' }, value: 'headphones' };
    taskExecutor.runPlans.mockImplementationOnce(async (_title, plans: any) => {
      plans[0].param.locate = { center: [10, 20] };
      return { output: {} } as any;
    });
    await agent.callActionInActionSpace('Input', params);
    expect(params).toEqual({
      locate: { prompt: 'search field' },
      value: 'headphones',
    });
  });
  it('passes canonical action names and parameters through the common action path', async () => {
    const { agent, taskExecutor } = createAgentStub();
    (agent as any).fullActionSpace = [
      { name: 'Launch', interfaceAlias: 'launch' },
      { name: 'CustomAction', interfaceAlias: 'customAction' },
    ];

    await agent.callActionInActionSpace('Launch', { uri: 'com.example.app' });
    await agent.callActionInActionSpace('CustomAction', { value: 7 });

    expect(taskExecutor.runPlans.mock.calls[0][1]).toEqual([
      expect.objectContaining({
        type: 'Launch',
        param: { uri: 'com.example.app' },
      }),
    ]);
    expect(taskExecutor.runPlans.mock.calls[1][1]).toEqual([
      expect.objectContaining({
        type: 'CustomAction',
        param: { value: 7 },
      }),
    ]);
  });
  it('does not interpret YAML aliases or shorthand in native action calls', async () => {
    const { agent, taskExecutor } = createAgentStub();
    (agent as any).fullActionSpace = [
      {
        name: 'Hover',
        interfaceAlias: 'aiHover',
        paramSchema: actionHoverParamSchema,
      },
    ];

    await agent.callActionInActionSpace('aiHover', 'search field');
    await agent.callActionInActionSpace('aiHover', {
      prompt: 'menu item',
      deepLocate: true,
    });

    expect(taskExecutor.runPlans.mock.calls[0][1]).toEqual([
      expect.objectContaining({
        type: 'aiHover',
        param: 'search field',
      }),
    ]);
    expect(taskExecutor.runPlans.mock.calls[1][1]).toEqual([
      expect.objectContaining({
        type: 'aiHover',
        param: { prompt: 'menu item', deepLocate: true },
      }),
    ]);
  });

  it('keeps native action params that already satisfy the ActionSpace schema', async () => {
    const { agent, taskExecutor } = createAgentStub();
    const params = { locate: { prompt: 'search field' } };
    (agent as any).fullActionSpace = [
      {
        name: 'Hover',
        interfaceAlias: 'aiHover',
        paramSchema: actionHoverParamSchema,
      },
    ];

    await agent.callActionInActionSpace('Hover', params);

    expect(taskExecutor.runPlans.mock.calls[0][1]).toEqual([
      expect.objectContaining({ type: 'Hover', param: params }),
    ]);
  });
  it('leaves ActionSpace schema validation to execution, without probing it for old grammar', async () => {
    const { agent, taskExecutor } = createAgentStub();
    const safeParse = rs.fn().mockReturnValue({ success: true });
    (agent as any).fullActionSpace = [
      { name: 'CustomAction', paramSchema: { safeParse } },
    ];
    const params = { value: 7 };
    await agent.callActionInActionSpace('CustomAction', params);
    expect(safeParse).not.toHaveBeenCalled();
    expect(taskExecutor.runPlans.mock.calls[0][1]).toEqual([
      expect.objectContaining({ type: 'CustomAction', param: params }),
    ]);
  });
  it('normalizes legacy aiAct context options without overriding aiContexts.aiAct', () => {
    const warnSpy = rs.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const legacyAgent = new Agent(createInterfaceStub(), {
        generateReport: false,
        aiActContext: 'Legacy action context.',
      });
      const configuredAgent = new Agent(createInterfaceStub(), {
        generateReport: false,
        aiContexts: { default: 'Default context.', aiAct: '' },
        aiActContext: 'Legacy action context.',
      });

      expect((legacyAgent as any).opts.aiContexts.aiAct).toBe(
        'Legacy action context.',
      );
      expect((configuredAgent as any).opts.aiContexts).toEqual({
        default: 'Default context.',
        aiAct: '',
      });
      expect((configuredAgent as any).opts.aiActContext).toBe('');
      expect((configuredAgent as any).opts.aiActionContext).toBe('');
      expect(warnSpy).toHaveBeenCalledTimes(2);
      expect(warnSpy).toHaveBeenNthCalledWith(
        1,
        '[Midscene]',
        expect.stringContaining('Agent option "aiActContext" is deprecated'),
      );
      expect(warnSpy).toHaveBeenNthCalledWith(
        2,
        '[Midscene]',
        expect.stringContaining('"aiContexts.aiAct" takes precedence'),
      );
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('uses a per-call aiAct context when no Agent aiContexts are configured', async () => {
    const { agent, taskExecutor } = createAgentStub();
    (agent as any).opts.aiContexts = {};

    await agent.aiAct('Click the submit button', {
      context: 'Use buyer checkout rules.',
    });

    expect(taskExecutor.action.mock.calls[0][3]).toBe(
      'Use buyer checkout rules.',
    );
  });

  it('uses per-call context instead of API and default aiContexts', async () => {
    const { agent, taskExecutor, taskCache } = createAgentStub();

    await agent.aiAct('Click the submit button', {
      context: 'Use buyer checkout rules.',
    });

    expect(taskCache.matchPlanCache).toHaveBeenCalledWith(
      '<CONTEXT>\nUse buyer checkout rules.\n</CONTEXT>\n\nClick the submit button',
    );
    expect(taskExecutor.action).toHaveBeenCalledTimes(1);
    expect(taskExecutor.action.mock.calls[0][3]).toBe(
      'Use buyer checkout rules.',
    );
  });

  it('uses the API context instead of the default context', async () => {
    const { agent, taskExecutor, taskCache } = createAgentStub();

    await agent.aiAct('Click the submit button');

    expect(taskCache.matchPlanCache).toHaveBeenCalledWith(
      '<CONTEXT>\nDefault action context.\n</CONTEXT>\n\nClick the submit button',
    );
    expect(taskExecutor.action.mock.calls[0][3]).toBe(
      'Default action context.',
    );
  });

  it('uses the default context when no API context exists', async () => {
    const { agent, taskExecutor } = createAgentStub();
    (agent as any).opts.aiContexts = { default: 'Default context.' };

    await agent.aiAct('Click the submit button');

    expect(taskExecutor.action.mock.calls[0][3]).toBe('Default context.');
  });

  it('allows blank per-call context to clear API and default aiContexts', async () => {
    const { agent, taskExecutor, taskCache } = createAgentStub();

    await agent.aiAct('Click the submit button', {
      context: '',
    });

    expect(taskCache.matchPlanCache).toHaveBeenCalledWith(
      'Click the submit button',
    );
    expect(taskExecutor.action.mock.calls[0][3]).toBe('');
  });

  it('does not register a file chooser for an empty fileChooserAccept array', async () => {
    const { agent, taskExecutor, registerFileChooserListener } =
      createAgentStub();

    await agent.aiAct('Click the submit button', {
      fileChooserAccept: [],
    });

    expect(registerFileChooserListener).not.toHaveBeenCalled();
    expect(taskExecutor.action).toHaveBeenCalledTimes(1);
  });

  it('passes aiAssert context separately from the assertion prompt', async () => {
    const { agent, taskExecutor } = createAgentStub();

    const result = await agent.aiAssert(
      'The success toast is visible',
      undefined,
      {
        context: 'The current user is a logged-in buyer.',
        keepRawResponse: true,
      },
    );

    expect(taskExecutor.createTypeQueryExecution).toHaveBeenCalledWith(
      'Assert',
      { demand: 'The success toast is visible' },
      expect.objectContaining(defaultModel),
      {
        userContext: 'The current user is a logged-in buyer.',
        domIncluded: false,
        screenshotIncluded: true,
      },
      {
        abortSignal: undefined,
      },
    );
    expect(result).toEqual({
      pass: true,
      thought: 'ok',
      message: undefined,
    });
  });

  it('passes abortSignal through aiAssert', async () => {
    const { agent, taskExecutor } = createAgentStub();
    const abortController = new AbortController();

    await agent.aiAssert('The success toast is visible', undefined, {
      abortSignal: abortController.signal,
    });

    expect(taskExecutor.createTypeQueryExecution).toHaveBeenCalledWith(
      'Assert',
      { demand: 'The success toast is visible' },
      expect.objectContaining(defaultModel),
      {
        userContext: 'Default context.',
        domIncluded: false,
        screenshotIncluded: true,
      },
      {
        abortSignal: abortController.signal,
      },
    );
  });

  it('uses per-call context for locate, query, and wait operations', async () => {
    const { agent, taskExecutor } = createAgentStub();

    await agent.aiLocate('The checkout button', {
      context: 'Use the cart footer.',
    });
    await agent.aiBoolean('The checkout button is enabled', {
      context: 'The cart has one item.',
    });
    await agent.aiWaitFor('The order is complete', {
      context: 'The order id is 42.',
      timeoutMs: 1000,
      checkIntervalMs: 100,
    });

    const locatePlans = taskExecutor.runPlans.mock.calls[0]?.[1] as
      | Array<{ param: { prompt: string; userContext?: string } }>
      | undefined;
    expect(locatePlans?.[0]?.param.userContext).toBe('Use the cart footer.');
    expect(taskExecutor.createTypeQueryExecution.mock.calls[0]?.[3]).toEqual({
      userContext: 'The cart has one item.',
    });
    expect(taskExecutor.waitFor).toHaveBeenCalledWith(
      'The order is complete',
      {
        userContext: 'The order id is 42.',
        timeoutMs: 1000,
        checkIntervalMs: 100,
      },
      expect.objectContaining(defaultModel),
    );
  });

  it('uses API aiContexts before the default context for each API', async () => {
    const { agent, taskExecutor } = createAgentStub();
    (agent as any).opts.aiContexts = {
      default: 'Default context.',
      aiLocate: 'Locate context.',
      aiBoolean: 'Boolean context.',
      aiWaitFor: 'Wait context.',
    };

    await agent.aiLocate('The checkout button');
    await agent.aiBoolean('The checkout button is enabled');
    await agent.aiWaitFor('The order is complete');

    const locatePlans = taskExecutor.runPlans.mock.calls[0]?.[1] as
      | Array<{ param: { prompt: string; userContext?: string } }>
      | undefined;
    expect(locatePlans?.[0]?.param.userContext).toBe('Locate context.');
    expect(taskExecutor.createTypeQueryExecution.mock.calls[0]?.[3]).toEqual(
      expect.objectContaining({ userContext: 'Boolean context.' }),
    );
    expect(taskExecutor.waitFor.mock.calls[0]?.[1]).toEqual({
      userContext: 'Wait context.',
      timeoutMs: 15_000,
      checkIntervalMs: 3_000,
    });
  });

  it('uses the default context when an API context is undefined', async () => {
    const { agent, taskExecutor } = createAgentStub();
    (agent as any).opts.aiContexts = {
      default: 'Default context.',
      aiBoolean: undefined,
    };

    await agent.aiBoolean('The checkout button is enabled');

    expect(taskExecutor.createTypeQueryExecution.mock.calls[0]?.[3]).toEqual(
      expect.objectContaining({ userContext: 'Default context.' }),
    );
  });

  it('allows a blank API context to clear the default context', async () => {
    const { agent, taskExecutor } = createAgentStub();
    (agent as any).opts.aiContexts = {
      default: 'Default context.',
      aiBoolean: '',
    };

    await agent.aiBoolean('The checkout button is enabled');

    expect(taskExecutor.createTypeQueryExecution.mock.calls[0]?.[3]).toEqual(
      expect.objectContaining({ userContext: '' }),
    );
  });

  it('uses a separate API context for aiAsk', async () => {
    const { agent, taskExecutor } = createAgentStub();
    (agent as any).opts.aiContexts = {
      default: 'Default context.',
      aiString: 'String context.',
      aiAsk: 'Ask context.',
    };

    await agent.aiAsk('What is the order status?');

    expect(taskExecutor.createTypeQueryExecution.mock.calls[0]?.[3]).toEqual(
      expect.objectContaining({ userContext: 'Ask context.' }),
    );
  });

  it('updates default and API aiContexts through setAIContext', async () => {
    const { agent, taskExecutor } = createAgentStub();

    agent.setAIContext('default', 'New default context.');
    agent.setAIContext('aiBoolean', 'Runtime Boolean context.');
    await agent.aiBoolean('First check');

    agent.setAIContext('aiBoolean', undefined);
    await agent.aiBoolean('Second check');

    agent.setAIContext('aiBoolean', '');
    await agent.aiBoolean('Third check');

    expect(taskExecutor.createTypeQueryExecution.mock.calls[0]?.[3]).toEqual(
      expect.objectContaining({ userContext: 'Runtime Boolean context.' }),
    );
    expect(taskExecutor.createTypeQueryExecution.mock.calls[1]?.[3]).toEqual(
      expect.objectContaining({ userContext: 'New default context.' }),
    );
    expect(taskExecutor.createTypeQueryExecution.mock.calls[2]?.[3]).toEqual(
      expect.objectContaining({ userContext: '' }),
    );
  });

  it('keeps setAIActContext as a compatibility setter for aiAct', async () => {
    const { agent, taskExecutor } = createAgentStub();
    const warnSpy = rs.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      await agent.setAIActContext('Updated action context.');
      await agent.aiAct('Click the submit button');

      expect(taskExecutor.action.mock.calls[0][3]).toBe(
        'Updated action context.',
      );
      expect(warnSpy).toHaveBeenCalledWith(
        '[Midscene]',
        expect.stringContaining('setAIActContext() is deprecated'),
      );
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('builds a readable assertion failure from the bounded task summary', async () => {
    const { agent, taskExecutor } = createAgentStub();
    taskExecutor.createTypeQueryExecution.mockRejectedValueOnce(
      new TaskExecutionError(
        {
          name: 'Error',
          message: 'upstream request failed',
          status: 503,
        },
        {
          taskId: 'task-1',
          type: 'Insight',
          subType: 'Assert',
          status: 'failed',
          thought: 'The expected toast was not visible',
          errorMessage: 'upstream request failed',
        },
      ),
    );

    const result = await agent.aiAssert(
      'The success toast is visible',
      undefined,
      {
        keepRawResponse: true,
      },
    );

    expect(result).toEqual({
      pass: false,
      thought: 'The expected toast was not visible',
      message:
        'Assertion failed: The success toast is visible\nReason: The expected toast was not visible',
    });
  });
});

describe('short Agent methods', () => {
  it('prioritizes explicit blank short contexts over prefixed keys', () => {
    const agent = new Agent(createInterfaceStub(), {
      generateReport: false,
      aiContexts: { act: '', aiAct: 'old', query: 'new', aiQuery: 'old' },
    });
    expect((agent as any).opts.aiContexts).toMatchObject({
      aiAct: '',
      aiQuery: 'new',
    });
  });

  it('forwards legacy methods through the matching short methods', async () => {
    const { agent } = createAgentStub();
    const act = rs.spyOn(agent, 'act').mockResolvedValue('done');
    await expect(agent.ai('task')).resolves.toBe('done');
    await expect(agent.aiAction('task')).resolves.toBe('done');
    await expect(agent.aiAct('task')).resolves.toBe('done');
    expect(act).toHaveBeenCalledTimes(3);
    const assert = rs
      .spyOn(agent, 'assert')
      .mockRejectedValue(new Error('not ready'));
    await expect(agent.aiAssert('ready', 'message')).rejects.toThrow(
      'not ready',
    );
    expect(assert).toHaveBeenCalledWith('ready', 'message');
  });

  it('shares context and execution across both spellings', async () => {
    const { agent, taskExecutor } = createAgentStub();
    agent.setAIContext('query', 'Only visible rows');
    await agent.aiQuery('row count');
    await agent.query<number>('row count');
    const calls = taskExecutor.createTypeQueryExecution.mock.calls;
    expect(calls[0]?.[3]).toMatchObject({ userContext: 'Only visible rows' });
    expect(calls[1]?.[3]).toEqual(calls[0]?.[3]);
    agent.setAIContext('aiQuery', undefined);
    await agent.query('row count');
    expect(
      taskExecutor.createTypeQueryExecution.mock.calls[2]?.[3],
    ).toMatchObject({ userContext: 'Default context.' });
  });
});
