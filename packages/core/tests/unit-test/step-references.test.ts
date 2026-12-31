import {
  NodeExecutionError,
  ResourceAdmissionError,
  StepOutputReferenceError,
  WorkflowParseError,
  createCaseRunner,
  defineNode,
  isFatalDeviceError,
  normalizeSteps,
  parseStepReferenceTemplate,
  resolveStepInput,
  runWorkflowDocument,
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

  it('leaves single-brace expressions as literal text', async () => {
    const value = '${steps.first.data.value}';
    const run = await createCaseRunner({ nodes: [producer(1)] }).run({
      steps: [{ read: { value } }],
    });
    expect(run.steps[0].input).toEqual({ value });
  });

  it('leaves bare steps to environment variable resolution', () => {
    expect(parseStepReferenceTemplate('${{ steps }}')).toBeUndefined();
  });

  it.each([
    '${{ steps. }}',
    '${{ steps.first }}',
    '${{ steps.first.value }}',
    '${{ steps.first.status }}',
    '${{ steps[0] }}',
    '${{ steps[0].data }}',
    '${{ steps.1bad.data }}',
    '${{ steps.first.summary }}',
    '${{ steps?.first }}',
    '${{ steps?.first.data }}',
    '${{ steps.first.data[-1] }}',
    '${{ steps.first.data[1.1] }}',
    '${{ steps.first.data["a"] }}',
    '${{ steps.first.data[0 }}',
    '${{ steps.first.data[ ] }}',
    '${{ steps.first.data..x }}',
    '${{ steps.first.data + 1 }}',
    '${{ steps.first.data() }}',
    '${{ steps.first.data',
    '${{ steps.first.data.__proto__ }}',
    '${{ steps.first.data.constructor.name }}',
    '${{ steps.first.data[0].prototype }}',
    '${{ steps.constructor.data }}',
  ])(
    'rejects malformed or unsafe paths before executing: %s',
    async (value) => {
      expect(() => parseStepReferenceTemplate(value)).toThrow(
        WorkflowParseError,
      );
      const execute = rs.fn();
      const runner = createCaseRunner({
        nodes: [defineNode({ name: 'read', execute })],
      });
      await expect(
        runner.run({
          steps: [
            { read: { $: { name: 'first' } } },
            { read: { nested: [value] } },
          ],
        }),
      ).rejects.toBeInstanceOf(WorkflowParseError);
      expect(execute).not.toHaveBeenCalled();
    },
  );

  it('gives the SDK the same forward visibility and uniqueness checks as collection', () => {
    const read = { read: { $: { name: 'one' } } };
    const use = { read: { value: '${{ steps.one.data }}' } };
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

  it('passes JSON types through Zod and formats embedded values once', async () => {
    const text = '${{ steps.source.data.n }} ${{TOKEN}} ${projectVar}';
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
            n: '${{steps.source.data.n}}',
            enabled: '${{ steps.source.data.enabled }}',
            empty: '${{ steps.source.data.empty }}',
            rows: '${{ steps.source.data.rows }}',
            entire: '${{ steps.source.data }}',
            text: 'v=${{ steps.source.data.rows[0].$label }}|${{ steps.source.data.rows }}|${{ steps.source.data.empty }}|${{ steps.source.data.enabled }}|${{ steps.source.data.n }}',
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

  it('isolates the stored snapshot from the producer and each consumer', async () => {
    const data = { items: [2, 1] };
    const runner = createCaseRunner({
      nodes: [
        producer(data, 'read rows'),
        defineNode<typeof data>({
          name: 'change',
          execute({ input }) {
            data.items.push(3);
            input.items.sort();
            input.items.push(4);
          },
        }),
        defineNode({ name: 'inspect', execute() {} }),
      ],
    });
    const result = await runner.run({
      steps: [
        { read: { $: { name: 'snapshot' } } },
        { change: { items: '${{ steps.snapshot.data.items }}' } },
        { inspect: { value: '${{ steps.snapshot.data }}' } },
      ],
    });
    expect(result.steps[0].output).toEqual({
      summary: 'read rows',
      data: { items: [2, 1, 3] },
    });
    expect(result.steps[1].input).toEqual({ items: [1, 2, 4] });
    expect(result.steps[2].input).toEqual({ value: { items: [2, 1] } });
  });

  it('gives retries and sibling cases fresh copies of beforeAll data', async () => {
    const read = producer({ items: [1] });
    const seen: number[][] = [];
    const change = defineNode<{ value: { items: number[] } }>({
      name: 'change',
      execute({ input }) {
        input.value.items.push(2);
        seen.push(input.value.items);
        if (seen.length === 1) throw new Error('retry');
      },
    });
    const source = { projectId: 'project', sourcePath: 'cases.yaml' };
    const result = await runWorkflowDocument(
      {
        ...source,
        documentId: 'document',
        lifecycle: {
          beforeAll: normalizeSteps([{ read: { $: { name: 'list' } } }]),
          beforeEach: [],
          afterEach: [],
          afterAll: [],
        },
        cases: ['retry', 'next'].map((name, caseIndex) => ({
          ...source,
          caseId: name,
          caseIndex,
          definition: {
            name,
            steps: normalizeSteps([
              { change: { value: '${{ steps.list.data }}' } },
            ]),
          },
        })),
      },
      { retry: 1, resolveNode: (name) => (name === 'read' ? read : change) },
    );
    expect(
      result.cases.map((item) => item.attempts?.map((run) => run.status)),
    ).toEqual([['failed', 'success'], ['success']]);
    expect(seen).toEqual([
      [1, 2],
      [1, 2],
      [1, 2],
    ]);
  });

  it('reuses ordinary inputs and resolves each authored reference once per attempt', () => {
    const options = { mode: 'default' };
    const [ordinary, step] = normalizeSteps([
      { use: { rows: ['plain'] } },
      {
        use: {
          options,
          rows: [{ value: '${{ steps.one.data }}' }, 'v=${{ steps.one.data }}'],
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
      { value: '${{ steps.one.data }}' },
      'v=${{ steps.one.data }}',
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
              value: '${{ steps.one.data }}',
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
    ['data', undefined],
    ['data.absent', {}],
    ['data.child', null],
    ['data.length', 'value'],
    ['data[0]', { '0': 'value' }],
    ['data[1]', ['value']],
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
          { read: { $: { name: 'source' } } },
          {
            use: {
              value: `\${{ steps.source.${path} }}`,
              $: { 'continue-on-error': true },
            },
          },
        ],
      });
      expect(result.steps[1].error).toBeInstanceOf(StepOutputReferenceError);
      expect(result.steps[1].error).toMatchObject({
        code: 'STEP_OUTPUT_REFERENCE',
        details: { name: 'source' },
      });
      expect(execute).not.toHaveBeenCalled();
    },
  );

  it('rejects skipped, failed and undefined stored values', () => {
    const [step] = normalizeSteps([
      { use: { value: '${{ steps.one.data.child }}' } },
    ]);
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

  it.each([
    ['function', () => 1],
    ['symbol', Symbol()],
    ['promise', Promise.resolve(1)],
    ['proxy', new Proxy({}, {})],
  ] as const)(
    'fails a named step returning a %s before reporting success',
    async (_, data) => {
      const execute = rs.fn();
      const runner = createCaseRunner({
        nodes: [producer(data), defineNode({ name: 'use', execute })],
      });
      const result = await runner.run({
        steps: [
          { read: {} },
          { read: { $: { name: 'bad', 'continue-on-error': true } } },
          {
            use: {
              value: '${{ steps.bad.data }}',
              $: { 'continue-on-error': true },
            },
          },
        ],
      });
      expect(result.steps[0].status).toBe('success');
      expect(result.steps[0].output?.data).toBe(data);
      expect(result.steps[1].status).toBe('failed');
      expect(result.steps[1].error).toBeInstanceOf(NodeExecutionError);
      expect(result.steps[1].error?.message).toContain(
        'must be cloneable data',
      );
      expect(result.steps[2].error?.message).toContain('step failed');
      expect(execute).not.toHaveBeenCalled();
    },
  );

  it('preserves Dates and payloads larger than 1 MiB', async () => {
    const data = { date: new Date(123), text: 'x'.repeat(1024 * 1024 + 1) };
    const use = defineNode<{ value: typeof data }>({
      name: 'use',
      execute({ input: { value } }) {
        expect(value.date).not.toBe(data.date);
        expect(value.date.getTime()).toBe(123);
        expect(value.text).toBe(data.text);
      },
    });
    await createCaseRunner({ nodes: [producer(data), use] }).run({
      steps: [
        { read: { $: { name: 'large' } } },
        { use: { value: '${{ steps.large.data }}' } },
      ],
    });
  });

  it('preserves cycles in whole fields and rejects non-JSON objects in text', async () => {
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    const data = { cycle, nested: { count: BigInt(1) } };
    const execute = rs.fn();
    const result = await createCaseRunner({
      nodes: [producer(data), defineNode({ name: 'use', execute })],
    }).run({
      steps: [
        { read: { $: { name: 'source' } } },
        { use: { value: '${{ steps.source.data.cycle }}' } },
        {
          use: {
            value: 'cycle=${{ steps.source.data.cycle }}',
            $: { 'continue-on-error': true },
          },
        },
        {
          use: {
            value: 'bigint=${{ steps.source.data.nested }}',
            $: { 'continue-on-error': true },
          },
        },
      ],
    });
    const { value } = result.steps[1].input as { value: typeof cycle };
    expect(value).not.toBe(cycle);
    expect(value.self).toBe(value);
    expect(execute).toHaveBeenCalledOnce();
    for (const step of result.steps.slice(2)) {
      expect(step.error).toBeInstanceOf(StepOutputReferenceError);
      expect(step.error?.message).toContain(
        'cannot be serialized as JSON when embedded in a string',
      );
    }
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
            { use: { value: '${{ steps._same-1.data }}' } },
          ],
        }),
      ),
    );
    expect(runs.map((run) => run.steps[2].output?.data)).toEqual([1, 2]);
  });
});
