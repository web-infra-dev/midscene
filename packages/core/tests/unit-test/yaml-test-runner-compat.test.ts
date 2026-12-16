import { defineNode, runCollectedCase } from '@/test-runner';
import { ScriptPlayer } from '@/yaml/player';
import { getLegacyYamlPlayerState } from '@/yaml/player-state';
import {
  collectLegacyYamlDocument,
  compileLegacyFlowItem,
} from '@/yaml/test-runner-compat';
import {
  getLegacyYamlResultData,
  legacyAgentTestRunnerNodeDefinitions,
} from '@/yaml/test-runner-nodes';
import { parseYamlScript } from '@/yaml/utils';
import { describe, expect, rstest as rs, test } from '@rstest/core';

describe('legacy YAML Test Runner compatibility', () => {
  test.each([
    ['aiBoolean', false],
    ['aiNumber', 0],
    ['aiString', ''],
    ['aiAsk', 'yes'],
  ] as const)(
    'unwraps %s only in the legacy result view',
    async (name, value) => {
      const node = legacyAgentTestRunnerNodeDefinitions.find(
        (item) => item.name === name,
      )!;
      const output = await node.execute(
        { [name]: () => value },
        { prompt: 'read' },
        { signal: new AbortController().signal },
      );
      expect(output?.data).toEqual({ value });
      expect(getLegacyYamlResultData(name, output!)).toBe(value);
      expect(getLegacyYamlResultData(node.aliasFor!, output!)).toBe(value);
    },
  );

  test.each([
    'rows.map(row => `item ${steps[row.index]}`)',
    '${{ steps.a.data }}',
  ])('passes legacy flow text verbatim to the Agent: %s', async (script) => {
    const document = collectLegacyYamlDocument({
      tasks: [{ name: 'script', flow: [{ javascript: script }] }],
    });
    const execute = rs.fn();
    const run = await runCollectedCase(document.cases[0], {
      resolveNode: (name) => defineNode({ name, execute }),
    });
    expect(run.status).toBe('success');
    expect(execute).toHaveBeenCalledWith(
      expect.objectContaining({ input: { script } }),
    );
  });
  test.each([
    {
      aiTap: { locate: { prompt: 'button', images: [] } },
      images: [],
    },
    {
      aiTap: { prompt: 'button', convertHttpImage2Base64: false },
      convertHttpImage2Base64: false,
    },
    {
      aiHover: { prompt: { prompt: 'button', images: [] }, images: [] },
    },
  ])('defers duplicate image fields to their task: %j', async (input) => {
    for (const continueOnError of [false, true]) {
      const evaluateJavaScript = rs.fn().mockResolvedValue(1);
      const action = rs.fn();
      const free = rs.fn();
      const setup = rs.fn().mockResolvedValue({
        agent: {
          evaluateJavaScript,
          aiTap: action,
          callActionInActionSpace: action,
          getActionSpace: async () => [
            { name: 'Hover', interfaceAlias: 'aiHover' },
          ],
        },
        freeFn: [{ name: 'cleanup', fn: free }],
      });
      const player = new ScriptPlayer(
        {
          agent: { generateReport: false },
          tasks: [
            { name: 'first', flow: [{ javascript: 'first' }] },
            { name: 'invalid', continueOnError, flow: [input] },
            { name: 'last', flow: [{ javascript: 'last' }] },
          ],
        } as any,
        setup,
      );
      expect(setup).not.toHaveBeenCalled();
      await player.run();
      expect(evaluateJavaScript.mock.calls.map(([code]) => code)).toEqual(
        continueOnError ? ['first', 'last'] : ['first'],
      );
      expect(player.taskStatusList.map(({ status }) => status)).toEqual([
        'done',
        'error',
        continueOnError ? 'done' : 'init',
      ]);
      expect(player.taskStatusList[1].error?.message).toContain('Duplicate');
      expect(player.status).toBe(continueOnError ? 'done' : 'error');
      expect(action).not.toHaveBeenCalled();
      expect(free).toHaveBeenCalledTimes(1);
    }
  });

  test('passes historical aiAct options through the private YAML boundary', () => {
    const document = collectLegacyYamlDocument({
      tasks: [
        {
          name: 'act',
          flow: [
            {
              aiAction: 'Open the cart',
              aiActionProgressTips: ['Opening'],
              effort: 'balance',
              cacheable: false,
            },
          ],
        },
      ],
    });
    expect(document.cases[0].definition.steps[0].input).toEqual({
      prompt: 'Open the cart',
      options: {
        aiActionProgressTips: ['Opening'],
        effort: 'balance',
        cacheable: false,
      },
    });
  });
  test.each(['', 'flow: null'])(
    'fails a missing flow only when reaching its task: %s',
    async (flow) => {
      const script = parseYamlScript(`tasks:
  - name: first
    flow: [{ javascript: first }]
  - name: invalid
    continueOnError: true
    ${flow}
  - name: third
    flow: [{ javascript: third }]
`);
      const evaluateJavaScript = rs.fn().mockResolvedValue(1);
      const setup = rs.fn().mockResolvedValue({
        agent: { evaluateJavaScript, getActionSpace: async () => [] },
        freeFn: [],
      });
      const player = new ScriptPlayer(script, setup);
      expect(setup).not.toHaveBeenCalled();
      await player.run();
      expect(evaluateJavaScript.mock.calls.map(([code]) => code)).toEqual([
        'first',
        'third',
      ]);
      expect(player.taskStatusList.map((task) => task.status)).toEqual([
        'done',
        'error',
        'done',
      ]);
      expect(player.taskStatusList[1].error?.message).toContain(
        'missing flow in task',
      );
    },
  );

  test.each([false, true])(
    'keeps invalid sleep at runtime with task continueOnError=%s',
    async (continueOnError) => {
      const evaluateJavaScript = rs.fn().mockResolvedValue(1);
      const player = new ScriptPlayer(
        {
          tasks: [
            { name: 'first', flow: [{ javascript: 'first' }] },
            { name: 'invalid', continueOnError, flow: [{ sleep: 0 }] },
            { name: 'third', flow: [{ javascript: 'third' }] },
          ],
        },
        async () => ({
          agent: { evaluateJavaScript, getActionSpace: async () => [] } as any,
          freeFn: [],
        }),
      );
      await player.run();
      expect(evaluateJavaScript.mock.calls.map(([code]) => code)).toEqual(
        continueOnError ? ['first', 'third'] : ['first'],
      );
      expect(player.taskStatusList.map((task) => task.status)).toEqual([
        'done',
        'error',
        continueOnError ? 'done' : 'init',
      ]);
      expect(player.status).toBe(continueOnError ? 'done' : 'error');
    },
  );

  test('allocates anonymous keys only when the old output actually stores a result', async () => {
    const values = [0, false, '', null, true, undefined, 42];
    const player = new ScriptPlayer(
      {
        tasks: [
          {
            name: 'first',
            flow: [
              { launch: 'com.example.app' },
              { javascript: 'zero' },
              { javascript: 'named false', name: 'flag' },
              { javascript: 'empty' },
            ],
          },
          {
            name: 'failed query',
            continueOnError: true,
            flow: [{ aiQuery: 'fail' }],
          },
          {
            name: 'last',
            flow: [
              { javascript: 'null' },
              { javascript: 'overwrite flag', name: 'flag' },
              { javascript: 'undefined' },
              { javascript: 'answer' },
            ],
          },
        ],
      },
      async () => ({
        agent: {
          getActionSpace: async () => [
            { name: 'Launch', interfaceAlias: 'launch' },
          ],
          callActionInActionSpace: async () => undefined,
          evaluateJavaScript: async () => values.shift(),
          aiQuery: async () => {
            throw new Error('query failed');
          },
        } as any,
        freeFn: [],
      }),
    );
    await player.run();
    expect(player.result).toEqual({
      '0': 0,
      '1': '',
      '2': null,
      '3': undefined,
      '4': 42,
      flag: true,
    });
  });

  test('keeps Finalize and deferred grammar nodes exclusive to YAML hosts', () => {
    const finalize = legacyAgentTestRunnerNodeDefinitions.find(
      (node) => node.name === 'Finalize',
    )!;
    expect(
      finalize.execute({}, {}, { signal: new AbortController().signal }),
    ).toBeUndefined();
    expect(
      legacyAgentTestRunnerNodeDefinitions.map((node) => node.name),
    ).toContain('legacyAction');
    expect(
      legacyAgentTestRunnerNodeDefinitions.map((node) => node.name),
    ).toContain('legacyValidationError');
  });

  test('compiles tasks to Cases and flow items to Steps with canonical public Node inputs', () => {
    const document = collectLegacyYamlDocument(
      {
        tasks: [
          {
            name: 'checkout',
            continueOnError: true,
            flow: [
              { aiTap: 'Buy now' },
              { aiWaitFor: 'Order submitted', timeout: 30_000 },
            ],
          },
        ],
      },
      '/fixtures/checkout.yaml',
    );

    expect(document.sourcePath).toBe('/fixtures/checkout.yaml');
    expect(document.cases).toHaveLength(1);
    expect(document.cases[0].definition.name).toBe('checkout');
    expect(document.cases[0].definition.onFailure).toBe('continue');
    expect(document.cases[0].definition.steps).toEqual([
      {
        node: 'aiTap',
        aliasFor: 'tap',
        stepReferences: [],
        input: {
          prompt: 'Buy now',
          options: {},
        },
        meta: { continueOnError: false },
      },
      {
        node: 'aiWaitFor',
        aliasFor: 'waitFor',
        stepReferences: [],
        input: {
          prompt: 'Order submitted',
          options: { timeout: 30_000, timeoutMs: 30_000 },
        },
        meta: { continueOnError: false },
      },
    ]);
  });

  test('keeps unresolved ActionSpace grammar on private YAML Nodes without acquiring an Agent', () => {
    const document = collectLegacyYamlDocument({
      tasks: [
        {
          name: 'platform actions',
          flow: [
            { launch: 'com.example.app' },
            { customAction: '', value: 7 } as any,
            {
              runAdbShell: 'dumpsys activity',
              timeout: 60_000,
              name: 'shell',
            },
          ],
        },
      ],
    });

    expect(document.cases[0].definition.steps).toEqual([
      {
        node: 'legacyAction',
        stepReferences: [],
        input: { flow: { launch: 'com.example.app' } },
        meta: {
          continueOnError: false,
          captureResult: true,
        },
      },
      {
        node: 'legacyAction',
        stepReferences: [],
        input: { flow: { customAction: '', value: 7 } },
        meta: {
          continueOnError: false,
          captureResult: true,
        },
      },
      {
        node: 'runAdbShell',
        stepReferences: [],
        input: { command: 'dumpsys activity', timeout: 60_000 },
        meta: {
          continueOnError: false,
          captureResult: true,
          resultName: 'shell',
        },
      },
    ]);
  });

  test('keeps task continueOnError behavior while exposing Runner outcomes', async () => {
    const failure = new Error('first task failed');
    const agent = {
      dump: { executions: [] },
      evaluateJavaScript: rs
        .fn()
        .mockRejectedValueOnce(failure)
        .mockResolvedValueOnce('second task result'),
      getActionSpace: rs.fn().mockResolvedValue([]),
      reportFile: '/tmp/legacy-report.html',
      onTaskStartTip: undefined,
    };
    const player = new ScriptPlayer(
      {
        tasks: [
          {
            name: 'allowed failure',
            continueOnError: true,
            flow: [{ javascript: 'throw new Error()', name: 'first' }],
          },
          {
            name: 'next task',
            flow: [{ javascript: 'return 2', name: 'second' }],
          },
        ],
      } as any,
      async () => ({ agent: agent as any, freeFn: [] }),
      undefined,
      '/fixtures/continue.yaml',
    );

    await player.run();

    expect(player.status).toBe('done');
    expect(player.taskStatusList.map((task) => task.status)).toEqual([
      'error',
      'done',
    ]);
    expect(player.taskStatusList[0].error).toBe(failure);
    expect(
      getLegacyYamlPlayerState(player).executionResult?.cases.map(
        (item) => item.status,
      ),
    ).toEqual(['failed', 'success']);
    expect(
      getLegacyYamlPlayerState(player).executionResult?.cases[0].run
        ?.reportScopeId,
    ).toBe(
      getLegacyYamlPlayerState(player).executionResult?.document.documentRunId,
    );
    expect(player.result.second).toBe('second task result');
  });

  test('marks following tasks not-run after a non-continuable failure', async () => {
    const agent = {
      dump: { executions: [] },
      evaluateJavaScript: rs.fn().mockRejectedValue(new Error('stop here')),
      getActionSpace: rs.fn().mockResolvedValue([]),
      reportFile: null,
      onTaskStartTip: undefined,
    };
    const player = new ScriptPlayer(
      {
        tasks: [
          { name: 'failure', flow: [{ javascript: 'bad()' }] },
          { name: 'must not run', flow: [{ javascript: 'next()' }] },
        ],
      } as any,
      async () => ({ agent: agent as any, freeFn: [] }),
    );

    await player.run();

    expect(player.status).toBe('error');
    expect(player.taskStatusList.map((task) => task.status)).toEqual([
      'error',
      'init',
    ]);
    expect(
      getLegacyYamlPlayerState(player).executionResult?.cases.map(
        (item) => item.status,
      ),
    ).toEqual(['failed', 'not-run']);
    expect(
      getLegacyYamlPlayerState(player).executionResult?.cases[1].notRunReason,
    ).toBe('bail');
    expect(agent.evaluateJavaScript).toHaveBeenCalledTimes(1);
  });

  test('links legacy Agent executions to the corresponding Runner Step', async () => {
    let dumpListener:
      | ((dump: string, execution?: { id?: string }) => void)
      | undefined;
    const agent = {
      aiAct: rs.fn().mockImplementation(async () => {
        dumpListener?.('serialized dump', { id: 'agent-execution-1' });
      }),
      addDumpUpdateListener: rs.fn().mockImplementation((listener) => {
        dumpListener = listener;
        return () => {
          dumpListener = undefined;
        };
      }),
      dump: { executions: [] },
      getActionSpace: rs.fn().mockResolvedValue([]),
      reportFile: null,
      onTaskStartTip: undefined,
    };
    const player = new ScriptPlayer(
      {
        tasks: [{ name: 'act', flow: [{ aiAct: 'Open the cart' }] }],
      } as any,
      async () => ({ agent: agent as any, freeFn: [] }),
    );

    await player.run();

    expect(
      getLegacyYamlPlayerState(player).executionResult?.cases[0].run?.steps[0],
    ).toMatchObject({
      node: 'act',
      status: 'success',
      report: {
        traces: [
          {
            type: 'midscene-execution',
            executionId: 'agent-execution-1',
          },
        ],
      },
    });
    expect(dumpListener).toBeUndefined();
  });

  test('runs the public playTask entry through the Runner kernel', async () => {
    const agent = {
      dump: { executions: [] },
      evaluateJavaScript: rs.fn().mockResolvedValue('task result'),
      reportFile: '/tmp/play-task-report.html',
    };
    const player = new ScriptPlayer(
      {
        tasks: [{ name: 'direct task', flow: [] }],
      } as any,
      async () => ({ agent: agent as any, freeFn: [] }),
    );
    const taskStatus = {
      name: 'direct task',
      flow: [{ javascript: 'return 1', name: 'value' }],
      status: 'running' as const,
      totalSteps: 1,
    };

    await player.playTask(taskStatus, agent as any);

    expect(
      getLegacyYamlPlayerState(player).executionResult?.cases[0],
    ).toMatchObject({
      name: 'direct task',
      status: 'success',
      run: {
        steps: [
          {
            node: 'javascript',
            status: 'success',
          },
        ],
      },
    });
    expect(taskStatus).toMatchObject({ currentStep: 0 });
    expect(player.result.value).toBe('task result');
    expect(player.reportFile).toBe('/tmp/play-task-report.html');
  });

  test('preserves sibling parameters when replaying a custom action', () => {
    const flow = { Search: '', query: 'headphones', input: 'catalog' };
    expect(compileLegacyFlowItem(flow, [{ name: 'Search' }])).toMatchObject({
      node: 'action',
      input: {
        name: 'Search',
        params: { query: 'headphones', input: 'catalog' },
      },
    });
  });
});
