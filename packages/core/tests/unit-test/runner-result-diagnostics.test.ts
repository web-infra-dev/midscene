import {
  NodeExecutionError,
  WorkflowError,
  cleanupResources,
  defineNode,
  getResourceCleanupCompletion,
  getResourceCleanupSnapshot,
  isFatalDeviceError,
  normalizeNodeExecutionError,
  observeResourceOperations,
  resolveRetryPolicy,
  runWorkflowDocument,
  sanitizeReportError,
  trackResourceOperation,
} from '@/test-runner';
import { computeBackoffDelay } from '@/test-runner/engine/scheduler';
import { collectLegacyYamlDocument } from '@/yaml/test-runner-compat';
import { afterEach, describe, expect, rs, test } from '@rstest/core';

const document = () =>
  collectLegacyYamlDocument({
    tasks: [{ name: 'case', flow: [{ javascript: 'work()' }] }],
  });
const gate = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
};
afterEach(() => {
  rs.useRealTimers();
});

describe('structured execution diagnostics', () => {
  test('keeps runtime TypeError stacks through Node wrapping and JSON transport', async () => {
    const result = await runWorkflowDocument(document(), {
      resolveNode: () =>
        defineNode({
          name: 'javascript',
          execute() {
            const value = JSON.parse('null') as { id: string };
            return { data: value.id };
          },
        }),
    });
    const error = result.cases[0].run?.steps[0].error as NodeExecutionError;
    expect(error).toBeInstanceOf(NodeExecutionError);
    expect(error.cause).toBeInstanceOf(TypeError);
    const original = error.cause as TypeError;
    const value = JSON.parse(JSON.stringify(error));
    expect(value.stack).toBe(error.stack);
    expect(value.cause.name).toBe('TypeError');
    expect(value.cause.stack).toBe(original.stack);
    expect(value.cause.stack).toContain('runner-result-diagnostics.test.ts');
    expect(sanitizeReportError(value)).toEqual(value);
  });

  test('keeps long stacks and aggregate error branches without the message length limit', () => {
    const leaf = new Error('failure');
    leaf.stack = `Error: failure\n${'    at userFunction (user-config.ts:42:5)\n'.repeat(200)}`;
    const error = new AggregateError([leaf], 'aggregate', { cause: leaf });
    const value = sanitizeReportError(error);
    expect(value.stack).toBe(error.stack);
    expect(value.cause?.stack).toBe(leaf.stack);
    expect(value.errors?.[0].stack).toBe(leaf.stack);
    expect(sanitizeReportError(JSON.parse(JSON.stringify(value)))).toEqual(
      value,
    );
  });

  test('bounds exceptional stack sizes with an explicit truncation marker', () => {
    const error = new Error('failure');
    error.stack = `Error: failure\n${'    at 调用 (user-config.ts:42:5)\n'.repeat(10_000)}`;
    const value = sanitizeReportError(error);
    expect(value.truncated).toBe(true);
    expect(value.stack).toContain('user-config.ts:42:5');
    expect(value.stack).toContain('truncated: stack trace size limit');
    expect(
      new TextEncoder().encode(JSON.stringify(value)).byteLength,
    ).toBeLessThanOrEqual(64 * 1024);
  });

  test('preserves nested messages and bounds fatal-error traversal', () => {
    const leaf = new Error(
      'password="private value", Authorization: Bearer private-bearer, https://user:private-password@example.test',
    );
    const value = sanitizeReportError(new Error('outer', { cause: leaf }));
    expect(value.cause?.message).toBe(leaf.message);
    expect(sanitizeReportError(value)).toEqual(value);
    const cyclic = new Error('cyclic');
    cyclic.cause = cyclic;
    expect(isFatalDeviceError(cyclic)).toBe(false);
    expect(
      isFatalDeviceError(
        new AggregateError([new Error('device offline')], 'cleanup'),
      ),
    ).toBe(true);
  });
  test('preserves causes and aggregate branches in JSON transport', () => {
    const leaf = new WorkflowError('request failed', {
      code: 'REQUEST_FAILED',
      details: { password: 'do-not-publish', attempt: 2 },
    });
    const error = new NodeExecutionError(
      'aiAssert',
      new AggregateError(
        [leaf, new Error('independent failure')],
        'two failures',
        { cause: leaf },
      ),
    );
    const value = JSON.parse(JSON.stringify(error));
    expect(value.cause.errors[0]).toMatchObject({
      code: 'REQUEST_FAILED',
      details: { value: { password: 'do-not-publish', attempt: 2 } },
    });
    expect(value.cause.errors[1].message).toBe('independent failure');
    expect(sanitizeReportError(value)).toEqual(value);
    const thrownString = sanitizeReportError('assertion failed');
    expect(sanitizeReportError(thrownString)).toEqual(thrownString);
  });
  test('bounds cyclic and excessively large cause chains', () => {
    const cyclic = new Error('cyclic');
    cyclic.cause = cyclic;
    expect(sanitizeReportError(cyclic).cause?.truncated).toBe(true);
    const huge = new AggregateError(
      Array.from(
        { length: 50 },
        () =>
          new WorkflowError('\u0000'.repeat(3000), {
            details: {
              logs: Array.from({ length: 50 }, () => 'x'.repeat(2000)),
            },
          }),
      ),
      'huge',
    );
    const serialized = JSON.stringify(sanitizeReportError(huge));
    expect(new TextEncoder().encode(serialized).byteLength).toBeLessThanOrEqual(
      64 * 1024,
    );
    expect(serialized).toContain('truncated');
  });
  test('does not wrap a WorkflowError from another module instance again', () => {
    const foreign = Object.assign(
      new Error('Node "aiAssert" failed: title did not match'),
      {
        name: 'NodeExecutionError',
        code: 'NODE_EXECUTION_ERROR',
        [Symbol.for('@midscene/core/workflow-error')]: true,
      },
    );
    expect(normalizeNodeExecutionError(foreign, 'aiAssert')).toBe(foreign);
  });
  test.each([true, false])(
    'only extracts validated output from branded foreign errors (brand=%s)',
    async (branded) => {
      const foreign = Object.assign(new Error('action failed'), {
        code: 'NODE_EXECUTION_ERROR',
        node: 'javascript',
        [Symbol.for('@midscene/core/workflow-error')]: branded,
        output: {
          summary: 'captured window',
          data: { frameCount: 4, durationMs: 800 },
        },
      });
      const result = await runWorkflowDocument(document(), {
        resolveNode: () =>
          defineNode({
            name: 'javascript',
            execute() {
              throw foreign;
            },
          }),
      });
      expect(result.cases[0].run?.steps[0].output).toEqual(
        branded ? foreign.output : undefined,
      );
    },
  );

  test('validates malformed foreign Node error output', async () => {
    const foreign = Object.assign(new Error('action failed'), {
      code: 'NODE_EXECUTION_ERROR',
      node: 'javascript',
      [Symbol.for('@midscene/core/workflow-error')]: true,
      output: { summary: 123 },
    });
    const result = await runWorkflowDocument(document(), {
      resolveNode: () =>
        defineNode({
          name: 'javascript',
          execute() {
            throw foreign;
          },
        }),
    });
    const step = result.cases[0].run?.steps[0];
    expect(step?.output).toBeUndefined();
    expect(step?.error?.message).toContain('summary must be a string');
  });

  test('records retry and budget exhaustion at each actual attempt', async () => {
    const result = await runWorkflowDocument(document(), {
      retry: 1,
      resolveNode: () =>
        defineNode({
          name: 'javascript',
          execute() {
            throw new Error('assertion failed');
          },
        }),
    });
    expect(result.cases[0].attempts?.map((run) => run.retryDecision)).toEqual([
      {
        scope: 'case',
        retryCount: 1,
        attemptIndex: 0,
        decision: 'retry',
        reason: 'attempt-failed',
      },
      {
        scope: 'case',
        retryCount: 1,
        attemptIndex: 1,
        decision: 'stop',
        reason: 'budget-exhausted',
      },
    ]);
  });
  test('reports successful actions separately from failed disposal and stops retrying', async () => {
    const result = await runWorkflowDocument(document(), {
      retry: 3,
      resolveNode: () =>
        defineNode({
          name: 'javascript',
          execute(ctx) {
            ctx.onTeardown(() => {
              throw new Error('device release failed');
            });
          },
        }),
    });
    expect(result.cases[0].attempts).toHaveLength(1);
    expect(result.cases[0].run).toMatchObject({
      status: 'failed',
      executionStatus: 'success',
      cleanup: { status: 'failed' },
      retryDecision: { reason: 'cleanup-failed', retryCount: 3 },
    });
    expect(
      result.cases[0].run?.cleanup?.error?.errors?.[0].cause?.message,
    ).toBe('device release failed');
  });
  test('observes callback interruption before admitting another attempt', async () => {
    const controller = new AbortController();
    const result = await runWorkflowDocument(document(), {
      retry: 3,
      signal: controller.signal,
      resolveNode: () =>
        defineNode({
          name: 'javascript',
          execute() {
            throw new Error('assertion failed');
          },
        }),
      onCaseResult() {
        controller.abort(new Error('stop'));
      },
    });
    expect(result.cases[0].attempts).toHaveLength(1);
    expect(result.cases[0].run?.retryDecision).toMatchObject({
      decision: 'stop',
      reason: 'interrupted',
    });
  });
  test('keeps cleanup pending in the snapshot while late settlement is queryable and journaled', async () => {
    rs.useFakeTimers();
    const action = gate();
    const controller = new AbortController();
    const events: any[] = [];
    const unsubscribe = observeResourceOperations(controller.signal, (event) =>
      events.push(event),
    );
    const resultPromise = runWorkflowDocument(document(), {
      signal: controller.signal,
      retry: 3,
      defaultTimeoutMs: 10,
      createCaseRunId: () => 'case-run',
      resolveNode: () =>
        defineNode({
          name: 'javascript',
          execute(ctx) {
            ctx.onTeardown(() => {
              throw new Error('late disposal failure');
            });
            return trackResourceOperation({}, action.promise, ctx.signal);
          },
        }),
    });
    await rs.advanceTimersByTimeAsync(1100);
    const result = await resultPromise;
    const attempt = result.cases[0].run!;
    expect(attempt.cleanup).toMatchObject({
      status: 'pending',
      blockingOperations: expect.arrayContaining([
        expect.objectContaining({ stepId: 'case-run:steps:0' }),
      ]),
    });
    expect(attempt.teardownErrors).toBeUndefined();
    expect(attempt.retryDecision?.reason).toBe('cleanup-pending');
    expect(events.some((event) => event.kind === 'cleanup-deferred')).toBe(
      true,
    );
    const snapshot = JSON.stringify(result);
    unsubscribe();
    action.resolve();
    const cleanupEvent = events.find(
      (event) =>
        event.operationKind === 'cleanup' && event.scopeId === 'case-run',
    );
    await rs.waitFor(() =>
      expect(
        events.some(
          (event) =>
            event.operationId === cleanupEvent.operationId &&
            event.kind === 'settled' &&
            event.status === 'failed',
        ),
      ).toBe(true),
    );
    expect(JSON.stringify(result)).toBe(snapshot);
  });
  test('exposes the eventual disposal failure without changing the cleanup snapshot', async () => {
    const action = gate();
    const resource = {};
    const controller = new AbortController();
    trackResourceOperation(resource, action.promise, controller.signal);
    await cleanupResources(
      [resource],
      async () => {
        throw new Error('late release failed');
      },
      { graceMs: 5, onDeferredError() {} },
    ).catch(() => {});
    const snapshot = getResourceCleanupSnapshot(resource);
    expect(snapshot.status).toBe('pending');
    action.resolve();
    await expect(getResourceCleanupCompletion(resource)).rejects.toThrow(
      'late release failed',
    );
    expect(getResourceCleanupSnapshot(resource)).toMatchObject({
      status: 'failed',
      error: { message: 'late release failed' },
    });
    expect(snapshot.status).toBe('pending');
  });
  test('stops retries when an operation is pending even without a disposer', async () => {
    rs.useFakeTimers();
    const action = gate();
    const resultPromise = runWorkflowDocument(document(), {
      retry: 3,
      defaultTimeoutMs: 10,
      resolveNode: () =>
        defineNode({
          name: 'javascript',
          execute() {
            return action.promise;
          },
        }),
    });
    await rs.advanceTimersByTimeAsync(20);
    const result = await resultPromise;
    expect(result.cases[0].attempts).toHaveLength(1);
    expect(result.cases[0].run).toMatchObject({
      cleanup: { status: 'not-required' },
      retryDecision: { reason: 'operation-pending' },
    });
    action.resolve();
  });

  test('validates retry policy options and stops immediately on non-retryable errors', async () => {
    expect(resolveRetryPolicy(2)).toEqual({
      count: 2,
      scope: 'case',
      backoffMs: 0,
      backoffFactor: 1,
      backoffJitter: 0.2,
    });
    expect(
      resolveRetryPolicy({
        count: 2,
        scope: 'document',
        backoffMs: 100,
        backoffFactor: 2,
        backoffJitter: 0.5,
      }),
    ).toEqual({
      count: 2,
      scope: 'document',
      backoffMs: 100,
      backoffFactor: 2,
      backoffJitter: 0.5,
    });
    expect(() => resolveRetryPolicy(-1)).toThrow(/non-negative integer/);
    expect(() => resolveRetryPolicy({ count: 1, backoffFactor: 0.5 })).toThrow(
      /backoffFactor/,
    );
    expect(() => resolveRetryPolicy({ count: 1, backoffJitter: 1.5 })).toThrow(
      /backoffJitter/,
    );
    expect(
      computeBackoffDelay(
        { backoffMs: 100, backoffFactor: 2, backoffJitter: 0.2 },
        1,
        () => 0,
      ),
    ).toBe(160);
    expect(
      computeBackoffDelay(
        { backoffMs: 100, backoffFactor: 2, backoffJitter: 0.2 },
        1,
        () => 1,
      ),
    ).toBe(240);
    expect(
      computeBackoffDelay(
        { backoffMs: 100, backoffFactor: 2, backoffJitter: 0 },
        1,
        () => 0,
      ),
    ).toBe(200);

    const authResult = await runWorkflowDocument(document(), {
      retry: 2,
      resolveNode: () =>
        defineNode({
          name: 'javascript',
          execute() {
            throw Object.assign(new Error('Unauthorized'), { status: 401 });
          },
        }),
    });
    expect(authResult.cases[0].attempts).toHaveLength(1);
    expect(authResult.cases[0].run?.retryDecision).toMatchObject({
      decision: 'stop',
      reason: 'non-retryable-error',
    });

    const readinessResult = await runWorkflowDocument(document(), {
      retry: 2,
      resolveNode: () =>
        defineNode({
          name: 'javascript',
          execute() {
            throw new WorkflowError('uncertain click', {
              code: 'ACTION_READINESS_FAILED',
            });
          },
        }),
    });
    expect(readinessResult.cases[0].attempts).toHaveLength(1);
    expect(readinessResult.cases[0].run?.retryDecision?.reason).toBe(
      'non-retryable-error',
    );
  });

  test('retries whole documents with backoff and protects explicit case retry: 0', async () => {
    let calls = 0;
    const retried = await runWorkflowDocument(document(), {
      retry: { count: 2, scope: 'document', backoffMs: 1, backoffFactor: 2 },
      resolveNode: () =>
        defineNode({
          name: 'javascript',
          execute() {
            calls += 1;
            if (calls === 1) throw new Error('transient glitch');
          },
        }),
    });
    expect(calls).toBe(2);
    expect(retried.document.status).toBe('success');
    expect(retried.document.attemptIndex).toBe(1);

    const protectedDoc = document();
    protectedDoc.cases[0].definition = {
      ...protectedDoc.cases[0].definition,
      retry: 0,
    };
    let protectedCalls = 0;
    const stopped = await runWorkflowDocument(protectedDoc, {
      retry: { count: 2, scope: 'document' },
      resolveNode: () =>
        defineNode({
          name: 'javascript',
          execute() {
            protectedCalls += 1;
            throw new Error('non-idempotent write failed');
          },
        }),
    });
    expect(protectedCalls).toBe(1);
    expect(stopped.cases[0].status).toBe('failed');
  });
});
