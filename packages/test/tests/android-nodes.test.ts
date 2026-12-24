import type { AndroidAgent as PlatformAgent } from '@midscene/android';
import type { MidsceneUIAgent } from '../src/midscene';
import { createMockMidsceneAgent } from './mock-midscene-agent';
type AndroidRunnerAgent = MidsceneUIAgent &
  Pick<
    PlatformAgent,
    'launch' | 'terminate' | 'runAdbShell' | 'back' | 'home' | 'recentApps'
  >;
import { createRequire } from 'node:module';
import { createMidsceneNodes } from '../src/midscene';
const { AndroidAgent } = createRequire(import.meta.url)('@midscene/android');
import { describe, expect, it, rs } from '@rstest/core';
import { NodeRegistry } from '../src';

import { runCollectedCase } from '../src/engine/run-collected-case';
import type { CollectedCase } from '../src/parser/types';

const collected = (
  steps: CollectedCase['definition']['steps'],
): CollectedCase => ({
  caseId: 'android-nodes',
  projectId: 'project',
  sourcePath: 'flows/android.yaml',
  caseIndex: 0,
  definition: { name: 'android nodes', steps },
});

const androidAgent = (
  overrides: Partial<AndroidRunnerAgent> = {},
): AndroidRunnerAgent => ({
  ...createMockMidsceneAgent(),
  launch: rs.fn(async () => undefined),
  terminate: rs.fn(async () => undefined),
  runAdbShell: rs.fn(async () => ''),
  back: rs.fn(async () => undefined),
  home: rs.fn(async () => undefined),
  recentApps: rs.fn(async () => undefined),
  ...overrides,
});

describe('AndroidAgent Nodes', () => {
  it('namespaces platform and common Nodes while preserving Agent method names', async () => {
    const agent = androidAgent();
    const registry = new NodeRegistry(
      createMidsceneNodes({
        namespace: 'mobile',
        agentClass: AndroidAgent,
        getAgent: () => agent,
      }),
    );
    expect(registry.names()).toEqual(
      expect.arrayContaining(['mobile.launch', 'mobile.aiAct', 'mobile.wait']),
    );
    expect(registry.get('launch')).toBeUndefined();
    const outputSchema = registry.require('mobile.runAdbShell').outputSchema!;
    expect(outputSchema.safeParse({ stdout: 'ok' }).success).toBe(true);
    expect(outputSchema.safeParse({ stdout: 1 }).success).toBe(false);
    const result = await runCollectedCase(
      collected([
        {
          node: 'mobile.launch',
          input: { uri: 'com.example.app' },
          meta: { continueOnError: false },
        },
      ]),
      { resolveNode: registry.require.bind(registry) },
    );

    expect(result.status).toBe('success');
    expect(agent.launch).toHaveBeenCalledWith('com.example.app');
  });

  it('preserves the Agent runAdbShell options object', async () => {
    const runAdbShell = rs.fn(async () => 'package:com.example.app');
    const registry = new NodeRegistry(
      createMidsceneNodes({
        agentClass: AndroidAgent,
        getAgent: () => androidAgent({ runAdbShell }),
      }),
    );
    expect(registry.names()).toEqual(
      expect.arrayContaining([
        'aiAct',
        'wait',
        'launch',
        'terminate',
        'runAdbShell',
        'back',
        'home',
        'recentApps',
      ]),
    );
    const result = await runCollectedCase(
      collected([
        {
          node: 'runAdbShell',
          input: {
            command: 'pm list packages',
            options: { timeout: 5_000 },
          },
          meta: { continueOnError: false },
        },
      ]),
      { resolveNode: registry.require.bind(registry), context: undefined },
    );

    expect(result.status).toBe('success');
    expect(runAdbShell).toHaveBeenCalledWith('pm list packages', {
      timeout: 5_000,
    });
    expect(result.steps[0].output?.data).toEqual({
      stdout: 'package:com.example.app',
    });
  });

  it('accepts canonical command input and rejects adb-prefixed commands', async () => {
    const runAdbShell = rs.fn(async () => 'ok');
    const registry = new NodeRegistry(
      createMidsceneNodes({
        agentClass: AndroidAgent,
        getAgent: () => androidAgent({ runAdbShell }),
      }),
    );
    const shorthand = await runCollectedCase(
      collected([
        {
          node: 'runAdbShell',
          input: { command: 'dumpsys battery' },
          meta: { continueOnError: false },
        },
      ]),
      { resolveNode: registry.require.bind(registry), context: undefined },
    );
    expect(shorthand.status).toBe('success');
    expect(runAdbShell).toHaveBeenCalledWith('dumpsys battery', undefined);

    const prefixed = await runCollectedCase(
      collected([
        {
          node: 'runAdbShell',
          input: { command: 'adb shell dumpsys battery' },
          meta: { continueOnError: false },
        },
      ]),
      { resolveNode: registry.require.bind(registry), context: undefined },
    );
    expect(prefixed.steps[0].error?.message).toContain(
      'must not include an adb',
    );
  });

  it('owns and delegates Android lifecycle nodes', async () => {
    const launch = rs.fn(async () => undefined);
    const terminate = rs.fn(async () => undefined);
    const registry = new NodeRegistry(
      createMidsceneNodes({
        agentClass: AndroidAgent,
        getAgent: () => androidAgent({ launch, terminate }),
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

  it('validates Agent capability', async () => {
    const registry = new NodeRegistry(
      createMidsceneNodes({
        agentClass: AndroidAgent,
        getAgent: () => ({}) as never,
      }),
    );
    const result = await runCollectedCase(
      collected([
        {
          node: 'runAdbShell',
          input: { command: 'id' },
          meta: { continueOnError: false },
        },
      ]),
      { resolveNode: registry.require.bind(registry), context: undefined },
    );
    expect(result.steps[0].error?.message).toContain(
      'Android Agent with runAdbShell()',
    );

    const lifecycleResult = await runCollectedCase(
      collected([
        {
          node: 'launch',
          input: { uri: 'com.example.app' },
          meta: { continueOnError: false },
        },
      ]),
      { resolveNode: registry.require.bind(registry), context: undefined },
    );
    expect(lifecycleResult.steps[0].error?.message).toContain(
      'Android Agent with launch()',
    );
  });
});
