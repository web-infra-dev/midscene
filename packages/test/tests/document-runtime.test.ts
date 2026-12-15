import {
  type DocumentSetupContext,
  runWorkflowDocument,
} from '@midscene/core/internal/test-runner';
import { describe, expect, it, rs } from '@rstest/core';
import {
  type CollectedWorkflowDocument,
  NodeRegistry,
  WorkflowParseError,
  createDocumentRuntime,
  defineNode,
  normalizeSteps,
} from '../src';
import { runCollectedCase } from '../src/engine/run-collected-case';

const step = (node: string, continueOnError = false) => ({
  node,
  input: {},
  meta: { continueOnError },
});

const collectedDocument = (
  lifecycle: Partial<CollectedWorkflowDocument['lifecycle']> = {},
): CollectedWorkflowDocument => ({
  documentId: 'document-id',
  projectId: 'project-id',
  sourcePath: 'flows/example.yaml',
  lifecycle: {
    beforeAll: [],
    beforeEach: [],
    afterEach: [],
    afterAll: [],
    ...lifecycle,
  },
  cases: [
    {
      caseId: 'test-id',
      projectId: 'project-id',
      sourcePath: 'flows/example.yaml',
      caseIndex: 0,
      definition: { name: 'example', steps: [] },
    },
  ],
});

describe('workflow document runtime', () => {
  it('keeps sensitive beforeAll outputs private to the document runtime', async () => {
    const document = collectedDocument({
      beforeAll: normalizeSteps([
        { read: { $: { id: 'r', sensitive: true } } },
      ]),
    });
    const runtime = createDocumentRuntime(document, {
      resolveNode: () =>
        defineNode({
          name: 'read',
          execute: () => ({ data: 'private-document-value' }),
        }),
    });
    const started = await runtime.start();
    expect('documentStepOutputs' in runtime).toBe(false);
    expect(started.beforeAll[0].output).toEqual({ data: '[Redacted]' });
    await runtime.finish();
  });

  it.each(['duplicate', 'forward', 'invalid id'])(
    'rejects invalid references across Case phases before execution (%s)',
    async (kind) => {
      const named = { read: { $: { id: 'r' } } };
      const reference = { read: { v: '${steps.r.data}' } };
      const document = collectedDocument({
        beforeAll: normalizeSteps([{ read: {} }]),
        beforeEach: normalizeSteps([kind === 'forward' ? reference : named]),
        afterEach: normalizeSteps([named]),
      });
      if (kind === 'invalid id')
        document.lifecycle.beforeEach[0].meta.id = 'invalid.path';
      document.cases[0].definition.steps = normalizeSteps([{ read: {} }]);
      const execute = rs.fn();
      const setup = rs.fn();
      const resolveNode = () => defineNode({ name: 'read', execute });
      await expect(
        runCollectedCase(document.cases[0], {
          ...document.lifecycle,
          resolveNode,
        }),
      ).rejects.toBeInstanceOf(WorkflowParseError);
      expect(execute).not.toHaveBeenCalled();
      await expect(async () =>
        createDocumentRuntime(document, { resolveNode }).start(),
      ).rejects.toBeInstanceOf(WorkflowParseError);
      await expect(
        runWorkflowDocument(document, {
          resolveNode,
          documentSetup: { name: 'setup', setup },
        }),
      ).rejects.toBeInstanceOf(WorkflowParseError);
      expect(setup).not.toHaveBeenCalled();
      expect(execute).not.toHaveBeenCalled();
    },
  );
  it.each([
    ['steps', false],
    ['beforeAll', false],
    ['beforeEach', true],
    ['beforeAll', true],
  ] as const)(
    'stops an aborted %s phase after a private continuing step (cooperative=%s)',
    async (phase, cooperative) => {
      const controller = new AbortController();
      const secret = 'private-parent-abort';
      const later = rs.fn();
      const registry = new NodeRegistry([
        defineNode({
          name: 'abort',
          execute({ signal }) {
            controller.abort(new Error(secret));
            if (!cooperative) signal.throwIfAborted();
          },
        }),
        defineNode({ name: 'later', execute: later }),
      ]);
      const steps = normalizeSteps([
        { abort: { $: { sensitive: true, 'continue-on-error': true } } },
        { later: {} },
      ]);
      const document = collectedDocument(
        phase === 'steps' ? {} : { [phase]: steps },
      );
      document.cases[0].definition.steps =
        phase === 'steps' ? steps : [step('later')];
      const run = await runWorkflowDocument(document, {
        resolveNode: registry.require.bind(registry),
        signal: controller.signal,
      });
      const results =
        phase === 'beforeAll'
          ? run.document.beforeAll
          : run.cases[0].run![phase];
      expect(results.map((step) => step.status)).toEqual([
        cooperative ? 'success' : 'failed',
      ]);
      expect(
        phase === 'beforeAll' ? run.document.status : run.cases[0].status,
      ).toBe('failed');
      expect(later).not.toHaveBeenCalled();
      expect(JSON.stringify(run)).not.toContain(secret);
    },
  );

  it('keeps ordinary output and input identity without reading data or retrying', async () => {
    const data = rs.fn(() => {
      throw new Error('lazy data');
    });
    const output = {
      get data() {
        return data();
      },
      extra: 42,
      summary: undefined,
    };
    const execute = rs.fn(() => output);
    const [step] = normalizeSteps([{ read: { nested: ['ordinary'] } }]);
    const document = collectedDocument();
    document.cases[0].definition.steps = [step];
    const run = await runWorkflowDocument(document, {
      retry: 1,
      resolveNode: () => defineNode({ name: 'read', execute }),
    });
    const result = run.cases[0].run!.steps[0];
    expect(run.cases[0].attempts).toHaveLength(1);
    expect(result.status).toBe('success');
    expect(result.output).toBe(output);
    expect(result.input).toBe(step.input);
    expect(result.meta).toBe(step.meta);
    expect(Object.isFrozen(result.meta)).toBe(false);
    expect(execute).toHaveBeenCalledOnce();
    expect(data).not.toHaveBeenCalled();
  });

  it('gives named nodes a frozen copy of the source location', async () => {
    const sourceLocation = { line: 3, column: 7 };
    const document = collectedDocument({
      beforeAll: [
        {
          ...step('read'),
          meta: { id: 'r', continueOnError: false, sourceLocation },
        },
      ],
    });
    const run = await runWorkflowDocument(document, {
      resolveNode: () =>
        defineNode({
          name: 'read',
          execute({ $ }) {
            expect(Reflect.set($.sourceLocation!, 'line', 0)).toBe(false);
          },
        }),
    });
    expect(run.document.status).toBe('success');
    expect(run.document.beforeAll[0].meta.sourceLocation).toEqual(
      sourceLocation,
    );
    expect(Object.isFrozen(sourceLocation)).toBe(false);
  });
  it('rejects an invalid retry before running document lifecycle', async () => {
    await expect(
      runWorkflowDocument(collectedDocument(), {
        resolveNode: () => {
          throw new Error('no nodes');
        },
        retry: -1,
      }),
    ).rejects.toThrow('retry must be a non-negative integer');
  });

  it('runs one node definition in document and case scopes', async () => {
    const calls: string[] = [];
    const sharedNode = defineNode({
      name: 'shared.record',
      execute(execution) {
        calls.push(execution.scope);
        if (execution.scope === 'document') {
          expect('case' in execution).toBe(false);
          calls.push(execution.document.phase);
        } else {
          expect('document' in execution).toBe(false);
          calls.push(execution.case.phase);
        }
      },
    });
    const document = collectedDocument({
      beforeAll: [step(sharedNode.name)],
      afterAll: [step(sharedNode.name)],
    });
    document.cases[0].definition.steps = [step(sharedNode.name)];
    const registry = new NodeRegistry([sharedNode]);

    await runWorkflowDocument(document, {
      resolveNode: registry.require.bind(registry),
    });

    expect(calls).toEqual([
      'document',
      'beforeAll',
      'case',
      'steps',
      'document',
      'afterAll',
    ]);
  });

  it('runs one document lifecycle and its cases as a unit', async () => {
    const calls: string[] = [];
    let stopped = false;
    const documentNode = defineNode({
      name: 'document.record',
      execute(execution) {
        if (execution.scope !== 'document')
          throw new Error('document scope required');
        calls.push(execution.document.phase);
      },
    });
    const caseNode = defineNode({
      name: 'case.record',
      execute(execution) {
        if (execution.scope !== 'case') throw new Error('case scope required');
        calls.push(`${execution.case.name}:${execution.case.phase}`);
        stopped = true;
      },
    });
    const document = collectedDocument({
      beforeAll: [step(documentNode.name)],
      afterAll: [step(documentNode.name)],
    });
    document.cases[0].definition.steps = [step(caseNode.name)];
    document.cases = [
      ...document.cases,
      {
        caseId: 'second-case-id',
        projectId: 'project-id',
        sourcePath: 'flows/example.yaml',
        caseIndex: 1,
        definition: { name: 'second', steps: [step(caseNode.name)] },
      },
    ];
    const registry = new NodeRegistry([documentNode, caseNode]);

    const result = await runWorkflowDocument(document, {
      resolveNode: registry.require.bind(registry),
      shouldStop: () => stopped,
      createCaseRunId: ({ caseId }) => `${caseId}-run`,
      createDocumentRunId: () => 'document-run',
    });

    expect(calls).toEqual(['beforeAll', 'example:steps', 'afterAll']);
    expect(result.document).toMatchObject({
      documentRunId: 'document-run',
      status: 'success',
    });
    expect(result.cases).toEqual([
      expect.objectContaining({
        caseId: 'test-id',
        status: 'success',
        run: expect.objectContaining({ runId: 'test-id-run' }),
      }),
      expect.objectContaining({
        caseId: 'second-case-id',
        status: 'not-run',
        notRunReason: 'interrupted',
      }),
    ]);
  });

  it('shares one Project context with document hooks and case runs', async () => {
    const calls: string[] = [];
    const context = { marker: 'shared' };
    const documentNode = defineNode<unknown, unknown, typeof context>({
      name: 'document.record',
      execute(execution) {
        if (execution.scope !== 'document')
          throw new Error('document scope required');
        expect(execution.context).toBe(context);
        expect(execution.document.documentRunId).toBe('document-run');
        calls.push(execution.document.phase);
      },
    });
    const caseNode = defineNode<unknown, unknown, typeof context>({
      name: 'case.record',
      execute(execution) {
        if (execution.scope !== 'case') throw new Error('case scope required');
        expect(execution.context).toBe(context);
        calls.push(execution.case.phase);
      },
    });
    const document = collectedDocument({
      beforeAll: [step(documentNode.name)],
      beforeEach: [step(caseNode.name)],
      afterEach: [step(caseNode.name)],
      afterAll: [step(documentNode.name)],
    });
    document.cases[0].definition.steps = [step(caseNode.name)];
    const registry = new NodeRegistry([documentNode]);
    const runtime = createDocumentRuntime(document, {
      resolveNode: registry.require.bind(registry),
      projectContext: context,
      createDocumentRunId: () => 'document-run',
    });

    expect((await runtime.start()).status).toBe('success');
    const attempt = await runCollectedCase(document.cases[0], {
      beforeEach: document.lifecycle.beforeEach,
      afterEach: document.lifecycle.afterEach,
      context: runtime.context,
      resolveNode: () => caseNode,
    });
    expect(attempt.status).toBe('success');
    expect((await runtime.finish()).status).toBe('success');
    expect(calls).toEqual([
      'beforeAll',
      'beforeEach',
      'steps',
      'afterEach',
      'afterAll',
    ]);
  });

  it('shares one Project context across concurrent case runs', async () => {
    const context = { id: 'shared-concurrent-context' };
    const seen: unknown[] = [];
    const node = defineNode<unknown, unknown, typeof context>({
      name: 'read.context',
      async execute(execution) {
        await Promise.resolve();
        seen.push(execution.context);
      },
    });
    const document = collectedDocument();
    document.cases[0].definition.steps = [step(node.name)];
    const runtime = createDocumentRuntime(document, {
      resolveNode: () => {
        throw new Error('no document nodes');
      },
      projectContext: context,
    });

    await runtime.start();
    await Promise.all(
      ['attempt-a', 'attempt-b'].map((runId) =>
        runCollectedCase(document.cases[0], {
          context: runtime.context,
          resolveNode: () => node,
          createRunId: () => runId,
        }),
      ),
    );
    await runtime.finish();

    expect(seen).toEqual([context, context]);
  });

  it('runs afterAll and Node teardown after beforeAll fails', async () => {
    const calls: string[] = [];
    const registry = new NodeRegistry([
      defineNode({
        name: 'before.fail',
        execute({ onTeardown }) {
          calls.push('beforeAll');
          onTeardown(() => {
            calls.push('teardown');
          });
          throw new Error('prepare failed');
        },
      }),
      defineNode({
        name: 'after',
        execute() {
          calls.push('afterAll');
        },
      }),
    ]);
    const runtime = createDocumentRuntime(
      collectedDocument({
        beforeAll: [step('before.fail')],
        afterAll: [step('after')],
      }),
      {
        resolveNode: registry.require.bind(registry),
      },
    );

    expect((await runtime.start()).status).toBe('failed');
    expect(runtime.canRunCases).toBe(false);
    const result = await runtime.finish();
    expect(calls).toEqual(['beforeAll', 'afterAll', 'teardown']);
    expect(result.beforeAll[0].error?.message).toContain('prepare failed');
  });

  it('continues reverse Node teardown after afterAll and teardown failures', async () => {
    const calls: string[] = [];
    const resource = defineNode({
      name: 'resource',
      execute({ onTeardown }) {
        onTeardown(() => {
          calls.push('teardown:first');
          throw new Error('first failed');
        });
        onTeardown(() => {
          calls.push('teardown:second');
          throw new Error('second failed');
        });
      },
    });
    const after = defineNode({
      name: 'after.fail',
      execute() {
        calls.push('afterAll');
        throw new Error('after failed');
      },
    });
    const registry = new NodeRegistry([resource, after]);
    const onResult = rs.fn(() => calls.push('result'));
    const runtime = createDocumentRuntime(
      collectedDocument({
        beforeAll: [step(resource.name)],
        afterAll: [step(after.name)],
      }),
      {
        resolveNode: registry.require.bind(registry),
        onResult,
      },
    );

    await runtime.start();
    const result = await runtime.finish();
    expect(calls).toEqual([
      'afterAll',
      'teardown:second',
      'teardown:first',
      'result',
    ]);
    expect(result.afterAll[0].error?.message).toContain('after failed');
    expect(result.teardownErrors).toHaveLength(2);
    expect(result.teardownErrors?.map((error) => error.details)).toEqual([
      {
        scope: 'document',
        scopeId: expect.any(String),
        node: 'resource',
        registrationIndex: 1,
      },
      {
        scope: 'document',
        scopeId: expect.any(String),
        node: 'resource',
        registrationIndex: 0,
      },
    ]);
    expect(onResult).toHaveBeenCalledWith(result);
  });

  it('exposes Node teardown failure in the document result', async () => {
    const node = defineNode({
      name: 'resource',
      execute({ onTeardown }) {
        onTeardown(() => {
          throw new Error('agent release failed');
        });
      },
    });
    const runtime = createDocumentRuntime(
      collectedDocument({ beforeAll: [step(node.name)] }),
      {
        resolveNode: () => node,
      },
    );

    await runtime.start();
    const result = await runtime.finish();

    expect(result).toMatchObject({
      status: 'failed',
      teardownErrors: [{ code: 'NODE_SCOPE_TEARDOWN_ERROR' }],
    });
  });

  it('runs cleanup hooks with usable signals after interruption', async () => {
    const calls: string[] = [];
    const controller = new AbortController();
    const abort = defineNode({
      name: 'abort.workflow',
      execute(execution) {
        calls.push(`body:${execution.signal.aborted}`);
        controller.abort(new Error('interrupted'));
      },
    });
    const cleanup = defineNode({
      name: 'cleanup.workflow',
      execute(execution) {
        const phase =
          execution.scope === 'case'
            ? execution.case.phase
            : execution.document.phase;
        calls.push(`${phase}:${execution.signal.aborted}`);
        expect(execution.signal.aborted).toBe(false);
      },
    });
    const document = collectedDocument({
      afterEach: [step(cleanup.name)],
      afterAll: [step(cleanup.name)],
    });
    document.cases[0].definition.steps = [step(abort.name)];
    const registry = new NodeRegistry([abort, cleanup]);

    const result = await runWorkflowDocument(document, {
      resolveNode: registry.require.bind(registry),
      signal: controller.signal,
    });

    expect(calls).toEqual(['body:false', 'afterEach:false', 'afterAll:false']);
    expect(result.cases[0].status).toBe('success');
    expect(result.document.status).toBe('success');
  });
});

describe('document resource ownership', () => {
  it('releases each attempt context after hooks and Node teardown without changing Project context', async () => {
    const events: string[] = [];
    const shared = { id: 0 };
    let next = 0;
    const document = collectedDocument({
      beforeAll: [step('use')],
      afterAll: [step('use')],
    });
    document.cases[0].definition.steps = [step('use')];
    const node = defineNode<unknown, unknown, { id: number }>({
      name: 'use',
      execute(ctx) {
        events.push(`${ctx.scope}:${ctx.context.id}`);
        ctx.onTeardown(() => {
          events.push(`node-release:${ctx.context.id}`);
        });
      },
    });
    const documentSetup = {
      name: 'session',
      setup(ctx: DocumentSetupContext<{ id: number }>) {
        expect(ctx.projectContext).toBe(shared);
        expect(ctx.document.attemptIndex).toBe(next);
        const context = { id: ++next };
        events.push(`acquire:${context.id}`);
        ctx.onTeardown(() => {
          events.push(`release:${context.id}`);
        });
        return context;
      },
    };
    for (const documentAttemptIndex of [0, 1]) {
      await runWorkflowDocument(document, {
        resolveNode: () => node,
        documentSetup,
        projectContext: shared,
        documentAttemptIndex,
      });
    }
    expect(shared.id).toBe(0);
    expect(events).toEqual(
      [1, 2].flatMap((id) => [
        `acquire:${id}`,
        `document:${id}`,
        `case:${id}`,
        `node-release:${id}`,
        `document:${id}`,
        `node-release:${id}`,
        `node-release:${id}`,
        `release:${id}`,
      ]),
    );
  });

  it('releases partially acquired resources when setup fails, skips authored hooks, and rejects late registrations', async () => {
    const release = rs.fn();
    const execute = rs.fn();
    let register: ((callback: () => void) => void) | undefined;
    const document = collectedDocument({ afterAll: [step('use')] });
    const result = await runWorkflowDocument(document, {
      resolveNode: () => ({ name: 'use', execute }),
      documentSetup: {
        name: 'partial',
        setup(ctx) {
          register = ctx.onTeardown;
          ctx.onTeardown(release);
          throw new Error('connection failed');
        },
      },
    });
    expect(result.document).toMatchObject({
      status: 'failed',
      hostErrors: [{ phase: 'setup', error: { message: 'connection failed' } }],
    });
    expect(result.cases[0]).toMatchObject({
      status: 'not-run',
      notRunReason: 'document-start-failed',
    });
    expect(execute).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledTimes(1);
    expect(() => register!(() => {})).toThrow('registered during setup');
  });

  it('preserves successful actions and releases every resource when owner cleanup fails', async () => {
    const events: string[] = [];
    const document = collectedDocument();
    document.cases[0].definition.steps = [step('use')];
    const failure = await runWorkflowDocument(document, {
      resolveNode: () => ({
        name: 'use',
        execute() {
          events.push('action');
        },
      }),
      documentSetup: {
        name: 'owner',
        setup(ctx) {
          ctx.onTeardown(() => {
            events.push('first');
          });
          ctx.onTeardown(() => {
            events.push('second');
            throw new Error('close failed');
          });
          return undefined;
        },
      },
    }).catch((error) => error);
    expect(events).toEqual(['action', 'second', 'first']);
    expect(failure.result.cases[0].status).toBe('success');
    expect(failure.result.document).toMatchObject({
      status: 'failed',
      executionStatus: 'success',
      cleanup: { status: 'failed' },
      hostErrors: [{ phase: 'cleanup', error: { message: 'close failed' } }],
    });
  });
});
