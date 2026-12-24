import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from '@rstest/core';
import {
  WorkflowParseError,
  collectWorkflowDocument,
  createCaseId,
  createWorkflowDocumentId,
  defineNode,
  runWorkflowDocument,
} from '../src';

const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

const createDocument = (content: string) => {
  const directory = mkdtempSync(join(tmpdir(), 'midscene-workflow-'));
  directories.push(directory);
  const absolutePath = join(directory, 'orders.yaml');
  writeFileSync(absolutePath, content);
  return {
    projectId: 'orders-project',
    sourcePath: 'cases/orders.yaml',
    absolutePath,
  };
};

describe('workflow document collection', () => {
  const node = defineNode({
    name: 'test.record',
    stringInputKey: 'prompt',
    execute() {},
  });
  const documentNode = defineNode({
    name: 'test.document',
    stringInputKey: 'prompt',
    execute() {},
  });

  const refStep = (name?: string, value?: string) => ({
    'test.record': { ...(name ? { $: { name } } : {}), value },
  });
  const collect = (workflow: object) =>
    collectWorkflowDocument(createDocument(JSON.stringify(workflow)), {
      resolveNode: () => node,
    });

  it('validates each lifecycle phase against the names visible in execution order', () => {
    const phaseSteps = {
      beforeAll: [
        refStep('shared'),
        refStep('alsoShared', '${{ steps.shared.data }}'),
      ],
      beforeEach: [refStep('setup', '${{ steps.alsoShared.data }}')],
      cases: [1, 2].map((i) => ({
        name: `case ${i}`,
        steps: [refStep('body', '${{ steps.setup.data }}')],
      })),
      afterEach: [
        refStep('cleanup', '${{ steps.body.data }}'),
        refStep(undefined, '${{ steps.cleanup.data }}'),
      ],
      afterAll: [
        refStep('body', '${{ steps.shared.data }}'),
        refStep(undefined, '${{ steps.body.data }}'),
      ],
    };
    expect(collect(phaseSteps).cases).toHaveLength(2);
    for (const invalid of [
      { beforeAll: [refStep('shared'), refStep('shared')] },
      { beforeAll: [refStep('shared', '${{ steps.setup.data }}')] },
      { beforeEach: [refStep('shared')] },
      { beforeEach: [refStep('setup'), refStep('setup')] },
      { beforeEach: [refStep('setup', '${{ steps.body.data }}')] },
      { cases: [{ name: 'one', steps: [refStep('setup')] }] },
      { cases: [{ name: 'one', steps: [refStep('shared')] }] },
      { afterEach: [refStep('setup')] },
      { afterEach: [refStep('shared')] },
      { afterEach: [refStep('cleanup'), refStep('cleanup')] },
      { afterAll: [refStep('shared')] },
      { afterAll: [refStep('a'), refStep('a')] },
      ...['setup', 'body', 'cleanup'].map((name) => ({
        afterAll: [refStep(undefined, `\${{ steps.${name}.data }}`)],
      })),
    ])
      expect(() => collect({ ...phaseSteps, ...invalid })).toThrow(
        WorkflowParseError,
      );
    for (const second of [
      refStep('other'),
      refStep('cleanup'),
      refStep('body', '${{ steps.body.data }}'),
    ]) {
      expect(() =>
        collect({
          ...phaseSteps,
          cases: [phaseSteps.cases[0], { name: 'second', steps: [second] }],
        }),
      ).toThrow(/second/);
    }
    expect(() =>
      collect({ ...phaseSteps, afterEach: [refStep('body')] }),
    ).toThrow('Duplicate step name');
  });

  it('resolves only authored step references in mixed static and runtime templates', async () => {
    const marker = '${{ steps.noSuchStep.data }}';
    const templateInput = {
      value:
        '${{ env.REGION }}:${{ vars.user.name }}:${{ steps.source.data.text }}:${{ steps.source.data.status }}',
      nested: '${{ vars.object }}',
      static: '${{ env.TOKEN }}',
    };
    const source = createDocument(`
cases:
  - name: mixed
    steps:
      - test.record:
          $: { name: source }
      - test.record:
          value: "${templateInput.value}"
          nested: ${templateInput.nested}
          static: ${templateInput.static}
`);
    const warnings: string[] = [];
    const document = collectWorkflowDocument(source, {
      resolveNode: () => node,
      env: { REGION: 'cn', TOKEN: marker },
      variables: { user: { name: marker }, object: { untouched: marker } },
      onWarning: (message) => warnings.push(message),
    });
    expect(warnings).toEqual([]);
    const step = document.cases[0].definition.steps[1];
    expect(step.templateInput).toEqual(templateInput);
    expect(step.input.value).toBe(
      `cn:${marker}:\${{ steps.source.data.text }}:\${{ steps.source.data.status }}`,
    );
    const execution = await runWorkflowDocument(document, {
      resolveNode: () =>
        defineNode({
          name: node.name,
          execute: () => ({ data: { text: marker, status: 'done' } }),
        }),
    });
    expect(step.templateInput).toEqual(templateInput);
    expect(execution.document.plan?.cases[0].steps[1]).toMatchObject({
      inputMode: 'template',
      input: { value: templateInput },
    });
    expect(execution.cases[0].run?.steps[1].input).toEqual({
      value: `cn:${marker}:${marker}:done`,
      nested: { untouched: marker },
      static: marker,
    });
  });

  it('warns once per legacy syntax and name across lifecycle and Case steps in each collection', () => {
    const source = createDocument(`
beforeEach:
  - test.record: \${{steps}}-\${steps}
cases:
  - name: legacy
    steps:
      - test.record: \${{ steps }}
      - test.record: \${steps}
`);
    const warnings: string[] = [];
    const options = {
      resolveNode: () => node,
      env: { steps: 'from-env' },
      variables: { steps: 3 },
      onWarning: (message: string) => warnings.push(message),
    };
    const document = collectWorkflowDocument(source, options);
    expect(document.lifecycle.beforeEach[0].input).toEqual({
      prompt: 'from-env-3',
    });
    expect(
      document.cases[0].definition.steps.map((step) => step.input),
    ).toEqual([{ prompt: 'from-env' }, { prompt: 3 }]);
    const expected = [
      'Deprecated environment variable syntax "${{ steps }}" in cases/orders.yaml. Use "${{ env.steps }}" instead.',
      'Deprecated project variable syntax "${steps}" in cases/orders.yaml. Use "${{ vars.steps }}" instead.',
    ];
    expect(warnings).toEqual(expected);
    collectWorkflowDocument(source, options);
    expect(warnings).toEqual([...expected, ...expected]);
  });

  it('passes the original frozen Project array through ordinary retries', async () => {
    const config = Object.freeze(['first']);
    const source = createDocument(
      JSON.stringify({
        cases: [{ name: 'retry', steps: [refStep(undefined, '${config}')] }],
      }),
    );
    const document = collectWorkflowDocument(source, {
      resolveNode: () => node,
      variables: { config },
    });
    const inputs: string[][] = [];
    const { cases } = await runWorkflowDocument(document, {
      retry: 1,
      resolveNode: () =>
        defineNode<{ value: string[] }>({
          name: node.name,
          execute({ input }) {
            inputs.push(input.value);
            if (inputs.length === 1) input.value.push('mutation');
          },
        }),
    });
    expect(cases[0].attempts?.map((run) => run.status)).toEqual([
      'failed',
      'success',
    ]);
    expect(inputs).toHaveLength(2);
    for (const value of inputs) expect(value).toBe(config);
    expect(inputs[1]).toEqual(['first']);
  });

  it('keeps document outputs through retries and isolates case attempts and teardown', async () => {
    const document = collect({
      beforeAll: [
        refStep('shared'),
        refStep('second', '${{ steps.shared.data }}'),
      ],
      beforeEach: [refStep('setup', '${{ steps.second.data }}')],
      cases: ['retry', 'next'].map((name) => ({
        name,
        steps: [
          refStep(undefined, 'gate'),
          refStep('body', '${{ steps.setup.data }}'),
          refStep(undefined, 'finish'),
        ],
      })),
      afterEach: [refStep(undefined, '${{ steps.body.data.scope }}')],
      afterAll: [
        refStep('body', '${{ steps.shared.data }}'),
        refStep(undefined, '${{ steps.body.data.scope }}'),
      ],
    });
    const execution = await runWorkflowDocument(document, {
      retry: 1,
      resolveNode: () =>
        defineNode<{ value?: string }>({
          name: node.name,
          execute(ctx) {
            const { value } = ctx.input;
            if (
              ctx.scope === 'case' &&
              ctx.case.name === 'retry' &&
              ((value === 'gate' && ctx.case.attemptIndex === 1) ||
                (value === 'finish' && ctx.case.attemptIndex === 0))
            )
              throw new Error('retry fixture');
            return {
              data:
                ctx.$.name === 'body'
                  ? { scope: ctx.scope === 'case' ? ctx.case.name : 'document' }
                  : (value ?? 'shared'),
            };
          },
        }),
    });
    const [first, second] = execution.cases;
    expect(first.attempts).toHaveLength(2);
    expect(first.attempts?.[0].afterEach[0].input).toEqual({ value: 'retry' });
    expect(first.attempts?.[1].beforeEach[0].input).toEqual({
      value: 'shared',
    });
    expect(first.attempts?.[1].afterEach[0].error).toMatchObject({
      code: 'STEP_OUTPUT_REFERENCE',
      message: expect.stringContaining('has not executed'),
    });
    expect(second.run?.afterEach[0].input).toEqual({ value: 'next' });
    expect(execution.document.afterAll[1].input).toEqual({ value: 'document' });
  });

  it('captures author YAML before variable resolution and file changes', () => {
    const content =
      '# Keep author comment\ncases:\n  - name: source\n    steps:\n      - test.record: $' +
      '{keyword}\n';
    const source = createDocument(content);
    const document = collectWorkflowDocument(source, {
      resolveNode: () => node,
      variables: { keyword: 'resolved' },
    });
    writeFileSync(source.absolutePath, 'changed after collection');
    expect(document.sourceYaml?.value).toBe(content);
    expect(document.cases[0].definition.steps[0].meta.sourceLocation).toEqual({
      line: 5,
      column: 9,
    });
    expect(document.cases[0].definition.steps[0].input).toEqual({
      prompt: 'resolved',
    });
  });

  it('rejects compatibility-only Case controls in native documents', () => {
    const source = createDocument(`
cases:
  - name: extract
    onFailure: stop-document
    steps:
      - test.record:
          prompt: price
          $:
            resultName: price
            resultPath: /value
`);
    expect(() =>
      collectWorkflowDocument(source, { resolveNode: () => node }),
    ).toThrow('unsupported field "onFailure"');
  });

  it('rejects legacy and mixed document envelopes with command guidance', () => {
    const legacy = createDocument('tasks:\n  - name: old\n    flow: []\n');
    expect(() =>
      collectWorkflowDocument(legacy, { resolveNode: () => node }),
    ).toThrow(/Legacy tasks\/flow YAML.*midscene-test.*midscene/);

    const mixed = createDocument(
      'tasks: []\ncases:\n  - name: new\n    steps:\n      - test.record: run\n',
    );
    expect(() =>
      collectWorkflowDocument(mixed, { resolveNode: () => node }),
    ).toThrow(/cannot mix legacy tasks\/flow with native cases\/steps/);

    const batch = createDocument('files: [flow.yaml]\nretry: 1\n');
    expect(() =>
      collectWorkflowDocument(batch, { resolveNode: () => node }),
    ).toThrow(/Legacy YAML batch configuration.*midscene --config/);
  });

  it('rejects unknown Case failure policies before executing steps', () => {
    const source = createDocument(
      'cases:\n  - name: invalid\n    onFailure: stop-all\n    steps:\n      - test.record: value',
    );
    expect(() =>
      collectWorkflowDocument(source, { resolveNode: () => node }),
    ).toThrow('unsupported field "onFailure"');
  });

  it('collects and normalizes every case with stable positional ids', () => {
    const source = createDocument(`
cases:
  - name: Create order
    steps:
      - test.record: first
  - name: Create order
    steps:
      - test.record:
          prompt: second
          $:
            continue-on-error: true
`);
    const document = collectWorkflowDocument(source, {
      resolveNode: (name) =>
        [node, documentNode].find((candidate) => candidate.name === name),
    });

    expect(document.documentId).toBe(
      createWorkflowDocumentId('orders-project', 'cases/orders.yaml'),
    );
    expect(document.lifecycle).toEqual({
      beforeAll: [],
      beforeEach: [],
      afterEach: [],
      afterAll: [],
    });
    expect(document.cases).toHaveLength(2);
    expect(document.cases[0]).toMatchObject({
      caseId: createCaseId('orders-project', 'cases/orders.yaml', 0),
      caseIndex: 0,
      definition: {
        name: 'Create order',
        steps: [{ node: 'test.record', input: { prompt: 'first' } }],
      },
    });
    expect(document.cases[1].caseId).not.toBe(document.cases[0].caseId);
  });

  it('normalizes all lifecycle fields and allows explicit empty arrays', () => {
    const source = createDocument(`
afterAll:
  - test.document: last
afterEach: []
cases:
  - name: lifecycle
    steps:
      - test.record: body
beforeEach:
  - test.record: each
beforeAll:
  - test.document: first
`);
    const document = collectWorkflowDocument(source, {
      resolveNode: (name) =>
        [node, documentNode].find((candidate) => candidate.name === name),
    });

    expect(document.lifecycle.beforeAll[0]).toMatchObject({
      node: 'test.document',
      input: { prompt: 'first' },
    });
    expect(document.lifecycle.beforeEach[0].node).toBe('test.record');
    expect(document.lifecycle.afterEach).toEqual([]);
    expect(document.lifecycle.afterAll[0].input).toEqual({ prompt: 'last' });
  });

  it('resolves the same node registry in every lifecycle phase', () => {
    const source = createDocument(`
beforeAll:
  - test.record: document phase
beforeEach:
  - test.document: case phase
cases:
  - name: valid
    steps:
      - test.record: body
`);
    const document = collectWorkflowDocument(source, {
      resolveNode: (name) =>
        [node, documentNode].find((candidate) => candidate.name === name),
    });

    expect(document.lifecycle.beforeAll[0].node).toBe('test.record');
    expect(document.lifecycle.beforeEach[0].node).toBe('test.document');
  });

  it.each([
    ['other: true', 'unsupported field'],
    ['workflows: []', 'unsupported field "workflows"'],
    ['cases: []', 'non-empty cases'],
    [
      'beforeAll: true\ncases:\n  - name: valid\n    steps:\n      - test.record: ok',
      'beforeAll must be an array',
    ],
    [
      'cases:\n  - name: valid\n    extra: true\n    steps:\n      - test.record: ok',
      'unsupported field',
    ],
    [
      'cases:\n  - name: ""\n    steps:\n      - test.record: ok',
      'non-empty string',
    ],
    [
      'cases:\n  - name: unknown\n    steps:\n      - missing.node: fail',
      'unknown node',
    ],
  ])('rejects an invalid document: %s', (yaml, message) => {
    const source = createDocument(yaml);
    expect(() =>
      collectWorkflowDocument(source, {
        resolveNode: (name) =>
          [node, documentNode].find((candidate) => candidate.name === name),
      }),
    ).toThrow(message);
  });
});
