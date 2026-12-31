import type { IOSAgent as PlatformAgent } from '@midscene/ios';
import type { MidsceneUIAgent } from '../src/midscene';
import { createMockMidsceneAgent } from './mock-midscene-agent';
type IOSRunnerAgent = MidsceneUIAgent &
  Pick<
    PlatformAgent,
    'launch' | 'terminate' | 'runWdaRequest' | 'home' | 'appSwitcher'
  >;
import { createRequire } from 'node:module';
import { createMidsceneNodes } from '../src/midscene';
const { IOSAgent } = createRequire(import.meta.url)('@midscene/ios');
import { describe, expect, it, rs } from '@rstest/core';
import { NodeRegistry } from '../src';
import { runCollectedCase } from '../src/engine/run-collected-case';

import type { CollectedCase } from '../src/parser/types';

const collected = (
  steps: CollectedCase['definition']['steps'],
): CollectedCase => ({
  caseId: 'ios-nodes',
  projectId: 'project',
  sourcePath: 'flows/ios.yaml',
  caseIndex: 0,
  definition: { name: 'ios nodes', steps },
});

const iosAgent = (overrides: Partial<IOSRunnerAgent> = {}): IOSRunnerAgent => ({
  ...createMockMidsceneAgent(),
  launch: rs.fn(async () => undefined),
  terminate: rs.fn(async () => undefined),
  runWdaRequest: rs.fn(async () => undefined),
  home: rs.fn(async () => undefined),
  appSwitcher: rs.fn(async () => undefined),
  ...overrides,
});

describe('IOSAgent Nodes', () => {
  it('runs WDA requests and returns their structured response', async () => {
    const runWdaRequest = rs.fn(async () => ({ value: { scale: 3 } }));
    const registry = new NodeRegistry(
      createMidsceneNodes({
        agentClass: IOSAgent,
        getAgent: () => iosAgent({ runWdaRequest }),
      }),
    );
    expect(registry.names()).toEqual(
      expect.arrayContaining([
        'aiAct',
        'wait',
        'launch',
        'terminate',
        'runWdaRequest',
        'home',
        'appSwitcher',
      ]),
    );
    expect(registry.require('runWdaRequest').outputDescription).toBe(
      'JSON response payload returned by WebDriverAgent.',
    );
    const result = await runCollectedCase(
      collected([
        {
          node: 'runWdaRequest',
          input: {
            request: {
              method: 'POST',
              endpoint: '/wda/pressButton',
              data: { name: 'home' },
            },
          },
          meta: { continueOnError: false },
        },
      ]),
      { resolveNode: registry.require.bind(registry), context: undefined },
    );

    expect(result.status).toBe('success');
    expect(runWdaRequest).toHaveBeenCalledWith({
      method: 'POST',
      endpoint: '/wda/pressButton',
      data: { name: 'home' },
    });
    expect(result.steps[0].output?.data).toEqual({ value: { scale: 3 } });
  });

  it('owns and delegates iOS lifecycle nodes', async () => {
    const launch = rs.fn(async () => undefined);
    const terminate = rs.fn(async () => undefined);
    const registry = new NodeRegistry(
      createMidsceneNodes({
        agentClass: IOSAgent,
        getAgent: () => iosAgent({ launch, terminate }),
      }),
    );
    const result = await runCollectedCase(
      collected([
        {
          node: 'launch',
          input: { uri: 'com.example.app' },
          meta: { continueOnError: false },
        },
        {
          node: 'terminate',
          input: { uri: 'com.example.app' },
          meta: { continueOnError: false },
        },
      ]),
      { resolveNode: registry.require.bind(registry), context: undefined },
    );

    expect(result.status).toBe('success');
    expect(launch).toHaveBeenCalledWith('com.example.app');
    expect(terminate).toHaveBeenCalledWith('com.example.app');
  });

  it('rejects unsupported methods and missing Agent capability', async () => {
    const registry = new NodeRegistry(
      createMidsceneNodes({
        agentClass: IOSAgent,
        getAgent: () => ({}) as never,
      }),
    );
    const invalidMethod = await runCollectedCase(
      collected([
        {
          node: 'runWdaRequest',
          input: { request: { method: 'PATCH', endpoint: '/status' } },
          meta: { continueOnError: false },
        },
      ]),
      { resolveNode: registry.require.bind(registry), context: undefined },
    );
    expect(invalidMethod.steps[0].error?.code).toBe(
      'NODE_INPUT_VALIDATION_ERROR',
    );

    const missingMethod = await runCollectedCase(
      collected([
        {
          node: 'runWdaRequest',
          input: { request: { method: 'GET', endpoint: '/status' } },
          meta: { continueOnError: false },
        },
      ]),
      { resolveNode: registry.require.bind(registry), context: undefined },
    );
    expect(missingMethod.steps[0].error?.message).toContain(
      'iOS Agent with runWdaRequest()',
    );

    const lifecycleResult = await runCollectedCase(
      collected([
        {
          node: 'terminate',
          input: { uri: 'com.example.app' },
          meta: { continueOnError: false },
        },
      ]),
      { resolveNode: registry.require.bind(registry), context: undefined },
    );
    expect(lifecycleResult.steps[0].error?.message).toContain(
      'iOS Agent with terminate()',
    );
  });
});
