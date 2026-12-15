import {
  FatalDeviceError,
  MAX_STEP_OUTPUT_BYTES,
  NodeExecutionError,
  NodeInputValidationError,
  REDACTED,
  ResourceAdmissionError,
  StepOutputReferenceError,
  StepTimeoutError,
  WorkflowError,
  WorkflowParseError,
  createCaseRunner,
  defineNode,
  hasErrorCode,
  isFatalDeviceError,
  normalizeSteps,
  redactSensitiveError,
  reportableStepError,
  resolveStepInput,
  snapshotStepData,
  trackResourceOperation,
  validateCaseStepReferences,
} from '@/test-runner';
import { describe, expect, it, rs } from '@rstest/core';
import { z } from 'zod/v4';

const producer = (data: unknown, summary?: string) =>
  defineNode({
    name: 'read',
    execute: () => ({ data, summary }),
  });

describe('step references', () => {
  it.each([
    '${steps}',
    '${steps.foo}',
    '${steps.foo.other}',
    '${steps[0].data}',
    '${steps.1bad.data}',
    '${steps.foo.summary.bar}',
    '${steps.foo.summary[0]}',
    '${steps.foo.data[-1]}',
    '${steps.foo.data[1.1]}',
    '${steps.foo.data["a"]}',
    '${steps.foo.data[0}',
    '${steps.foo.data[ ]}',
    '${steps.foo.data..x}',
    '${steps.foo.data + 1}',
    '${steps.foo.data()}',
    '${steps.foo.data',
    '${steps.foo.data.__proto__}',
    '${steps.foo.data.constructor.name}',
    '${steps.foo.data[0].prototype}',
    '${steps.constructor.data}',
  ])(
    'rejects malformed or unsafe paths before executing: %s',
    async (value) => {
      const execute = rs.fn();
      const runner = createCaseRunner({
        nodes: [defineNode({ name: 'read', execute })],
      });
      await expect(
        runner.run({
          steps: [
            { read: { $: { id: 'foo' } } },
            { read: { nested: [value] } },
          ],
        }),
      ).rejects.toBeInstanceOf(WorkflowParseError);
      expect(execute).not.toHaveBeenCalled();
    },
  );

  it('gives the SDK the same forward visibility and uniqueness checks as collection', () => {
    const read = { read: { $: { id: 'one' } } };
    const use = { read: { value: '${steps.one.data}' } };
    expect(() =>
      validateCaseStepReferences(normalizeSteps([use, read])),
    ).toThrow('not visible');
    expect(() =>
      validateCaseStepReferences(normalizeSteps([read, read])),
    ).toThrow('Duplicate step id');
    expect(() =>
      validateCaseStepReferences(
        normalizeSteps([{ read: { ...use.read, ...read.read } }]),
      ),
    ).toThrow('not visible');
  });

  it('passes JSON types through Zod and formats embedded values once', async () => {
    const text = '${steps.source.data.n} ${{TOKEN}} ${projectVar}';
    const data = {
      n: 0,
      enabled: false,
      empty: null,
      rows: [{ $label: text }],
    };
    const execute = rs.fn();
    const consume = defineNode({
      name: 'use',
      inputSchema: z.strictObject({
        n: z.number(),
        enabled: z.boolean(),
        empty: z.null(),
        rows: z.array(z.object({ $label: z.string() })),
        entire: z.object({ n: z.number() }),
        text: z.string(),
      }),
      outputSchema: z.number(), // Documentation only.
      execute({ input }) {
        execute(input);
        return { data: 'published' };
      },
    });
    const runner = createCaseRunner({ nodes: [producer(data), consume] });
    const result = await runner.run({
      steps: [
        { read: { $: { id: 'source' } } },
        {
          use: {
            n: '${ steps.source.data.n }',
            enabled: '${steps.source.data.enabled}',
            empty: '${steps.source.data.empty}',
            rows: '${steps.source.data.rows}',
            entire: '${steps.source.data}',
            text: 'v=${steps.source.data.rows[0].$label}|${steps.source.data.rows}|${steps.source.data.empty}|${steps.source.data.enabled}|${steps.source.data.n}',
          },
        },
      ],
    });
    expect(execute).toHaveBeenCalledWith({
      n: 0,
      enabled: false,
      empty: null,
      rows: data.rows,
      entire: { n: 0 },
      text: `v=${text}|${JSON.stringify(data.rows)}|null|false|0`,
    });
    expect(result.steps[1].output?.data).toBe('published');
  });

  it('stores an independent, deeply frozen snapshot without freezing producer-owned objects', async () => {
    const data = { rows: [{ answer: 42 }] };
    const runner = createCaseRunner({
      nodes: [
        producer(data),
        defineNode({
          name: 'change',
          execute() {
            data.rows[0].answer = 7;
          },
        }),
        defineNode<{ value: typeof data }>({
          name: 'inspect',
          execute({ input: { value } }) {
            expect(value.rows[0].answer).toBe(42);
            for (const part of [value, value.rows, value.rows[0]])
              expect(Object.isFrozen(part)).toBe(true);
            expect(Reflect.set(value.rows[0], 'answer', 0)).toBe(false);
          },
        }),
      ],
    });
    const result = await runner.run({
      steps: [
        { read: { $: { id: 'snapshot' } } },
        { change: {} },
        { inspect: { value: '${steps.snapshot.data}' } },
      ],
    });
    expect(Object.isFrozen(data.rows[0])).toBe(false);
    expect(result.steps[0].output?.data).toEqual({ rows: [{ answer: 42 }] });
    expect(Object.isFrozen(result.steps[0].output?.data)).toBe(true);
  });

  it('freezes step metadata before giving it to a sensitive producer', async () => {
    const read = defineNode({
      name: 'read',
      execute({ $ }) {
        expect(Reflect.set($, 'sensitive', false)).toBe(false);
        expect(Reflect.set($, 'id', 'changed')).toBe(false);
        return { data: { value: 'private-metadata-value' } };
      },
    });
    const consume = rs.fn();
    const run = await createCaseRunner({
      nodes: [read, defineNode({ name: 'use', execute: consume })],
    }).run({
      steps: [
        { read: { $: { id: 'r', sensitive: true } } },
        { use: { value: '${steps.r.data.value}' } },
      ],
    });
    expect(consume).toHaveBeenCalledWith(
      expect.objectContaining({ input: { value: 'private-metadata-value' } }),
    );
    expect(run.steps[0]).toMatchObject({
      meta: { sensitive: true, id: 'r' },
      output: { data: REDACTED },
    });
    expect(Object.isFrozen(run.steps[0].meta)).toBe(true);
    expect(JSON.stringify(run)).not.toContain('private-metadata-value');
  });

  it('detaches nested plain inputs even without reference fields', () => {
    const handle = new Date();
    const input = { rows: [{ value: 'initial' }], handle };
    const { resolvedInput, reportInput } = resolveStepInput(
      {
        node: 'read',
        meta: { sensitive: true, continueOnError: false },
        input,
      },
      () => undefined,
    );
    (resolvedInput as typeof input).rows[0].value = 'private';
    expect(reportInput).toEqual({
      rows: REDACTED,
      handle: REDACTED,
    });
    expect(input.rows[0].value).toBe('initial');
    expect(resolvedInput.handle).toBe(handle);
    const ordinary = resolveStepInput(
      { node: 'read', input, meta: { continueOnError: false } },
      () => undefined,
    );
    expect(ordinary.resolvedInput).toBe(input);
    expect(ordinary.reportInput).toBe(input);
  });

  it.each([false, true])(
    'detaches a report from a live URL before the node runs (explicitly sensitive=%s)',
    async (sensitive) => {
      const url = new URL('https://example.org/');
      const secret = 'private-query-value';
      const run = await createCaseRunner({
        nodes: [
          producer(secret),
          defineNode<{ url: URL; v?: string }>({
            name: 'use',
            execute({ input }) {
              expect(input.url).toBe(url);
              input.url.searchParams.set('k', input.v ?? secret);
            },
          }),
        ],
      }).run({
        steps: [
          { read: { $: { id: 'r', sensitive: true } } },
          {
            use: {
              url,
              ...(sensitive ? { $: { sensitive } } : { v: '${steps.r.data}' }),
            },
          },
        ],
      });
      expect(url.searchParams.get('k')).toBe(secret);
      expect(JSON.stringify(run)).not.toContain(secret);
    },
  );

  it.each([false, true])(
    'redacts a getter failure before cloning input (explicitly sensitive=%s)',
    async (sensitive) => {
      const secret = 'private-getter-message';
      const get = rs.fn(() => {
        throw new Error(secret);
      });
      const nested = Object.defineProperty({}, 'value', {
        get,
        enumerable: true,
      });
      const execute = rs.fn();
      const run = await createCaseRunner({
        nodes: [producer(secret), defineNode({ name: 'use', execute })],
      }).run({
        steps: [
          { read: { $: { id: 'r', sensitive: true } } },
          {
            use: {
              nested,
              ...(sensitive ? {} : { v: '${steps.r.data}' }),
              $: { sensitive, 'continue-on-error': true },
            },
          },
        ],
      });
      expect(execute).not.toHaveBeenCalled();
      expect(run.steps[1]).toMatchObject({
        status: 'failed',
        input: sensitive ? { nested: REDACTED } : REDACTED,
        inputRedactedPaths: ['$'],
      });
      expect(JSON.stringify(run)).not.toContain(secret);
      expect(get).toHaveBeenCalledOnce();
    },
  );

  it.each(['code', 'cause', 'errors', 'message'])(
    'classifies failures with an unreadable %s',
    async (key) => {
      const secret = 'private-error-getter';
      const unreadable = Object.defineProperty(new Error(secret), key, {
        get() {
          throw new Error(secret);
        },
      });
      const cause = new WorkflowError('device offline', {
        code: 'PROJECT_RESOURCE_ERROR',
      });
      const failure = new AggregateError([cause, unreadable]);
      expect(hasErrorCode(failure, 'PROJECT_RESOURCE_ERROR')).toBe(true);
      expect(isFatalDeviceError(failure)).toBe(true);
      const run = await createCaseRunner({
        nodes: [
          defineNode({
            name: 'fail',
            execute() {
              throw unreadable;
            },
          }),
        ],
      }).run({
        steps: [
          { fail: { $: { 'continue-on-error': true } } },
          { fail: { $: { sensitive: true, 'continue-on-error': true } } },
        ],
      });
      expect(run.executionErrors).toBeUndefined();
      expect(run.steps.map((step) => step.status)).toEqual([
        'failed',
        'failed',
      ]);
      expect(JSON.stringify(run.steps[1])).not.toContain(secret);
    },
  );

  it('ignores device messages on ordinary plain objects and nested strings', () => {
    const cause = { message: 'Device not found' };
    expect(isFatalDeviceError(new Error('ordinary', { cause }))).toBe(false);
    expect(isFatalDeviceError(new AggregateError(['device offline']))).toBe(
      false,
    );
  });

  it('retains every control code when redacting a combined failure', () => {
    const error = new AggregateError([
      new FatalDeviceError('secret'),
      new WorkflowError('secret', { code: 'PROJECT_RESOURCE_ERROR' }),
      new WorkflowError('secret', { code: 'RESOURCE_RECOVERY_TIMEOUT' }),
    ]);
    const reported = redactSensitiveError('fail', error);
    expect(isFatalDeviceError(reported)).toBe(true);
    for (const code of [
      'FATAL_DEVICE_ERROR',
      'PROJECT_RESOURCE_ERROR',
      'RESOURCE_RECOVERY_TIMEOUT',
    ])
      expect(hasErrorCode(reported, code)).toBe(true);
    expect(JSON.stringify(reported)).not.toContain('secret');
  });

  it('preserves fatal device string rejections on private steps', async () => {
    const reason = 'device offline: private-device-id';
    const run = await createCaseRunner({
      nodes: [
        defineNode({ name: 'fail', execute: () => Promise.reject(reason) }),
      ],
    }).run({
      steps: [
        { fail: { $: { 'continue-on-error': true } } },
        { fail: { $: { sensitive: true, 'continue-on-error': true } } },
      ],
    });
    expect(run.steps.every((step) => isFatalDeviceError(step.error))).toBe(
      true,
    );
    expect(run.steps[1].error).toBeInstanceOf(FatalDeviceError);
    expect(JSON.stringify(run.steps[1])).not.toContain('private-device-id');
  });

  it.each(['output', 'data'])(
    'keeps the original failure when its %s getter throws',
    async (key) => {
      const cause = new WorkflowError('device offline', {
        code: 'PROJECT_RESOURCE_ERROR',
      });
      const output = {};
      const failure = new NodeExecutionError('fail', cause, output);
      Object.defineProperty(key === 'data' ? output : failure, key, {
        get() {
          throw new Error('bad diagnostic');
        },
      });
      const run = await createCaseRunner({
        nodes: [
          defineNode({
            name: 'fail',
            execute() {
              throw failure;
            },
          }),
        ],
      }).run({
        steps: [{ fail: { $: { id: 'failed', 'continue-on-error': true } } }],
      });
      expect(run.steps[0].error).toBe(failure);
      expect(run.steps[0].output).toBeUndefined();
      expect(hasErrorCode(run.steps[0].error, 'PROJECT_RESOURCE_ERROR')).toBe(
        true,
      );
      expect(isFatalDeviceError(run.steps[0].error)).toBe(true);
    },
  );

  it.each(['reportPaths', 'reportSources'])(
    'reads private teardown %s inside the redaction boundary',
    async (key) => {
      const secret = 'private-teardown-getter';
      const run = await createCaseRunner({
        nodes: [
          defineNode({
            name: 'use',
            execute({ onTeardown }) {
              onTeardown(() =>
                Object.defineProperty({}, key, {
                  get() {
                    throw new Error(secret);
                  },
                }),
              );
            },
          }),
        ],
      }).run({ steps: [{ use: { $: { sensitive: true } } }] });
      expect(run.teardownErrors?.[0].message).toContain(REDACTED);
      expect(run.cleanup?.status).toBe('failed');
      expect(JSON.stringify(run)).not.toContain(secret);
    },
  );

  it('publishes fresh private control errors from their original diagnostics', () => {
    for (const create of [
      () => new StepOutputReferenceError('r', 'the step failed'),
      () =>
        new NodeInputValidationError('invalid sensitive input', {
          node: 'use',
          redactedPaths: ['$.v'],
        }),
    ]) {
      const error = reportableStepError(create);
      error.cause = error.message = 'private-mutation';
      const reported = redactSensitiveError('use', error);
      expect(reported).not.toBe(error);
      expect(reported).toBeInstanceOf(error.constructor);
      expect(reported.message).toBe(create().message);
      expect(reported.details).toEqual(create().details);
      expect(JSON.stringify(reported)).not.toContain('private-mutation');
    }
  });

  it('redacts a private admission failure while keeping its blocker', async () => {
    const failure = new ResourceAdmissionError('RESOURCE_OPERATION_PENDING', [
      {
        signal: new AbortController().signal,
        operationId: 'op',
        identity: { scopeId: 'scope', stepId: 'blocker' },
      },
    ]);
    const run = await createCaseRunner({
      nodes: [
        defineNode({
          name: 'use',
          execute() {
            failure.cause = failure.message = 'private-admission';
            throw failure;
          },
        }),
      ],
    }).run({
      steps: [{ use: { $: { sensitive: true, 'continue-on-error': true } } }],
    });
    expect(run.steps[0]).toMatchObject({
      status: 'not-run',
      blockedBy: 'blocker',
      error: { code: failure.code, message: REDACTED },
    });
    expect(run.steps[0].error).not.toBe(failure);
    expect(JSON.stringify(run)).not.toContain('private-admission');
  });

  it('keeps the original named failure and publishes JSON-safe diagnostic data', async () => {
    const error = new NodeExecutionError('read', 'boom', { data: BigInt(2) });
    const run = await createCaseRunner({
      nodes: [
        defineNode({
          name: 'read',
          execute() {
            throw error;
          },
        }),
      ],
    }).run({
      steps: [{ read: { $: { id: 'r', 'continue-on-error': true } } }],
    });
    expect(run.steps[0].error).toBe(error);
    expect(JSON.parse(JSON.stringify(run)).steps[0].output).toEqual({
      data: '[Unsupported bigint: 2]',
    });
  });

  it('reads each output getter once before snapshotting and redacting', async () => {
    const summary = rs.fn(() => 'private-summary');
    const data = rs.fn(() => 'private-data');
    const run = await createCaseRunner({
      nodes: [
        defineNode({
          name: 'read',
          execute: () => ({
            get summary() {
              return summary();
            },
            get data() {
              return data();
            },
          }),
        }),
      ],
    }).run({ steps: [{ read: { $: { id: 'r', sensitive: true } } }] });
    expect(run.steps[0].output).toEqual({ summary: REDACTED, data: REDACTED });
    expect(summary).toHaveBeenCalledOnce();
    expect(data).toHaveBeenCalledOnce();
  });

  it('redacts snapshot validation failures and preserves nested recovery timeouts', async () => {
    const recovery = new WorkflowError('private-recovery', {
      code: 'RESOURCE_RECOVERY_TIMEOUT',
    });
    const wrapper = new Error('private-recovery');
    wrapper.cause = wrapper;
    const run = await createCaseRunner({
      nodes: [
        producer(BigInt(1)),
        defineNode({
          name: 'recover',
          execute() {
            throw new AggregateError([wrapper, recovery], 'private-recovery');
          },
        }),
      ],
    }).run({
      steps: [
        {
          read: { $: { id: 'r', sensitive: true, 'continue-on-error': true } },
        },
        { recover: { $: { sensitive: true, 'continue-on-error': true } } },
      ],
    });
    expect(run.steps[0].error?.message).toContain(REDACTED);
    expect(run.steps[1].error).toMatchObject({
      code: 'RESOURCE_RECOVERY_TIMEOUT',
      message: REDACTED,
    });
    expect(JSON.stringify(run)).not.toContain('private-recovery');
  });

  it.each([
    ['data', undefined],
    ['summary', { token: 'private-value' }],
    ['data.absent', {}],
    ['data.child', null],
    ['data.length', 'private-value'],
    ['data[0]', { '0': 'private-value' }],
    ['data[1]', ['private-value']],
    ['data.toString', {}],
    ['data[0].name', [1]],
  ] as const)(
    'fails before invoking the consumer when %s is unavailable',
    async (path, data) => {
      const execute = rs.fn();
      const runner = createCaseRunner({
        nodes: [producer(data), defineNode({ name: 'use', execute })],
      });
      const result = await runner.run({
        steps: [
          { read: { $: { id: 'secret', sensitive: true } } },
          {
            use: {
              value: `\${steps.secret.${path}}`,
              $: { 'continue-on-error': true },
            },
          },
        ],
      });
      expect(result.steps[1].error).toBeInstanceOf(StepOutputReferenceError);
      expect(result.steps[1].error?.code).toBe('STEP_OUTPUT_REFERENCE');
      expect(JSON.stringify(result)).not.toContain('private-value');
      expect(execute).not.toHaveBeenCalled();
    },
  );

  it('rejects skipped, failed and undefined stored values without exposing their data', () => {
    const [step] = normalizeSteps([
      { use: { value: '${steps.one.data.child}' } },
    ]);
    const record = {
      id: 'one',
      node: 'read',
      sensitive: true,
      data: { child: undefined },
    };
    expect(() => resolveStepInput(step, () => undefined)).toThrow(
      'has not executed',
    );
    expect(() =>
      resolveStepInput(step, () => ({ ...record, status: 'failed' })),
    ).toThrow('step failed');
    expect(() =>
      resolveStepInput(step, () => ({ ...record, status: 'success' })),
    ).toThrow('undefined');
  });

  it('retains Runner timeouts and reference errors but redacts user-provided diagnostics', async () => {
    const run = await createCaseRunner({
      nodes: [
        producer({}),
        defineNode({
          name: 'wait',
          async execute({ signal }) {
            await new Promise<void>((resolve) =>
              signal.addEventListener(
                'abort',
                () => {
                  signal.reason.cause = new Error('private-diagnostic');
                  resolve();
                },
                { once: true },
              ),
            );
          },
        }),
        defineNode({
          name: 'fail',
          execute() {
            throw new StepOutputReferenceError('r', 'private-diagnostic');
          },
        }),
      ],
    }).run({
      steps: [
        { read: { $: { id: 'r' } } },
        {
          read: {
            value: '${steps.r.data.missing}',
            $: { sensitive: true, 'continue-on-error': true },
          },
        },
        {
          wait: {
            $: { sensitive: true, timeout: 10, 'continue-on-error': true },
          },
        },
        { fail: { $: { sensitive: true, 'continue-on-error': true } } },
      ],
    });
    expect(run.steps[1].error).toBeInstanceOf(StepOutputReferenceError);
    expect(run.steps[2].error).toBeInstanceOf(StepTimeoutError);
    expect(run.steps[3].error?.message).toContain(REDACTED);
    expect(JSON.stringify(run)).not.toContain('private-diagnostic');
  });

  it('guards only named data and makes a storage failure visible to later steps', async () => {
    const circular: Record<string, unknown> = {};
    circular.again = circular;
    for (const data of [
      () => 1,
      Symbol(),
      BigInt(1),
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      new Date(),
      new Map(),
      circular,
      [undefined],
      Array(2),
      { [Symbol()]: 1 },
      {
        get secret() {
          throw new Error('private-value');
        },
      },
    ]) {
      const runner = createCaseRunner({
        nodes: [producer(data), defineNode({ name: 'use', execute() {} })],
      });
      const result = await runner.run({
        steps: [
          { read: {} },
          { read: { $: { id: 'bad', 'continue-on-error': true } } },
          {
            use: {
              value: '${steps.bad.summary}',
              $: { 'continue-on-error': true },
            },
          },
        ],
      });
      expect(result.steps[0].status).toBe('success');
      expect(result.steps[0].output?.data).toBe(data);
      expect(result.steps[1].error).toBeInstanceOf(NodeExecutionError);
      expect(result.steps[1].error?.message).toContain('JSON-serializable');
      expect(result.steps[1].error?.message).not.toContain('private-value');
      expect(result.steps[2].error?.message).toContain('step failed');
    }
  });

  it('counts the exact serialized UTF-8 size including quotes and punctuation', async () => {
    expect(() => snapshotStepData('read', undefined)).toThrow(
      'JSON-serializable',
    );
    const data = { optional: undefined, items: [''], other: undefined };
    const overhead = JSON.stringify(data).length;
    const bytes = MAX_STEP_OUTPUT_BYTES - overhead;
    data.items[0] = 'é'.repeat(Math.floor(bytes / 2)) + 'a'.repeat(bytes % 2);
    const runner = createCaseRunner({ nodes: [producer(data)] });
    const run = () =>
      runner.run({ steps: [{ read: { $: { id: 'payload' } } }] });
    const result = await run();
    expect(result.steps[0].output?.data).toStrictEqual({ items: data.items });
    data.items[0] += 'x';
    await expect(run()).rejects.toThrow(/1 MiB.*Project context.*file path/);
  });

  it('keeps simultaneous runs on the same CaseRunner isolated', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let arrived = 0;
    const runner = createCaseRunner({
      nodes: [
        defineNode<{ value: number }>({
          name: 'read',
          execute: ({ input }) => ({ data: input.value }),
        }),
        defineNode({
          name: 'wait',
          async execute() {
            if (++arrived === 2) release();
            await gate;
          },
        }),
        defineNode<{ value: number }>({
          name: 'use',
          execute: ({ input }) => ({ data: input.value }),
        }),
      ],
    });
    const runs = await Promise.all(
      [1, 2].map((value) =>
        runner.run({
          steps: [
            { read: { value, $: { id: '_same-1' } } },
            { wait: {} },
            { use: { value: '${steps._same-1.data}' } },
          ],
        }),
      ),
    );
    expect(runs.map((run) => run.steps[2].output?.data)).toEqual([1, 2]);
  });

  it('correlates private Agent snapshots and traces while redacting Runner diagnostics', async () => {
    const secret = 'sensitive diagnostic payload';
    const source = { sourcePath: 'agent.html', dumpPath: 'agent.json' };
    const trace = {
      type: 'midscene-execution' as const,
      executionId: 'private-execution',
    };
    const snapshot = rs.fn(() => source);
    const disposed = rs.fn();
    const node = defineNode({
      name: 'private',
      async execute({ report, signal, onTeardown }) {
        report.onSnapshot(snapshot);
        report.addTrace(trace);
        report.onSnapshot(() => {
          throw new Error(secret);
        });
        onTeardown(() => {
          disposed();
          throw new Error(secret);
        });
        await trackResourceOperation(
          {},
          Promise.reject(new Error(secret)),
          signal,
        );
      },
    });
    const result = await createCaseRunner({ nodes: [node] }).run({
      steps: [
        { private: { $: { sensitive: true, 'continue-on-error': true } } },
      ],
    });
    expect(result.steps[0].status).toBe('failed');
    expect(result.teardownErrors).toHaveLength(1);
    expect(disposed).toHaveBeenCalledOnce();
    expect(snapshot).toHaveBeenCalledWith(expect.any(AbortSignal), [trace]);
    expect(result.steps[0].report).toMatchObject({
      traces: [trace],
      sources: [source],
      collectionErrors: [
        expect.objectContaining({ message: expect.stringContaining(REDACTED) }),
      ],
    });
    expect(JSON.stringify(result)).not.toContain(secret);
  });
});
