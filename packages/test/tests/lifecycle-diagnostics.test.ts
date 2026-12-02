import { AsyncLocalStorage } from 'node:async_hooks';
import { channel, tracingChannel } from 'node:diagnostics_channel';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from '@rstest/core';
import {
  TEST_RUN_EXECUTION_CHANNEL,
  TEST_RUN_LIFECYCLE_CHANNEL,
  type TestRunExecutionContext,
  type TestRunLifecycleEvent,
  runTestProject,
} from '../src/cli';
import { runTestCli } from '../src/cli/test-command';

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'midscene-lifecycle-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('test lifecycle diagnostics channels', () => {
  it('emits run-init, run-config-loaded, and run-finish with setup-propagated platform', async () => {
    const dir = createTempDir();
    writeFileSync(
      join(dir, 'midscene.config.mjs'),
      `export default {
        projects: [{
          name: 'android-smoke',
          setup: {
            name: 'mock-android-setup',
            setup: async () => ({ platform: 'android' }),
          },
          nodes: [{
            name: 'noop',
            execute: async () => ({ data: 'ok' }),
          }],
        }],
      };`,
    );
    writeFileSync(
      join(dir, 'smoke.yaml'),
      `cases:
  - name: pass
    steps:
      - noop: {}
`,
    );

    const events: TestRunLifecycleEvent[] = [];
    const listener = (message: unknown) => {
      events.push(message as TestRunLifecycleEvent);
    };
    const ch = channel(TEST_RUN_LIFECYCLE_CHANNEL);
    ch.subscribe(listener);
    try {
      const result = await runTestProject({ cwd: dir, projectRoot: dir });
      expect(result.status).toBe('success');
      expect(result.projects[0]?.platform).toBe('android');

      expect(events.map((e) => e.type)).toEqual([
        'run-init',
        'run-config-loaded',
        'run-finish',
      ]);
      const [init, loaded, finish] = events;
      expect(init.runId).toBe(result.runId);
      expect(init.entrypoint).toBe('sdk');
      expect(
        loaded.type === 'run-config-loaded' && loaded.projectNames,
      ).toEqual(['android-smoke']);
      expect(finish.type === 'run-finish' && finish.stage).toBe('execution');
      expect(finish.type === 'run-finish' && finish.aborted).toBe(false);
      expect(finish.type === 'run-finish' && finish.result?.runId).toBe(
        result.runId,
      );
      expect(
        finish.type === 'run-finish' && finish.result?.projects[0]?.platform,
      ).toBe('android');
    } finally {
      ch.unsubscribe(listener);
    }
  });

  it('isolates concurrent runs via tracingChannel AsyncLocalStorage and supports late config-time subscribers', async () => {
    const observedByCase = new Map<string, string | undefined>();
    const als = new AsyncLocalStorage<string>();
    const execChannel = tracingChannel<unknown, TestRunExecutionContext>(
      TEST_RUN_EXECUTION_CHANNEL,
    );
    const lifecycleChannel = channel(TEST_RUN_LIFECYCLE_CHANNEL);
    const lateEvents: TestRunLifecycleEvent[] = [];
    const lateListener = (message: unknown) => {
      lateEvents.push(message as TestRunLifecycleEvent);
    };

    let registered = false;
    (globalThis as Record<string, unknown>).__midsceneTestLateRegister = () => {
      if (registered) return;
      registered = true;
      lifecycleChannel.subscribe(lateListener);
      execChannel.start.bindStore(als, (ctx) => ctx.runId);
    };
    (globalThis as Record<string, unknown>).__midsceneTestRecordRunId = (
      tag: string,
    ) => {
      observedByCase.set(tag, als.getStore());
    };

    const dirA = createTempDir();
    const dirB = createTempDir();
    for (const [dir, tag] of [
      [dirA, 'run-a'],
      [dirB, 'run-b'],
    ] as const) {
      writeFileSync(
        join(dir, 'midscene.config.mjs'),
        `globalThis.__midsceneTestLateRegister?.();
        export default {
          projects: [{
            name: '${tag}',
            setup: {
              name: 'setup-${tag}',
              setup: async () => ({ platform: 'web' }),
            },
            nodes: [{
              name: 'probe',
              execute: async () => {
                await new Promise((r) => setTimeout(r, ${tag === 'run-a' ? 30 : 10}));
                globalThis.__midsceneTestRecordRunId('${tag}');
                return { data: '${tag}' };
              },
            }],
          }],
        };`,
      );
      writeFileSync(
        join(dir, 'case.yaml'),
        `cases:
  - name: ${tag}
    steps:
      - probe: {}
`,
      );
    }

    try {
      const [resA, resB] = await Promise.all([
        runTestProject({ cwd: dirA, projectRoot: dirA }),
        runTestProject({ cwd: dirB, projectRoot: dirB }),
      ]);
      expect(observedByCase.get('run-a')).toBe(resA.runId);
      expect(observedByCase.get('run-b')).toBe(resB.runId);
      expect(resA.runId).not.toBe(resB.runId);
      expect(
        lateEvents.filter((e) => e.type === 'run-config-loaded').length,
      ).toBeGreaterThanOrEqual(2);
      expect(
        lateEvents
          .filter((e) => e.type === 'run-finish')
          .map((e) => e.runId)
          .sort(),
      ).toEqual([resA.runId, resB.runId].sort());
    } finally {
      lifecycleChannel.unsubscribe(lateListener);
      execChannel.start.unbindStore(als);
      (globalThis as Record<string, unknown>).__midsceneTestLateRegister =
        undefined;
      (globalThis as Record<string, unknown>).__midsceneTestRecordRunId =
        undefined;
    }
  });

  it('emits run-finish on prepare errors and distinguishes CLI runs from auxiliary commands', async () => {
    const dir = createTempDir();
    writeFileSync(
      join(dir, 'midscene.config.mjs'),
      `export default {
        projects: [{
          name: 'only-project',
          nodes: [{ name: 'noop', execute: async () => ({}) }],
        }],
      };`,
    );
    writeFileSync(
      join(dir, 'ok.yaml'),
      `cases:
  - name: ok
    steps:
      - noop: {}
`,
    );

    const events: TestRunLifecycleEvent[] = [];
    const listener = (message: unknown) => {
      events.push(message as TestRunLifecycleEvent);
    };
    const ch = channel(TEST_RUN_LIFECYCLE_CHANNEL);
    ch.subscribe(listener);
    const logs: string[] = [];
    const io = {
      log: (m: string) => logs.push(m),
      error: (m: string) => logs.push(m),
    };
    try {
      // Auxiliary commands must emit zero lifecycle events.
      expect(await runTestCli(['--help'], io)).toBe(0);
      expect(await runTestCli(['--version'], io)).toBe(0);
      expect(await runTestCli(['nodes', dir], io)).toBe(0);
      expect(events).toHaveLength(0);

      // Prepare failure (unknown project) must still emit run-init, run-config-loaded, and run-finish(prepare).
      await expect(
        runTestProject({ cwd: dir, projectRoot: dir, projectNames: ['nope'] }),
      ).rejects.toThrow(/Unknown Midscene project/);
      expect(events.map((e) => e.type)).toEqual([
        'run-init',
        'run-config-loaded',
        'run-finish',
      ]);
      const prepareFinish = events[2];
      expect(prepareFinish.type === 'run-finish' && prepareFinish.stage).toBe(
        'prepare',
      );
      expect(
        prepareFinish.type === 'run-finish' && prepareFinish.error,
      ).toBeInstanceOf(Error);

      // CLI run emits run-init, run-config-loaded, and run-finish with entrypoint=cli.
      events.length = 0;
      const exitCode = await runTestCli(
        ['--config', join(dir, 'midscene.config.mjs')],
        io,
      );
      expect(exitCode).toBe(0);
      expect(events.map((e) => e.type)).toEqual([
        'run-init',
        'run-config-loaded',
        'run-finish',
      ]);
      expect(events[0].entrypoint).toBe('cli');
      expect(events[2].type === 'run-finish' && events[2].result?.status).toBe(
        'success',
      );
    } finally {
      ch.unsubscribe(listener);
    }
  });

  it('emits run-finish with failed result when setup throws', async () => {
    const dir = createTempDir();
    writeFileSync(
      join(dir, 'midscene.config.mjs'),
      `export default {
        projects: [{
          name: 'broken-setup',
          setup: {
            name: 'failing-setup',
            setup: async () => {
              throw new Error('device unavailable');
            },
          },
          nodes: [{ name: 'noop', execute: async () => ({}) }],
        }],
      };`,
    );
    writeFileSync(
      join(dir, 'ok.yaml'),
      `cases:
  - name: ok
    steps:
      - noop: {}
`,
    );

    const events: TestRunLifecycleEvent[] = [];
    const listener = (message: unknown) => {
      events.push(message as TestRunLifecycleEvent);
    };
    const ch = channel(TEST_RUN_LIFECYCLE_CHANNEL);
    ch.subscribe(listener);
    try {
      const result = await runTestProject({ cwd: dir, projectRoot: dir });
      expect(result.status).toBe('failed');
      expect(events.map((e) => e.type)).toEqual([
        'run-init',
        'run-config-loaded',
        'run-finish',
      ]);
      const finish = events[2];
      expect(finish.type === 'run-finish' && finish.stage).toBe('execution');
      expect(finish.type === 'run-finish' && finish.aborted).toBe(false);
      expect(finish.type === 'run-finish' && finish.result?.status).toBe(
        'failed',
      );
      expect(
        finish.type === 'run-finish' &&
          finish.result?.projects[0]?.lifecycle?.setupError?.message,
      ).toContain('device unavailable');
    } finally {
      ch.unsubscribe(listener);
    }
  });
});
