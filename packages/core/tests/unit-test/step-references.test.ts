import {
  MAX_STEP_OUTPUT_BYTES,
  NodeExecutionError,
  ResourceAdmissionError,
  StepOutputReferenceError,
  WorkflowParseError,
  createCaseRunner,
  defineNode,
  isFatalDeviceError,
  normalizeSteps,
  resolveStepInput,
  snapshotStepData,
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
    ['id', 'first'],
    ['sensitive', true],
  ] as const)('rejects unsupported $ metadata "%s"', (key, value) => {
    expect(() => normalizeSteps([{ read: { $: { [key]: value } } }])).toThrow(
      `unsupported engine metadata "${key}"`,
    );
  });

  it.each([
    '${steps}',
    '${steps[0]}',
    '${steps.1bad}',
    '${steps?.a}',
    '${steps + 1}',
    '${steps.a[-1]}',
    '${steps.a[1.1]}',
    '${steps.a["a"]}',
    '${steps.a[0}',
    '${steps.a[ ]}',
    '${steps.a.}',
    '${steps.a..x}',
    '${ steps.a}',
    '${steps.a }',
    '${steps.a .x}',
    '${steps.a + 1}',
    '${steps.a()}',
    '${steps.a',
    '${steps.a.__proto__}',
    '${steps.a.constructor.name}',
    '${steps.a[0].prototype}',
    '${steps.__proto__}',
    '${steps.constructor}',
    '${steps.prototype}',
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
            { read: { $: { name: 'a' } } },
            { read: { nested: [value] } },
          ],
        }),
      ).rejects.toBeInstanceOf(WorkflowParseError);
      expect(execute).not.toHaveBeenCalled();
    },
  );

  it('gives the SDK the same forward visibility and uniqueness checks as collection', () => {
    const read = { read: { $: { name: 'one' } } };
    const use = { read: { value: '${steps.one}' } };
    expect(() =>
      validateCaseStepReferences(normalizeSteps([use, read])),
    ).toThrow('not visible');
    expect(() =>
      validateCaseStepReferences(normalizeSteps([read, read])),
    ).toThrow('Duplicate step name');
    expect(() =>
      validateCaseStepReferences(
        normalizeSteps([{ read: { ...use.read, ...read.read } }]),
      ),
    ).toThrow('not visible');
  });

  it.each([
    ['scalar', 42, '${steps.scalar}', 42],
    ['list', ['first'], '${steps.list[0]}', 'first'],
    ['resp', { data: { id: 7 } }, '${steps.resp.data.id}', 7],
    [
      'first',
      { items: [{ name: 'Ada' }] },
      '${steps.first.items[0].name}',
      'Ada',
    ],
  ] as const)(
    'reads %s directly from output.data',
    async (name, data, value, expected) => {
      const runner = createCaseRunner({
        nodes: [producer(data), defineNode({ name: 'use', execute() {} })],
      });
      const result = await runner.run({
        steps: [{ read: { $: { name } } }, { use: { value } }],
      });
      expect(result.steps[1].input).toEqual({ value: expected });
    },
  );

  it('passes JSON types through Zod and formats embedded values once', async () => {
    const text = '${steps.source.n} ${{TOKEN}} ${projectVar}';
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
        { read: { $: { name: 'source' } } },
        {
          use: {
            n: '${steps.source.n}',
            enabled: '${steps.source.enabled}',
            empty: '${steps.source.empty}',
            rows: '${steps.source.rows}',
            entire: '${steps.source}',
            text: 'v=${steps.source.rows[0].$label}|${steps.source.rows}|${steps.source.empty}|${steps.source.enabled}|${steps.source.n}',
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
        producer(data, 'read rows'),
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
        { read: { $: { name: 'snapshot' } } },
        { change: {} },
        { inspect: { value: '${steps.snapshot}' } },
      ],
    });
    expect(result.steps[0].output?.summary).toBe('read rows');
    expect((result.steps[2].input as { value: unknown }).value).toBe(
      result.steps[0].output?.data,
    );
    expect(Object.isFrozen(data.rows[0])).toBe(false);
    expect(result.steps[0].output?.data).toEqual({ rows: [{ answer: 42 }] });
    expect(Object.isFrozen(result.steps[0].output?.data)).toBe(true);
  });

  it('reuses ordinary inputs and resolves each authored reference once per attempt', () => {
    const options = { mode: 'default' };
    const [ordinary, step] = normalizeSteps([
      { use: { rows: ['plain'] } },
      {
        use: {
          options,
          rows: [{ value: '${steps.one}' }, 'v=${steps.one}'],
        },
      },
    ]);
    const lookup = rs.fn(() => ({
      name: 'one',
      node: 'read',
      status: 'success' as const,
      data: 1,
    }));
    expect(resolveStepInput(ordinary, lookup)).toBe(ordinary.input);
    expect(lookup).not.toHaveBeenCalled();
    const resolved = resolveStepInput(step, lookup);
    expect(resolved.options).toBe(options);
    expect(resolved.rows).toEqual([{ value: 1 }, 'v=1']);
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(step.input.rows).toEqual([
      { value: '${steps.one}' },
      'v=${steps.one}',
    ]);
  });

  it('ignores device messages on ordinary plain objects and nested strings', () => {
    const cause = { message: 'Device not found' };
    expect(isFatalDeviceError(new Error('ordinary', { cause }))).toBe(false);
    expect(isFatalDeviceError(new AggregateError(['device offline']))).toBe(
      false,
    );
  });

  it.each([
    [
      'not-run',
      new ResourceAdmissionError('RESOURCE_OPERATION_PENDING', []),
      'has not executed',
    ],
    [
      'failed',
      new NodeExecutionError('read', 'boom', { data: 2 }),
      'the step failed',
    ],
  ] as const)(
    'keeps the original error and rejects a reference to a %s step',
    async (status, error, reason) => {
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
        steps: [
          { read: { $: { name: 'one', 'continue-on-error': true } } },
          {
            read: {
              value: '${steps.one}',
              $: { 'continue-on-error': true },
            },
          },
        ],
      });
      expect(run.steps[0].status).toBe(status);
      expect(run.steps[0].error).toBe(error);
      expect(run.steps[1].error?.message).toContain(reason);
    },
  );

  it.each([
    ['${steps.a}', { summary: 'ok' }, 'output.data is undefined'],
    ['${steps.a.absent}', { data: {} }, 'cannot read own property "absent"'],
    ['${steps.a.child}', { data: null }, 'cannot read own property "child"'],
    [
      '${steps.a.length}',
      { data: 'value' },
      'cannot read own property "length"',
    ],
    [
      '${steps.a[0]}',
      { data: { '0': 'value' } },
      'an array index requires an array',
    ],
    ['${steps.a[1]}', { data: ['value'] }, 'array index 1 is out of bounds'],
    [
      '${steps.a.toString}',
      { data: {} },
      'cannot read own property "toString"',
    ],
    ['${steps.a[0].name}', { data: [1] }, 'cannot read own property "name"'],
  ] as const)(
    'fails before invoking the consumer when %s is unavailable',
    async (value, output, reason) => {
      const execute = rs.fn();
      const runner = createCaseRunner({
        nodes: [
          defineNode({ name: 'read', execute: () => output }),
          defineNode({ name: 'use', execute }),
        ],
      });
      const result = await runner.run({
        steps: [
          { read: { $: { name: 'a' } } },
          { use: { value, $: { 'continue-on-error': true } } },
        ],
      });
      expect(result.steps[1].error).toBeInstanceOf(StepOutputReferenceError);
      expect(result.steps[1].error).toMatchObject({
        code: 'STEP_OUTPUT_REFERENCE',
        details: { name: 'a' },
        message: expect.stringContaining(reason),
      });
      expect(execute).not.toHaveBeenCalled();
    },
  );

  it('rejects skipped, failed and undefined stored values', () => {
    const [step] = normalizeSteps([{ use: { value: '${steps.one.child}' } }]);
    const record = {
      name: 'one',
      node: 'read',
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

  it('guards only named data and makes a storage failure visible to later steps', async () => {
    const circular: Record<string, unknown> = {};
    circular.again = circular;
    const get = rs.fn(() => 1);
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
      Object.defineProperty({}, 'value', { get, enumerable: true }),
    ]) {
      const runner = createCaseRunner({
        nodes: [producer(data), defineNode({ name: 'use', execute() {} })],
      });
      const result = await runner.run({
        steps: [
          { read: {} },
          { read: { $: { name: 'bad', 'continue-on-error': true } } },
          {
            use: {
              value: '${steps.bad}',
              $: { 'continue-on-error': true },
            },
          },
        ],
      });
      expect(result.steps[0].status).toBe('success');
      expect(result.steps[0].output?.data).toBe(data);
      expect(result.steps[1].error).toBeInstanceOf(NodeExecutionError);
      expect(result.steps[1].error?.message).toContain('JSON-serializable');
      expect(result.steps[2].error?.message).toContain('step failed');
    }
    expect(get).not.toHaveBeenCalled();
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
      runner.run({ steps: [{ read: { $: { name: 'payload' } } }] });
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
            { read: { value, $: { name: '_same-1' } } },
            { wait: {} },
            { use: { value: '${steps._same-1}' } },
          ],
        }),
      ),
    );
    expect(runs.map((run) => run.steps[2].output?.data)).toEqual([1, 2]);
  });
});
