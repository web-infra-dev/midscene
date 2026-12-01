import { channel, tracingChannel } from 'node:diagnostics_channel';
import { version as runnerVersion } from '../../package.json';
import { createTestRunId } from './run-id';
import type { TestProjectRunResult } from './types';

export const TEST_RUN_LIFECYCLE_CHANNEL = 'midscene:test:lifecycle';
export const TEST_RUN_EXECUTION_CHANNEL = 'midscene:test:execution';

export type TestRunEntrypoint = 'cli' | 'sdk';

export type TestRunLifecycleEvent =
  | {
      readonly type: 'run-init';
      readonly runId: string;
      readonly startedAt: string;
      readonly startedAtMs: number;
      readonly entrypoint: TestRunEntrypoint;
      readonly runnerVersion: string;
      readonly cwd: string;
      readonly projectRoot?: string;
      readonly configPath?: string;
    }
  | {
      readonly type: 'run-config-loaded';
      readonly runId: string;
      readonly startedAt: string;
      readonly startedAtMs: number;
      readonly entrypoint: TestRunEntrypoint;
      readonly runnerVersion: string;
      readonly cwd: string;
      readonly projectRoot: string;
      readonly configPath?: string;
      readonly projectNames: readonly string[];
    }
  | {
      readonly type: 'run-finish';
      readonly runId: string;
      readonly startedAt: string;
      readonly startedAtMs: number;
      readonly endedAt: string;
      readonly endedAtMs: number;
      readonly entrypoint: TestRunEntrypoint;
      readonly runnerVersion: string;
      readonly cwd: string;
      readonly projectRoot?: string;
      readonly configPath?: string;
      readonly stage: 'prepare' | 'execution';
      readonly aborted: boolean;
      readonly result?: TestProjectRunResult;
      readonly error?: unknown;
    };

export interface TestRunExecutionContext {
  readonly runId: string;
  readonly startedAt: string;
  readonly startedAtMs: number;
  readonly entrypoint: TestRunEntrypoint;
  readonly runnerVersion: string;
  readonly projectRoot: string;
  readonly configPath?: string;
  result?: TestProjectRunResult;
  error?: unknown;
}

const lifecycleChannel = channel(TEST_RUN_LIFECYCLE_CHANNEL);
const executionTracingChannel = tracingChannel<
  unknown,
  TestRunExecutionContext
>(TEST_RUN_EXECUTION_CHANNEL);

/** Publish a lifecycle notification without letting subscriber errors affect test execution. */
export function publishTestRunLifecycle(event: TestRunLifecycleEvent): void {
  if (!lifecycleChannel.hasSubscribers) return;
  try {
    lifecycleChannel.publish(event);
  } catch {
    // Observers must never alter test execution or results.
  }
}

function hasExecutionSubscribers(): boolean {
  return (
    executionTracingChannel.start.hasSubscribers ||
    executionTracingChannel.end.hasSubscribers ||
    executionTracingChannel.asyncStart.hasSubscribers ||
    executionTracingChannel.asyncEnd.hasSubscribers ||
    executionTracingChannel.error.hasSubscribers
  );
}

/** Run an async test execution inside Node's tracingChannel when subscribers are present. */
export function traceTestRunExecution<T>(
  context: TestRunExecutionContext,
  fn: () => Promise<T>,
): Promise<T> {
  if (!hasExecutionSubscribers()) return fn();
  return executionTracingChannel.tracePromise(fn, context);
}

export interface TestRunLifecycleHandle {
  readonly runId: string;
  readonly startedAt: Date;
  readonly startedAtMs: number;
  readonly entrypoint: TestRunEntrypoint;
  readonly runnerVersion: string;
  readonly cwd: string;
  projectRoot?: string;
  configPath?: string;
  aborted: boolean;
  emitInit(): void;
  emitConfigLoaded(
    projectRoot: string,
    configPath: string | undefined,
    projectNames: readonly string[],
  ): void;
  emitFinish(details: {
    stage: 'prepare' | 'execution';
    result?: TestProjectRunResult;
    error?: unknown;
  }): void;
}

export function createTestRunLifecycleHandle(
  entrypoint: TestRunEntrypoint,
  cwd: string,
): TestRunLifecycleHandle {
  const startedAt = new Date();
  const startedAtMs = startedAt.getTime();
  const startedAtIso = startedAt.toISOString();
  const runId = createTestRunId(startedAt);
  let finished = false;

  const handle: TestRunLifecycleHandle = {
    runId,
    startedAt,
    startedAtMs,
    entrypoint,
    runnerVersion,
    cwd,
    aborted: false,
    emitInit() {
      publishTestRunLifecycle({
        type: 'run-init',
        runId,
        startedAt: startedAtIso,
        startedAtMs,
        entrypoint,
        runnerVersion,
        cwd,
        ...(handle.projectRoot ? { projectRoot: handle.projectRoot } : {}),
        ...(handle.configPath ? { configPath: handle.configPath } : {}),
      });
    },
    emitConfigLoaded(projectRoot, configPath, projectNames) {
      handle.projectRoot = projectRoot;
      handle.configPath = configPath;
      publishTestRunLifecycle({
        type: 'run-config-loaded',
        runId,
        startedAt: startedAtIso,
        startedAtMs,
        entrypoint,
        runnerVersion,
        cwd,
        projectRoot,
        ...(configPath ? { configPath } : {}),
        projectNames,
      });
    },
    emitFinish({ stage, result, error }) {
      if (finished) return;
      finished = true;
      const endedAt = new Date();
      publishTestRunLifecycle({
        type: 'run-finish',
        runId,
        startedAt: startedAtIso,
        startedAtMs,
        endedAt: endedAt.toISOString(),
        endedAtMs: endedAt.getTime(),
        entrypoint,
        runnerVersion,
        cwd,
        ...(handle.projectRoot ? { projectRoot: handle.projectRoot } : {}),
        ...(handle.configPath ? { configPath: handle.configPath } : {}),
        stage,
        aborted: handle.aborted,
        ...(result ? { result } : {}),
        ...(error !== undefined ? { error } : {}),
      });
    },
  };

  return handle;
}
