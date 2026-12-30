import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Agent } from '@midscene/core/agent';
import { commonAgentTestRunnerNodeDefinitions } from '@midscene/core/agent/test';
import { describe, expect, it, rs } from '@rstest/core';
import { load } from 'js-yaml';
import {
  NodeRegistry,
  collectWorkflowDocument,
  createDocumentRuntime,
  defineNode,
  normalizeSteps,
} from '../src';
import { renderNodeSpec } from '../src/cli/node-spec';
import { runCollectedCase } from '../src/engine/run-collected-case';
import {
  type MidsceneUIAgent,
  createMidsceneNodes,
  replayInputSchema,
  setAIContextInputSchema,
} from '../src/midscene';
import type {
  CollectedCase,
  CollectedWorkflowDocument,
} from '../src/parser/types';

const collected = (
  steps: CollectedCase['definition']['steps'],
): CollectedCase => ({
  caseId: 'midscene-test',
  projectId: 'project',
  sourcePath: 'flows/midscene.yaml',
  caseIndex: 0,
  definition: { name: 'midscene case', steps },
});

type TestAgent = MidsceneUIAgent & Pick<Agent, 'aiWaitFor'>;

const commonAgent = (overrides: Partial<TestAgent> = {}): TestAgent => ({
  aiAct: rs.fn(async () => undefined),
  aiTap: rs.fn(async () => undefined),
  aiAssert: rs.fn(async () => undefined),
  aiWaitFor: rs.fn(async () => undefined),
  aiBoolean: rs.fn(async () => false),
  aiNumber: rs.fn(async () => 0),
  aiString: rs.fn(async () => ''),
  aiAsk: rs.fn(async () => ''),
  recordToReport: rs.fn(async () => undefined),
  ...overrides,
});

const testAgentClass = {
  getTestRunnerNodeDefinitions: () => commonAgentTestRunnerNodeDefinitions,
};

describe('createMidsceneNodes', () => {
  it('runs mixed YAML spellings and lists short operations first', async () => {
    const agent = { ...commonAgent(), query: rs.fn(async () => 42) };
    const registry = new NodeRegistry(
      createMidsceneNodes({
        agentClass: testAgentClass,
        getAgent: () => agent,
      }),
    );
    const spec = renderNodeSpec(registry.definitions()).markdown;
    expect(spec).toContain('## Node Details\n\n### `act` (formerly `aiAct`)');
    expect(spec).toContain('| act (formerly `aiAct`) |');
    expect(spec).toContain('### `assert` (formerly `aiAssert`)');
    expect(spec).toContain('### `query` (formerly `aiQuery`)');
    expect(spec).not.toMatch(/^(?:### `|\| )ai[A-Z]/m);
    const result = await runCollectedCase(
      collected(
        normalizeSteps(
          load(`
- act: open the cart
- query: item count
- aiAssert: the cart is visible
`),
          registry.require.bind(registry),
        ),
      ),
      { resolveNode: registry.require.bind(registry) },
    );
    expect(result.status).toBe('success');
    expect(result.steps.map((step) => step.node)).toEqual([
      'act',
      'query',
      'assert',
    ]);
    expect(result.steps[1].output?.data).toBe(42);
    expect(agent.aiAct).toHaveBeenCalledOnce();
    expect(agent.aiAssert).toHaveBeenCalledOnce();
  });

  it.each([true, false])(
    'registers and executes observe from the standard Agent catalog (pass=%s)',
    async (pass) => {
      const observation = {
        frameCount: 4,
        startedAt: 100,
        endedAt: 900,
        assert: rs.fn(async () => ({
          pass,
          thought: 'recorded sequence',
          message: undefined,
        })),
      };
      const observer = {
        bufferedFrameCount: 1,
        stop: rs.fn(async () => observation),
        dispose: rs.fn(async () => {}),
      };
      const agent = {
        ...commonAgent(),
        act: rs.fn(async () => undefined),
        startObserving: rs.fn(async () => observer),
        flushReport: rs.fn(async () => undefined),
      };
      const registry = new NodeRegistry(
        createMidsceneNodes({
          agentClass: testAgentClass,
          getAgent: () => agent,
        }),
      );
      expect(renderNodeSpec(registry.definitions()).markdown).toContain(
        '### `observe`',
      );
      const result = await runCollectedCase(
        collected(
          normalizeSteps(
            [
              {
                observe: {
                  act: 'submit',
                  assert: 'loading then success',
                  $: { name: 'observation' },
                },
              },
            ],
            registry.require.bind(registry),
          ),
        ),
        { resolveNode: registry.require.bind(registry) },
      );
      expect(result.status).toBe(pass ? 'success' : 'failed');
      expect(result.steps[0].output?.data).toStrictEqual({
        pass,
        thought: 'recorded sequence',
        message: undefined,
        frameCount: 4,
        durationMs: 800,
      });
      expect(agent.startObserving).toHaveBeenCalledOnce();
      expect(agent.act).toHaveBeenCalledOnce();
      expect(agent.aiAct).not.toHaveBeenCalled();
      expect(observer.dispose).toHaveBeenCalledOnce();
    },
  );

  it.each([undefined, 2])(
    'references the center of a named aiLocate with dpr %s',
    async (dpr) => {
      const center = [17, 23];
      const rect = { left: 12, top: 18, width: 10, height: 10 };
      const agent = {
        ...commonAgent(),
        aiLocate: async () => ({ center, rect, dpr }),
      };
      const registry = new NodeRegistry([
        ...createMidsceneNodes({
          getAgent: () => agent,
          agentClass: testAgentClass,
        }),
        defineNode<{ x: number }>({
          name: 'use',
          execute: ({ input }) => ({ data: input.x }),
        }),
      ]);
      const run = await runCollectedCase(
        collected(
          normalizeSteps([
            { aiLocate: { prompt: 'target', $: { name: 'location' } } },
            { use: { x: '${{ steps.location.data.center[0] }}' } },
          ]),
        ),
        { resolveNode: registry.require.bind(registry) },
      );
      expect(run.status).toBe('success');
      expect(run.steps[0].output?.data).toStrictEqual({
        center,
        rect,
        dpr,
      });
      expect(run.steps[1].output?.data).toBe(17);
    },
  );

  it('routes namespaced YAML Nodes to separate Agents without changing their definitions', async () => {
    const originalNames = commonAgentTestRunnerNodeDefinitions.map(
      (node) => node.name,
    );
    const mobile = commonAgent();
    const web = commonAgent();
    const getMobile = rs.fn(() => mobile);
    const getWeb = rs.fn(() => web);
    const registry = new NodeRegistry([
      ...createMidsceneNodes({
        namespace: 'mobile',
        agentClass: testAgentClass,
        getAgent: getMobile,
      }),
      ...createMidsceneNodes({
        namespace: 'web',
        agentClass: testAgentClass,
        getAgent: getWeb,
      }),
    ]);

    expect(getMobile).not.toHaveBeenCalled();
    expect(getWeb).not.toHaveBeenCalled();
    expect(registry.get('aiAct')).toBeUndefined();
    expect(registry.get('wait')).toBeUndefined();
    expect(
      commonAgentTestRunnerNodeDefinitions.map((node) => node.name),
    ).toEqual(originalNames);
    expect(
      createMidsceneNodes({
        agentClass: testAgentClass,
        getAgent: getMobile,
      }).map((node) => node.name),
    ).toEqual([...originalNames, 'wait']);

    const result = await runCollectedCase(
      collected(
        normalizeSteps(
          load(`
- mobile.aiAct: Create a Todo
- web.aiTap: the completion checkbox
- mobile.wait:
    duration: 1
`),
          registry.require.bind(registry),
        ),
      ),
      { resolveNode: registry.require.bind(registry) },
    );

    expect(result.status).toBe('success');
    expect(mobile.aiAct).toHaveBeenCalledWith(
      'Create a Todo',
      expect.any(Object),
    );
    expect(web.aiTap).toHaveBeenCalledWith(
      'the completion checkbox',
      undefined,
    );
    expect(mobile.aiTap).not.toHaveBeenCalled();
    expect(web.aiAct).not.toHaveBeenCalled();
    expect(getMobile).toHaveBeenCalledOnce();
    expect(getWeb).toHaveBeenCalledOnce();
    const spec = renderNodeSpec(registry.definitions()).markdown;
    expect(spec).toContain('### `mobile.act` (formerly `mobile.aiAct`)');
    expect(spec).toContain('### `web.tap` (formerly `web.aiTap`)');
    expect(spec).not.toMatch(/^(?:### `|\| )(?:mobile|web)\.ai[A-Z]/m);
    expect(spec).toContain('### `mobile.wait`');
  });

  it('supports a dot-separated namespace with an AgentProvider', async () => {
    const agent = commonAgent();
    const getAgent = rs.fn((_runId: string) => agent);
    const releaseAgent = rs.fn(async (_runId: string) => undefined);
    const registry = new NodeRegistry(
      createMidsceneNodes({
        namespace: 'checkout.mobile',
        agentClass: testAgentClass,
        agentProvider: { getAgent, releaseAgent },
      }),
    );
    const result = await runCollectedCase(
      collected([
        {
          node: 'checkout.mobile.aiAct',
          input: { prompt: 'Open checkout' },
          meta: { continueOnError: false },
        },
      ]),
      { resolveNode: registry.require.bind(registry) },
    );

    expect(result.status).toBe('success');
    expect(agent.aiAct).toHaveBeenCalledWith(
      'Open checkout',
      expect.any(Object),
    );
    expect(getAgent).toHaveBeenCalledOnce();
    expect(releaseAgent).toHaveBeenCalledOnce();
    expect(releaseAgent.mock.calls[0]).toEqual([getAgent.mock.calls[0][0]]);
  });

  it.each([
    null,
    1,
    false,
    '',
    ' ',
    ' mobile',
    'mobile ',
    'mobile web',
    '.mobile',
    'mobile.',
    'mobile..web',
  ])(
    'rejects an invalid namespace %j before acquiring an Agent',
    (namespace) => {
      const getAgent = rs.fn(() => commonAgent());
      expect(() =>
        createMidsceneNodes({
          namespace: namespace as string,
          agentClass: testAgentClass,
          getAgent,
        }),
      ).toThrow(
        'createMidsceneNodes() namespace must be a non-empty dot-separated string without whitespace.',
      );
      expect(getAgent).not.toHaveBeenCalled();
    },
  );

  it.each([false, true])(
    'keeps namespaced execution traces and snapshots separate when failure=%s',
    async (fail) => {
      type DumpListener = Parameters<
        NonNullable<MidsceneUIAgent['addDumpUpdateListener']>
      >[0];
      const mobileListeners = new Set<DumpListener>();
      const webListeners = new Set<DumpListener>();
      const mobileSnapshot = rs.fn(async () => ({
        sourcePath: resolve('/tmp/mobile-report.html'),
        dumpPath: resolve('/tmp/mobile-report.json'),
      }));
      const webSnapshot = rs.fn(async () => ({
        sourcePath: resolve('/tmp/web-report.html'),
        dumpPath: resolve('/tmp/web-report.json'),
      }));
      const mobile = commonAgent({
        async aiAct() {
          for (const listener of mobileListeners) {
            listener('', { id: 'mobile-execution' });
            listener('', { id: 'mobile-execution' });
          }
          if (fail) throw new Error('Mobile action failed');
          return undefined;
        },
        addDumpUpdateListener(listener) {
          mobileListeners.add(listener);
          return () => mobileListeners.delete(listener);
        },
        _createReportSource: mobileSnapshot,
      });
      const web = commonAgent({
        async aiTap() {
          for (const listener of webListeners)
            listener('', { id: 'web-execution' });
        },
        addDumpUpdateListener(listener) {
          webListeners.add(listener);
          return () => webListeners.delete(listener);
        },
        _createReportSource: webSnapshot,
      });
      const registry = new NodeRegistry([
        ...createMidsceneNodes({
          namespace: 'mobile',
          agentClass: testAgentClass,
          getAgent: () => mobile,
        }),
        ...createMidsceneNodes({
          namespace: 'web',
          agentClass: testAgentClass,
          getAgent: () => web,
        }),
      ]);
      const result = await runCollectedCase(
        collected([
          {
            node: 'mobile.aiAct',
            input: { prompt: 'Create a Todo' },
            meta: { continueOnError: true },
          },
          {
            node: 'web.aiTap',
            input: { prompt: 'the completion checkbox' },
            meta: { continueOnError: false },
          },
        ]),
        { resolveNode: registry.require.bind(registry) },
      );

      expect(result.steps.map((step) => step.status)).toEqual([
        fail ? 'failed' : 'success',
        'success',
      ]);
      expect(result.steps.map((step) => step.report?.traces)).toEqual([
        [{ type: 'midscene-execution', executionId: 'mobile-execution' }],
        [{ type: 'midscene-execution', executionId: 'web-execution' }],
      ]);
      expect(mobileSnapshot).toHaveBeenCalledWith(result.runId, [
        'mobile-execution',
      ]);
      expect(webSnapshot).toHaveBeenCalledWith(result.runId, ['web-execution']);
      expect(mobileListeners.size).toBe(0);
      expect(webListeners.size).toBe(0);
      if (fail) expect(result.steps[0].error?.message).toContain('mobile.act');
    },
  );

  it('keeps a timed out observe Step settled while waiting for disposal before Agent reuse', async () => {
    rs.useFakeTimers();
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const observation = {
      frameCount: 4,
      startedAt: 100,
      endedAt: 900,
      assert: rs.fn(),
    };
    const observer = {
      bufferedFrameCount: 1,
      stop: rs.fn(async () => observation),
      dispose: rs.fn(async () => {
        await pending;
      }),
    };
    const agent = {
      ...commonAgent(),
      act: rs.fn(async () => undefined),
      startObserving: rs.fn(async () => observer),
      flushReport: rs.fn(async () => undefined),
    };
    const registry = new NodeRegistry(
      createMidsceneNodes({
        agentClass: testAgentClass,
        getAgent: () => agent,
      }),
    );
    const running = runCollectedCase(
      collected([
        {
          node: 'observe',
          input: { act: 'submit', assert: 'success', settleMs: 1000 },
          meta: { timeoutMs: 20, continueOnError: true },
        },
        {
          node: 'aiAssert',
          input: { prompt: 'next assertion' },
          meta: { continueOnError: false },
        },
      ]),
      { resolveNode: registry.require.bind(registry) },
    );
    try {
      await rs.advanceTimersByTimeAsync(120);
      expect(observer.stop).toHaveBeenCalledOnce();
      expect(observer.dispose).toHaveBeenCalledOnce();
      expect(observation.assert).not.toHaveBeenCalled();
      expect(agent.aiAssert).not.toHaveBeenCalled();
      release();
      const result = await running;
      expect(result.steps.map((step) => step.status)).toEqual([
        'failed',
        'success',
      ]);
      expect(result.steps[0].error?.code).toBe('STEP_TIMEOUT');
      expect(result.steps[0].output).toBeUndefined();
      expect(result.steps[0].durationMs).toBe(20);
      expect(agent.aiAssert).toHaveBeenCalledOnce();
    } finally {
      release();
      await rs.advanceTimersByTimeAsync(1000);
      await running;
      rs.useRealTimers();
    }
  });

  it('continues with the same Agent only after a timed out call has actually finished', async () => {
    rs.useFakeTimers();
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const events: string[] = [];
    const aiAct = rs.fn(
      async (_prompt: unknown, options?: { abortSignal?: AbortSignal }) => {
        await pending;
        events.push('old finished');
        options?.abortSignal?.throwIfAborted();
        return undefined;
      },
    );
    const aiAssert = rs.fn(async () => {
      events.push('next started');
      return undefined;
    });
    const agent = commonAgent({ aiAct, aiAssert });
    const registry = new NodeRegistry(
      createMidsceneNodes({
        getAgent: () => agent,
        agentClass: testAgentClass,
      }),
    );
    const running = runCollectedCase(
      collected([
        {
          node: 'aiAct',
          input: { prompt: 'slow action' },
          meta: { timeoutMs: 20, continueOnError: true },
        },
        {
          node: 'aiAssert',
          input: { prompt: 'next assertion' },
          meta: { timeoutMs: 5, continueOnError: false },
        },
      ]),
      { resolveNode: registry.require.bind(registry) },
    );
    try {
      await rs.advanceTimersByTimeAsync(120);
      expect(aiAssert).not.toHaveBeenCalled();
      release();
      const result = await running;
      expect(result.steps.map((step) => step.status)).toEqual([
        'failed',
        'success',
      ]);
      expect(result.steps[0].error?.code).toBe('STEP_TIMEOUT');
      expect(result.steps[0].durationMs).toBe(20);
      expect(events).toEqual(['old finished', 'next started']);
      expect(result.teardownErrors).toBeUndefined();
    } finally {
      release();
      await rs.advanceTimersByTimeAsync(1000);
      await running;
      rs.useRealTimers();
    }
  });

  it('runs setAIContext from YAML with text, empty text, and omitted context', async () => {
    const setAIContext = rs.fn();
    const agent = { ...commonAgent(), setAIContext };
    const registry = new NodeRegistry(
      createMidsceneNodes({
        getAgent: () => agent,
        agentClass: testAgentClass,
      }),
    );
    expect(registry.require('setAIContext').inputSchema).toBe(
      setAIContextInputSchema,
    );
    const result = await runCollectedCase(
      collected(
        normalizeSteps(
          load(`
- setAIContext:
    target: default
    context: Shared guidance
- setAIContext:
    target: aiAct
    context: ""
- aiAct: Open settings
- setAIContext:
    target: aiAct
`),
          registry.require.bind(registry),
        ),
      ),
      { resolveNode: registry.require.bind(registry) },
    );
    expect(result.status).toBe('success');
    expect(setAIContext.mock.calls).toEqual([
      ['default', 'Shared guidance'],
      ['aiAct', ''],
      ['aiAct', undefined],
    ]);
    expect(agent.aiAct).toHaveBeenCalledWith(
      'Open settings',
      expect.any(Object),
    );
    expect(renderNodeSpec(registry.definitions()).markdown).toContain(
      '### `setAIContext`',
    );
  });

  it('runs _replay from YAML with string shorthand, options, and sourceFile-relative paths', async () => {
    const _replay = rs.fn(async () => undefined);
    const agent = { ...commonAgent(), _replay };
    const registry = new NodeRegistry(
      createMidsceneNodes({
        getAgent: () => agent,
        agentClass: testAgentClass,
      }),
    );
    expect(registry.require('_replay').inputSchema).toBe(replayInputSchema);
    const tempRoot = mkdtempSync(join(tmpdir(), 'midscene-replay-node-'));
    try {
      const yamlDir = join(tempRoot, 'cases', 'checkout');
      const yamlFile = join(yamlDir, 'order.yaml');
      const { mkdirSync } = await import('node:fs');
      mkdirSync(yamlDir, { recursive: true });
      writeFileSync(
        yamlFile,
        `cases:
  - name: checkout replay
    steps:
      - _replay: ../../replays/login.replay.yaml
      - _replay:
          file: ./order.replay.yaml
          options:
            selfHealing: task
            selfHealingLimit: 1
            context: Close promotional modal if visible
`,
      );
      const document = collectWorkflowDocument(
        {
          projectId: 'project',
          sourcePath: 'cases/checkout/order.yaml',
          absolutePath: yamlFile,
        },
        { resolveNode: registry.require.bind(registry) },
      );
      const run = await runCollectedCase(document.cases[0], {
        resolveNode: registry.require.bind(registry),
      });
      expect(run.status).toBe('success');
      expect(run.steps.map((step) => step.output?.summary)).toEqual([
        'Replayed: ../../replays/login.replay.yaml',
        'Replayed: ./order.replay.yaml',
      ]);
      expect(_replay.mock.calls).toEqual([
        [
          join(tempRoot, 'replays', 'login.replay.yaml'),
          { abortSignal: expect.any(AbortSignal) },
        ],
        [
          join(yamlDir, 'order.replay.yaml'),
          {
            selfHealing: 'task',
            selfHealingLimit: 1,
            context: 'Close promotional modal if visible',
            abortSignal: expect.any(AbortSignal),
          },
        ],
      ]);
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
    const spec = renderNodeSpec(registry.definitions()).markdown;
    expect(spec).toContain('### `_replay`');
    expect(spec).toContain('**String shorthand:** Maps to `{ file: value }`.');
  });

  it('documents approved effort, without YAML metadata or planning markers in the native Spec', async () => {
    const aiAct = rs.fn(async () => undefined);
    const registry = new NodeRegistry(
      createMidsceneNodes({
        getAgent: () => commonAgent({ aiAct }),
        agentClass: testAgentClass,
      }),
    );
    const spec = renderNodeSpec(registry.definitions()).markdown;
    for (const field of [
      'resultName',
      'resultPath',
      'captureResult',
      'onFailure',
      'uiContext',
      'Finalize',
      'legacyAction',
      'legacyValidationError',
    ])
      expect(spec).not.toContain(field);
    expect(spec).toContain('"effort"');
    expect(spec).toContain('"deepThink"');
    for (const effort of ['fast', 'balance', 'deepThink']) {
      const result = await runCollectedCase(
        collected([
          {
            node: 'aiAct',
            input: { prompt: 'Checkout', options: { effort } },
            meta: { continueOnError: false },
          },
        ]),
        { resolveNode: registry.require.bind(registry) },
      );
      expect(result.status).toBe('success');
      expect(aiAct).toHaveBeenLastCalledWith(
        'Checkout',
        expect.objectContaining({ effort }),
      );
    }
    expect(
      registry.require('aiLocate').inputSchema!.safeParse({
        prompt: 'Submit',
        options: { uiContext: {} },
      }).success,
    ).toBe(false);
    for (const node of ['aiTap', 'aiScroll'])
      expect(
        registry.require(node).inputSchema!.safeParse({
          prompt: 'Submit',
          options: { uiContext: {} },
        }).success,
      ).toBe(false);
  });
  it('maps case inputs to one Agent from setup context', async () => {
    const aiAct = rs.fn(async () => 'action completed');
    const aiAssert = rs.fn(async () => undefined);
    const aiWaitFor = rs.fn(async () => undefined);
    const recordToReport = rs.fn(async () => undefined);
    const agent = commonAgent({ aiAct, aiAssert, aiWaitFor, recordToReport });
    const getAgent = rs.fn(
      ({ context }: { context: { uiAgent: MidsceneUIAgent } }) =>
        context.uiAgent,
    );
    const nodes = createMidsceneNodes({
      getAgent,
      agentClass: testAgentClass,
    });
    const registry = new NodeRegistry(nodes);

    const result = await runCollectedCase(
      collected([
        {
          node: 'aiAct',
          input: { prompt: 'Create an order', options: { deepThink: true } },
          meta: { continueOnError: false },
        },
        {
          node: 'aiAssert',
          input: {
            prompt: 'The order is paid',
            message: 'Paid state is missing',
            options: { domIncluded: false },
          },
          meta: { continueOnError: false },
        },
        {
          node: 'aiWaitFor',
          input: {
            prompt: 'The order status becomes paid',
            options: { timeoutMs: 30_000, checkIntervalMs: 1_000 },
          },
          meta: { continueOnError: false },
        },
        {
          node: 'recordToReport',
          input: {
            title: 'Order created',
            options: { content: 'order-1' },
          },
          meta: { continueOnError: false },
        },
      ]),
      {
        resolveNode: registry.require.bind(registry),
        context: { uiAgent: agent },
      },
    );

    expect(registry.names()).toEqual([
      ...commonAgentTestRunnerNodeDefinitions.map((node) => node.name),
      'wait',
    ]);
    expect(getAgent).toHaveBeenCalledTimes(4);
    expect(aiAct).toHaveBeenCalledWith('Create an order', {
      deepThink: true,
      abortSignal: expect.any(AbortSignal),
    });
    expect(aiAssert).toHaveBeenCalledWith(
      'The order is paid',
      'Paid state is missing',
      {
        domIncluded: false,
        keepRawResponse: true,
        abortSignal: expect.any(AbortSignal),
      },
    );
    expect(aiWaitFor).toHaveBeenCalledWith('The order status becomes paid', {
      timeoutMs: 30_000,
      checkIntervalMs: 1_000,
      abortSignal: expect.any(AbortSignal),
    });
    expect(recordToReport).toHaveBeenCalledWith('Order created', {
      content: 'order-1',
    });
    expect(result.steps.map((step) => step.output?.summary)).toEqual([
      'action completed',
      'Assertion passed: The order is paid',
      undefined,
      'Recorded to report: Order created',
    ]);
  });

  it('does not inject beforeEach results into aiAct context', async () => {
    const aiAct = rs.fn(async () => 'page reset');
    const agent = commonAgent({ aiAct });
    const registry = new NodeRegistry(
      createMidsceneNodes<{ agent: MidsceneUIAgent }>({
        getAgent: ({ context }) => context.agent,
        agentClass: testAgentClass,
      }),
    );

    const result = await runCollectedCase(
      collected([
        {
          node: 'aiAct',
          input: {
            prompt: 'Reset the page',
            options: { context: 'Use the app reset rules.' },
          },
          meta: { continueOnError: false },
        },
      ]),
      {
        resolveNode: registry.require.bind(registry),
        context: { agent },
        beforeEach: [
          {
            node: 'wait',
            input: { duration: 1, unit: 'ms' },
            meta: { continueOnError: false },
          },
        ],
      },
    );

    expect(result.status).toBe('success');
    expect(aiAct).toHaveBeenCalledWith('Reset the page', {
      context: 'Use the app reset rules.',
      abortSignal: expect.any(AbortSignal),
    });
  });

  it('uses the canonical recordToReport input without an AI call', async () => {
    const recordToReport = rs.fn(async () => undefined);
    const agent = { recordToReport } as unknown as MidsceneUIAgent;
    const nodes = createMidsceneNodes<{ agent: MidsceneUIAgent }>({
      getAgent: ({ context }) => context.agent,
      agentClass: testAgentClass,
    });
    const registry = new NodeRegistry(nodes);

    const result = await runCollectedCase(
      collected([
        {
          node: 'recordToReport',
          input: { title: 'Checkpoint' },
          meta: { continueOnError: false },
        },
      ]),
      {
        resolveNode: registry.require.bind(registry),
        context: { agent },
      },
    );

    expect(result.status).toBe('success');
    expect(recordToReport).toHaveBeenCalledWith('Checkpoint', undefined);
  });

  it('forwards reference images to aiAct and aiAssert as multimodal prompts', async () => {
    const aiAct = rs.fn(async () => 'opened editor');
    const aiAssert = rs.fn(async () => undefined);
    const agent = { aiAct, aiAssert } as unknown as MidsceneUIAgent;
    const registry = new NodeRegistry(
      createMidsceneNodes<{ agent: MidsceneUIAgent }>({
        getAgent: ({ context }) => context.agent,
        agentClass: testAgentClass,
      }),
    );
    const capsule = {
      name: '音乐胶囊',
      url: 'https://example.com/capsule.png',
    };
    const editor = {
      name: '全屏音乐编辑器',
      url: 'https://example.com/editor.jpg',
    };

    const result = await runCollectedCase(
      collected([
        {
          node: 'aiAct',
          input: {
            prompt: {
              prompt: '点击音乐胶囊进入编辑器',
              images: [capsule, editor],
              convertHttpImage2Base64: true,
            },
          },
          meta: { continueOnError: false },
        },
        {
          node: 'aiAssert',
          input: {
            prompt: {
              prompt: '当前页面与全屏音乐编辑器参考图一致',
              images: [editor],
              convertHttpImage2Base64: true,
            },
            options: { screenshotIncluded: true },
          },
          meta: { continueOnError: false },
        },
      ]),
      {
        resolveNode: registry.require.bind(registry),
        context: { agent },
      },
    );

    expect(result.status).toBe('success');
    expect(aiAct).toHaveBeenCalledWith(
      {
        prompt: '点击音乐胶囊进入编辑器',
        images: [capsule, editor],
        convertHttpImage2Base64: true,
      },
      expect.objectContaining({ abortSignal: expect.any(AbortSignal) }),
    );
    expect(aiAssert).toHaveBeenCalledWith(
      {
        prompt: '当前页面与全屏音乐编辑器参考图一致',
        images: [editor],
        convertHttpImage2Base64: true,
      },
      undefined,
      expect.objectContaining({
        screenshotIncluded: true,
        abortSignal: expect.any(AbortSignal),
      }),
    );
  });

  it('reads data.value for all insight names and legacy aliases', async () => {
    const agent = commonAgent();
    const registry = new NodeRegistry([
      ...createMidsceneNodes({
        agentClass: testAgentClass,
        getAgent: () => agent,
      }),
      defineNode({ name: 'use', execute: ({ input }) => ({ data: input }) }),
    ]);
    const names = [
      'boolean',
      'number',
      'string',
      'ask',
      'aiBoolean',
      'aiNumber',
      'aiString',
      'aiAsk',
    ];
    const steps = normalizeSteps([
      ...names.map((name) => ({ [name]: { prompt: 'Read', $: { name } } })),
      {
        use: {
          values: names.map((name) => `\${{ steps.${name}.data.value }}`),
        },
      },
    ]);
    const run = await runCollectedCase(collected(steps), {
      resolveNode: registry.require.bind(registry),
    });
    expect(run.status).toBe('success');
    expect(run.steps.at(-1)?.output?.data).toEqual({
      values: [false, 0, '', '', false, 0, '', ''],
    });
  });

  it('forwards common Agent method options and preserves insight values', async () => {
    const aiTap = rs.fn(async () => undefined);
    const aiBoolean = rs.fn(async () => true);
    const aiNumber = rs.fn(async () => 42);
    const aiString = rs.fn(async () => 'ready');
    const aiAsk = rs.fn(async () => 'details');
    const aiAssert = rs.fn(async () => ({ pass: true }));
    const registry = new NodeRegistry(
      createMidsceneNodes({
        getAgent: () =>
          commonAgent({
            aiTap,
            aiBoolean,
            aiNumber,
            aiString,
            aiAsk,
            aiAssert,
          }),
        agentClass: testAgentClass,
      }),
    );
    const result = await runCollectedCase(
      collected([
        {
          node: 'aiTap',
          input: { prompt: 'Submit', options: { deepLocate: true } },
          meta: { continueOnError: false },
        },
        ...(['aiBoolean', 'aiNumber', 'aiString', 'aiAsk'] as const).map(
          (node) => ({
            node,
            input: { prompt: `Read with ${node}` },
            meta: { continueOnError: false },
          }),
        ),
        {
          node: 'aiAssert',
          input: {
            prompt: 'The result is visible',
            options: { keepRawResponse: true },
          },
          meta: { continueOnError: false },
        },
      ]),
      { resolveNode: registry.require.bind(registry) },
    );

    expect(result.status).toBe('success');
    expect(aiTap).toHaveBeenCalledWith(
      'Submit',
      expect.objectContaining({ deepLocate: true }),
    );
    expect(result.steps.slice(1, 5).map((step) => step.output?.data)).toEqual([
      { value: true },
      { value: 42 },
      { value: 'ready' },
      { value: 'details' },
    ]);
    expect(aiAssert).toHaveBeenCalledWith(
      'The result is visible',
      undefined,
      expect.objectContaining({
        keepRawResponse: true,
        abortSignal: expect.any(AbortSignal),
      }),
    );
    expect(result.steps[5].output?.data).toEqual({ pass: true });
  });

  it.each(['The result is visible', '', undefined])(
    'accepts successful raw assertions with undefined message and thought %s',
    async (thought) => {
      const aiAssert = rs.fn(async () => ({
        pass: true,
        thought,
        message: undefined,
      }));
      const registry = new NodeRegistry(
        createMidsceneNodes({
          getAgent: () => commonAgent({ aiAssert }),
          agentClass: testAgentClass,
        }),
      );

      const result = await runCollectedCase(
        collected([
          {
            node: 'aiAssert',
            input: {
              prompt: 'The result is visible',
              options: { keepRawResponse: true },
            },
            meta: { continueOnError: false },
          },
        ]),
        { resolveNode: registry.require.bind(registry) },
      );

      expect(result.status).toBe('success');
      expect(result.steps[0].status).toBe('success');
      expect(result.steps[0].output).toStrictEqual({
        summary: 'Assertion passed: The result is visible',
        data: {
          pass: true,
          ...(thought === undefined ? {} : { thought }),
        },
      });
    },
  );

  it('does not inject an earlier Node result into aiAssert options', async () => {
    const stdout = 'x'.repeat(100_000);
    const aiAssert = rs.fn(async () => undefined);
    const registry = new NodeRegistry([
      defineNode({
        name: 'large-output',
        execute() {
          return { data: { stdout } };
        },
      }),
      ...createMidsceneNodes({
        getAgent: () => commonAgent({ aiAssert }),
        agentClass: testAgentClass,
      }),
    ]);

    const result = await runCollectedCase(
      collected([
        {
          node: 'large-output',
          input: {},
          meta: { continueOnError: false },
        },
        {
          node: 'aiAssert',
          input: { prompt: 'The command completed.' },
          meta: { continueOnError: false },
        },
      ]),
      { resolveNode: registry.require.bind(registry) },
    );

    expect(result.steps[0].output?.data).toEqual({ stdout });
    expect(aiAssert).toHaveBeenCalledWith('The command completed.', undefined, {
      keepRawResponse: true,
      abortSignal: expect.any(AbortSignal),
    });
  });

  it('reports the short name when an alias rejects a scalar reference', async () => {
    const registry = new NodeRegistry(
      createMidsceneNodes({
        agentClass: testAgentClass,
        getAgent: () => commonAgent(),
      }),
    );
    const resolveNode = registry.require.bind(registry);
    const steps = normalizeSteps(
      [
        { number: { prompt: 'Count', $: { name: 'count' } } },
        { aiAssert: '${{ steps.count.data.value }}' },
      ],
      resolveNode,
    );
    expect(steps[1]).toMatchObject({ node: 'aiAssert', aliasFor: 'assert' });
    const result = await runCollectedCase(collected(steps), { resolveNode });
    expect(result.steps[1]).toMatchObject({
      node: 'assert',
      input: { prompt: 0 },
      error: {
        code: 'NODE_INPUT_VALIDATION_ERROR',
        details: { node: 'assert' },
      },
    });
  });

  it('rejects invalid node input and missing Agent methods clearly', async () => {
    const nodes = createMidsceneNodes<{ agent: MidsceneUIAgent }>({
      getAgent: ({ context }) => context.agent,
      agentClass: testAgentClass,
    });
    const registry = new NodeRegistry(nodes);
    const run = (
      node: string,
      input: Record<string, unknown>,
      agent: MidsceneUIAgent,
    ) =>
      runCollectedCase(
        collected([{ node, input, meta: { continueOnError: false } }]),
        {
          resolveNode: registry.require.bind(registry),
          context: { agent },
        },
      );

    const invalidOptions = await run(
      'aiAssert',
      {
        prompt: 'Visible',
        options: { abortSignal: true },
      },
      commonAgent(),
    );
    expect(invalidOptions.steps[0].error).toMatchObject({
      code: 'NODE_INPUT_VALIDATION_ERROR',
      message: expect.stringContaining('input validation failed'),
      details: { node: 'assert' },
    });

    const missingMethod = await run(
      'aiAct',
      { prompt: 'Click submit' },
      {} as MidsceneUIAgent,
    );
    expect(missingMethod.steps[0].error).toMatchObject({
      code: 'NODE_EXECUTION_ERROR',
      message: expect.stringContaining('Agent with act()'),
    });
  });

  it('validates factory options during static node registration', () => {
    expect(() => createMidsceneNodes({} as never)).toThrow(
      'createMidsceneNodes() requires getAgent or agentProvider.getAgent.',
    );
    expect(() =>
      createMidsceneNodes({ getAgent: () => commonAgent() } as never),
    ).toThrow(
      'createMidsceneNodes() requires agentClass.getTestRunnerNodeDefinitions().',
    );
    expect(() =>
      createMidsceneNodes({
        getAgent: () => commonAgent(),
        agentClass: {},
      } as never),
    ).toThrow(
      'createMidsceneNodes() requires agentClass.getTestRunnerNodeDefinitions().',
    );
  });

  it('releases an AgentProvider scope exactly once after each case attempt', async () => {
    const agent = commonAgent({
      aiAct: rs.fn(async () => 'acted'),
      aiAssert: rs.fn(async () => undefined),
      recordToReport: rs.fn(async () => undefined),
    });
    const getAgent = rs.fn(async (_runId: string) => agent);
    const releaseAgent = rs.fn(async (runId: string) => ({
      reportPath: resolve(`/tmp/${runId}.html`),
    }));
    const registry = new NodeRegistry(
      createMidsceneNodes({
        agentProvider: { getAgent, releaseAgent },
        agentClass: testAgentClass,
      }),
    );

    for (const runId of ['attempt-1', 'attempt-2']) {
      const result = await runCollectedCase(
        collected([
          {
            node: 'aiAct',
            input: { prompt: 'Open checkout' },
            meta: { continueOnError: false },
          },
          {
            node: 'aiAssert',
            input: { prompt: 'Checkout is visible' },
            meta: { continueOnError: false },
          },
        ]),
        {
          resolveNode: registry.require.bind(registry),
          createRunId: () => runId,
        },
      );
      expect(result.status).toBe('success');
      expect(result.reportPaths).toEqual([resolve(`/tmp/${runId}.html`)]);
    }

    expect(getAgent).toHaveBeenCalledTimes(4);
    expect(getAgent.mock.calls.map(([runId]) => runId)).toEqual([
      'attempt-1',
      'attempt-1',
      'attempt-2',
      'attempt-2',
    ]);
    expect(releaseAgent.mock.calls).toEqual([['attempt-1'], ['attempt-2']]);
  });

  it('does not register a built-in agent executor node', () => {
    const registry = new NodeRegistry(
      createMidsceneNodes({
        getAgent: () => commonAgent(),
        agentClass: testAgentClass,
      }),
    );

    expect(registry.get('agent')).toBeUndefined();
  });

  it('aborts a wait node through the active workflow signal', async () => {
    const registry = new NodeRegistry(
      createMidsceneNodes({
        getAgent: () => ({}) as MidsceneUIAgent,
        agentClass: testAgentClass,
      }),
    );
    const controller = new AbortController();
    const pending = runCollectedCase(
      collected([
        {
          node: 'wait',
          input: { duration: 10, unit: 's' },
          meta: { continueOnError: false },
        },
      ]),
      {
        resolveNode: registry.require.bind(registry),
        signal: controller.signal,
      },
    );
    setTimeout(() => controller.abort(new Error('test interrupted')), 5);

    const result = await pending;
    expect(result).toMatchObject({
      status: 'failed',
      steps: [
        {
          status: 'failed',
          error: { message: expect.stringContaining('test interrupted') },
        },
      ],
    });
  });

  it('runs the same Midscene nodes in document scope', async () => {
    const recordToReport = rs.fn(async () => undefined);
    const agent = { recordToReport } as unknown as MidsceneUIAgent;
    const nodes = createMidsceneNodes<{
      agent: MidsceneUIAgent;
    }>({
      getAgent(execution) {
        if (execution.scope !== 'document')
          throw new Error('document scope required');
        expect(execution.document.phase).toBe('beforeAll');
        expect('case' in execution).toBe(false);
        return execution.context.agent;
      },
      agentClass: testAgentClass,
    });
    const registry = new NodeRegistry(nodes);
    const document: CollectedWorkflowDocument = {
      documentId: 'document',
      projectId: 'project',
      sourcePath: 'report.yaml',
      lifecycle: {
        beforeAll: [
          {
            node: 'recordToReport',
            input: { title: 'Document started' },
            meta: { continueOnError: false },
          },
        ],
        beforeEach: [],
        afterEach: [],
        afterAll: [],
      },
      cases: [collected([])],
    };
    const runtime = createDocumentRuntime(document, {
      resolveNode: registry.require.bind(registry),
      projectContext: { agent },
    });

    const result = await runtime.start();
    expect(result.beforeAll[0]).toMatchObject({
      phase: 'beforeAll',
      output: { summary: 'Recorded to report: Document started' },
    });
    expect(recordToReport).toHaveBeenCalledWith('Document started', undefined);
    await runtime.finish();
  });

  it('does not register platform lifecycle nodes in the common preset', () => {
    const nodes = createMidsceneNodes({
      getAgent: () => commonAgent(),
      agentClass: testAgentClass,
    });

    expect(nodes.map((node) => node.name)).not.toContain('launch');
    expect(nodes.map((node) => node.name)).not.toContain('terminate');
  });
  it('captures stable Agent execution ids without parsing dump strings', async () => {
    type DumpListener = Parameters<
      NonNullable<MidsceneUIAgent['addDumpUpdateListener']>
    >[0];
    const listeners = new Set<DumpListener>();
    const emit = (id?: string) => {
      for (const listener of listeners) {
        listener('this is intentionally not JSON', { id });
      }
    };
    const agent = commonAgent({
      async aiAct() {
        emit('execution-act');
        emit('execution-act');
        return 'acted';
      },
      async aiAssert() {
        emit('execution-assert');
        return undefined;
      },
      async recordToReport() {
        emit('execution-record');
      },
      addDumpUpdateListener(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    });
    const registry = new NodeRegistry(
      createMidsceneNodes({
        getAgent: () => agent,
        agentClass: testAgentClass,
      }),
    );

    const result = await runCollectedCase(
      collected([
        {
          node: 'aiAct',
          input: { prompt: 'Act' },
          meta: { continueOnError: false },
        },
        {
          node: 'aiAssert',
          input: { prompt: 'Assert' },
          meta: { continueOnError: false },
        },
        {
          node: 'recordToReport',
          input: { title: 'Record' },
          meta: { continueOnError: false },
        },
      ]),
      { resolveNode: registry.require.bind(registry) },
    );

    expect(result.steps.map((step) => step.report?.traces)).toEqual([
      [
        {
          type: 'midscene-execution',
          executionId: 'execution-act',
        },
      ],
      [
        {
          type: 'midscene-execution',
          executionId: 'execution-assert',
        },
      ],
      [
        {
          type: 'midscene-execution',
          executionId: 'execution-record',
        },
      ],
    ]);
    expect(listeners.size).toBe(0);
  });

  it('keeps a failed Agent execution trace and always removes its listener', async () => {
    type DumpListener = Parameters<
      NonNullable<MidsceneUIAgent['addDumpUpdateListener']>
    >[0];
    const listeners = new Set<DumpListener>();
    const agent = commonAgent({
      async aiAct() {
        for (const listener of listeners) {
          listener('ignored', { id: 'execution-failed' });
        }
        throw new Error('Agent failed');
      },
      addDumpUpdateListener(listener: DumpListener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    });
    const registry = new NodeRegistry(
      createMidsceneNodes({
        getAgent: () => agent,
        agentClass: testAgentClass,
      }),
    );

    const result = await runCollectedCase(
      collected([
        {
          node: 'aiAct',
          input: { prompt: 'Fail' },
          meta: { continueOnError: false },
        },
      ]),
      { resolveNode: registry.require.bind(registry) },
    );

    expect(result.steps[0]).toMatchObject({
      status: 'failed',
      report: {
        traces: [
          {
            type: 'midscene-execution',
            executionId: 'execution-failed',
          },
        ],
      },
    });
    expect(listeners.size).toBe(0);
  });

  it('removes the Agent dump listener as soon as a timed out Step aborts', async () => {
    type DumpListener = Parameters<
      NonNullable<MidsceneUIAgent['addDumpUpdateListener']>
    >[0];
    const listeners = new Set<DumpListener>();
    let signal: AbortSignal | undefined;
    const agent = commonAgent({
      aiAct(
        _prompt: unknown,
        options?: { abortSignal?: AbortSignal },
      ): Promise<string> {
        signal = options?.abortSignal;
        return new Promise(() => {});
      },
      addDumpUpdateListener(listener: DumpListener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    });
    const registry = new NodeRegistry(
      createMidsceneNodes({
        getAgent: () => agent,
        agentClass: testAgentClass,
      }),
    );

    const result = await runCollectedCase(
      collected([
        {
          node: 'aiAct',
          input: { prompt: 'Time out' },
          meta: { continueOnError: false, timeoutMs: 10 },
        },
      ]),
      { resolveNode: registry.require.bind(registry) },
    );

    expect(result.steps[0]).toMatchObject({
      status: 'failed',
      error: { code: 'STEP_TIMEOUT' },
    });
    expect(signal?.aborted).toBe(true);
    expect(listeners.size).toBe(0);
  });

  it('marks overlapping Midscene Test scopes as not started when they share one Agent instance', async () => {
    let resolveEntered!: () => void;
    const entered = new Promise<void>((resolve) => {
      resolveEntered = resolve;
    });
    let releaseFirst!: () => void;
    const release = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const agent = commonAgent({
      async aiAct() {
        resolveEntered();
        await release;
        return 'done';
      },
    });
    const registry = new NodeRegistry(
      createMidsceneNodes({
        getAgent: () => agent,
        agentClass: testAgentClass,
      }),
    );
    const run = (runId: string) =>
      runCollectedCase(
        collected([
          {
            node: 'aiAct',
            input: { prompt: runId },
            meta: { continueOnError: false },
          },
        ]),
        {
          resolveNode: registry.require.bind(registry),
          createRunId: () => runId,
        },
      );

    const firstRun = run('scope-first');
    await entered;
    const secondResult = await run('scope-second');
    releaseFirst();
    const firstResult = await firstRun;

    expect(firstResult.status).toBe('success');
    expect(secondResult.steps[0]).toMatchObject({
      status: 'not-run',
      blockedBy: 'scope-first:steps:0',
      error: { code: 'RESOURCE_OPERATION_PENDING' },
    });
    expect(secondResult.steps[0].startedAt).toBeUndefined();
  });
});
