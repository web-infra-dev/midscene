import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { StepReferenceField } from '@midscene/core/internal/test-runner';
import { afterEach, describe, expect, it, rs } from '@rstest/core';
import { WorkflowParseError, defineNode } from '../src';
import { formatCliError } from '../src/cli/error-format';
import { runCollectedCase } from '../src/engine/run-collected-case';
import { collectWorkflowDocument } from '../src/parser/collect';
import { resolveWorkflowVariables } from '../src/parser/variables';

const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

const location = {
  projectName: 'android',
  sourcePath: 'cases/order.yaml',
  phase: 'steps' as const,
  caseIndex: 1,
  stepIndex: 2,
};

describe('workflow variables', () => {
  it('resolves environment strings, typed Project paths and authored step references once without warnings', () => {
    const onWarning = rs.fn();
    const references: StepReferenceField[] = [];
    const config = { retries: 0, enabled: false, fallback: null };
    const items = [{ name: 'first', $id: 7 }];
    const raw = '${{ steps.a.data }}';
    const resolved = resolveWorkflowVariables(
      {
        env: [
          '${{  env.TOKEN  }}',
          '${{ env.steps }}',
          '${{ env.vars }}',
          '${{ env.env }}',
        ],
        whole: ['${{ vars.config }}', '${{ vars.items }}', '${{ vars.steps }}'],
        nested: [
          '${{ vars.config.retries }}',
          '${{ vars.config.enabled }}',
          '${{ vars.config.fallback }}',
          '${{ vars.items[0].name }}',
        ],
        text: '${{ vars.some-key }}-${{ vars.items[0].$id }}-${{ vars.config.enabled }}-${{ vars.config.fallback }}',
        mixed:
          '${{ env.REGION }}-${{ vars.user.name }}-${{ steps.a.data.value }}',
      },
      {
        env: {
          TOKEN: '${{ vars.x }}',
          steps: 's',
          vars: 'v',
          env: 'e',
          REGION: 'cn',
        },
        variables: {
          config,
          items,
          steps: raw,
          'some-key': 1,
          user: { name: raw },
        },
        location,
        onWarning,
      },
      references,
    );
    expect(resolved).toEqual({
      env: ['${{ vars.x }}', 's', 'v', 'e'],
      whole: [config, items, raw],
      nested: [0, false, null, 'first'],
      text: '1-7-false-null',
      mixed: 'cn-${{ steps.a.data }}-${{ steps.a.data.value }}',
    });
    expect(references).toEqual([
      {
        path: ['mixed'],
        parts: [
          'cn-${{ steps.a.data }}-',
          {
            expression: '${{ steps.a.data.value }}',
            name: 'a',
            segments: ['value'],
          },
        ],
      },
    ]);
    expect(onWarning).not.toHaveBeenCalled();
  });

  it.each([
    ['env.MISSING', 'environment', 'MISSING'],
    ['vars.missing.child', 'project', 'missing'],
    ['vars.toString', 'project', 'toString'],
    ['vars.config.missing', 'project', 'vars.config.missing'],
    ['vars.config.toString', 'project', 'vars.config.toString'],
    ['vars.config[0]', 'project', 'vars.config[0]'],
    ['vars.items[1]', 'project', 'vars.items[1]'],
    ['vars.items[0].name', 'project', 'vars.items[0].name'],
  ])(
    'reports the missing variable and source location for %s',
    (body, variableKind, variable) => {
      const onWarning = rs.fn();
      expect(() =>
        resolveWorkflowVariables(`\${{ ${body} }}`, {
          location,
          env: {},
          variables: { config: { 0: 'not an array' }, items: [null] },
          onWarning,
        }),
      ).toThrowError(
        expect.objectContaining({
          code: 'WORKFLOW_PARSE_ERROR',
          message: `Undefined ${variableKind} variable "${variable}" in cases/order.yaml.`,
          details: { ...location, variable, variableKind },
        }),
      );
      expect(onWarning).not.toHaveBeenCalled();
    },
  );

  it('deduplicates each legacy spelling per call and leaves incomplete single braces alone', () => {
    const warnings: string[] = [];
    const options = {
      location,
      env: { TOKEN: 'token', APP_URI: 'app', steps: 's', env: 'e', vars: 'v' },
      variables: { count: 0, options: { retries: 2 }, id: 42 },
      onWarning: (message: string) => warnings.push(message),
    };
    expect(
      resolveWorkflowVariables(
        [
          '${{ TOKEN }}-${{TOKEN}}',
          '${{ APP_URI }}',
          '${{ steps }}',
          '${{ env }}',
          '${{ vars }}',
          '${count}',
          '${options}',
          'order-${id}',
          { again: '${count}-${{ TOKEN }}' },
          '${}',
          '${foo',
        ],
        options,
      ),
    ).toEqual([
      'token-token',
      'app',
      's',
      'e',
      'v',
      0,
      { retries: 2 },
      'order-42',
      { again: '0-token' },
      '${}',
      '${foo',
    ]);
    expect(warnings).toEqual([
      ...['TOKEN', 'APP_URI', 'steps', 'env', 'vars'].map(
        (name) =>
          `Deprecated environment variable syntax "\${{ ${name} }}" in cases/order.yaml. Use "\${{ env.${name} }}" instead.`,
      ),
      ...['count', 'options', 'id'].map(
        (name) =>
          `Deprecated project variable syntax "\${${name}}" in cases/order.yaml. Use "\${{ vars.${name} }}" instead.`,
      ),
    ]);
    resolveWorkflowVariables('${{ TOKEN }}', options);
    expect(warnings.at(-1)).toBe(warnings[0]);
  });

  it('resolves legacy project keys literally and suggests only equivalent replacements', () => {
    const warnings: string[] = [];
    expect(
      resolveWorkflowVariables(['${user.name}', '${appUri}'], {
        location,
        variables: {
          'user.name': 'flat',
          user: { name: 'nested' },
          appUri: 'app',
        },
        onWarning: (message) => warnings.push(message),
      }),
    ).toEqual(['flat', 'app']);
    expect(warnings).toEqual([
      'Deprecated project variable syntax "${user.name}" in cases/order.yaml. Rename it to a valid identifier and use "${{ vars.<name> }}" instead.',
      'Deprecated project variable syntax "${appUri}" in cases/order.yaml. Use "${{ vars.appUri }}" instead.',
    ]);
  });

  it('keeps steps available as a project variable alongside step outputs', () => {
    expect(
      resolveWorkflowVariables(
        ['${steps}', '${steps.first.data.value}', '${{ steps.a.data }}'],
        { location, variables: { steps: 3, 'steps.first.data.value': 4 } },
      ),
    ).toEqual([3, 4, '${{ steps.a.data }}']);
  });

  it('evaluates only authored step references after collection', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'workflow-variables-'));
    directories.push(directory);
    const absolutePath = join(directory, 'case.yaml');
    writeFileSync(
      absolutePath,
      `cases:
  - name: literal substitutions
    steps:
      - read:
          $: { name: email }
      - read:
          $: { name: a }
      - inspect: \${raw}
      - inspect:
          fromEnv: \${{ RAW }}
          fromProject: \${raw}
          actual: \${{ steps.email.data.value }}
          count: \${steps}
          nested:
            - \${{ REGION }}-\${prefix}-\${{ steps.a.data.value }}
`,
    );
    const raw = '${{ steps.email.data.value }}';
    const prefix = '${{ steps.fake.data }}';
    const read = defineNode({
      name: 'read',
      execute: ({ $ }) => ({ data: { value: $.name } }),
    });
    const inspect = defineNode({
      name: 'inspect',
      stringInputKey: 'text',
      execute: ({ input }) => ({ data: input }),
    });
    const resolveNode = (name: string) => (name === 'read' ? read : inspect);
    const onWarning = rs.fn();
    const document = collectWorkflowDocument(
      { projectId: 'web', sourcePath: 'case.yaml', absolutePath },
      {
        resolveNode,
        variables: { steps: 3, raw, prefix },
        env: { RAW: raw, REGION: 'cn' },
        onWarning,
      },
    );
    expect(onWarning).toHaveBeenCalledTimes(5);
    const result = await runCollectedCase(document.cases[0], { resolveNode });
    expect(result.status).toBe('success');
    expect(result.steps[2].output?.data).toEqual({ text: raw });
    expect(result.steps[3].output?.data).toEqual({
      fromEnv: raw,
      fromProject: raw,
      actual: 'email',
      count: 3,
      nested: ['cn-${{ steps.fake.data }}-a'],
    });
  });

  it('resolves recursively, preserves exact project value types, and keeps env strings', () => {
    const resolved = resolveWorkflowVariables(
      {
        count: '${count}',
        enabled: '${enabled}',
        options: '${options}',
        message: 'order-${id}-${{REGION}}',
        opaqueEnvironment: 'token-${{TOKEN}}',
        nested: ['${count}', '${{PORT}}'],
      },
      {
        variables: {
          count: 3,
          enabled: true,
          id: 42,
          options: { retries: 2 },
        },
        env: { REGION: 'cn', PORT: '8080', TOKEN: '${id}' },
        location,
      },
    );

    expect(resolved).toEqual({
      count: 3,
      enabled: true,
      options: { retries: 2 },
      message: 'order-42-cn',
      opaqueEnvironment: 'token-${id}',
      nested: [3, '8080'],
    });
  });

  it('reports missing variables with project, source, case, phase, and step', () => {
    expect(() =>
      resolveWorkflowVariables('${missing}', {
        variables: {},
        env: {},
        location,
      }),
    ).toThrowError(
      expect.objectContaining({
        code: 'WORKFLOW_PARSE_ERROR',
        details: expect.objectContaining({
          ...location,
          variable: 'missing',
          variableKind: 'project',
        }),
      }),
    );
    expect(() =>
      resolveWorkflowVariables('${{TOKEN}}', {
        variables: {},
        env: {},
        location,
      }),
    ).toThrow('Undefined environment variable "TOKEN"');
  });

  it('accepts whitespace inside environment variable references', () => {
    expect(
      resolveWorkflowVariables('token-${{ TOKEN }}', {
        env: { TOKEN: 'secret' },
        location,
      }),
    ).toBe('token-secret');
    expect(
      resolveWorkflowVariables('${{ TOKEN }}', {
        env: { TOKEN: 'secret' },
        location,
      }),
    ).toBe('secret');
  });

  it('rejects undefined environment variables written with spaces', () => {
    expect(() =>
      resolveWorkflowVariables('${{ MISSING }}', {
        env: {},
        location,
      }),
    ).toThrow('Undefined environment variable "MISSING"');
  });

  it.each([
    ['${{ foo.bar }}', 'Unsupported', 0, 'environment'],
    ['${{ env. }}', 'Unsupported', 0, 'environment'],
    ['${{ env.a.b }}', 'Unsupported', 0, 'environment'],
    ['${{ vars. }}', 'Unsupported', 0, 'project'],
    ['${{ vars.a. }}', 'Unsupported', 0, 'project'],
    ['${{ vars.a extra }}', 'Unsupported', 0, 'project'],
    ['${{ vars.a[bad] }}', 'Unsupported', 0, 'project'],
    ['${{ vars.1bad }}', 'Unsupported', 0, 'project'],
    ['${{ vars.__proto__ }}', 'Unsupported', 0, 'project'],
    ['${{ vars.prototype }}', 'Unsupported', 0, 'project'],
    ['${{ vars.constructor }}', 'Unsupported', 0, 'project'],
    ['${{ vars.a.__proto__ }}', 'Unsupported', 0, 'project'],
    ['${{ vars.a[0].constructor }}', 'Unsupported', 0, 'project'],
    ['${{ vars.a.prototype }}', 'Unsupported', 0, 'project'],
    ['${{ vars.a[-1] }}', 'Unsupported', 0, 'project'],
    ['${{ vars.a', 'Unterminated', 0, 'environment'],
    ['${{ BAD ${{ steps.a.data }}', 'Unterminated', 0, 'environment'],
    ['prefix ${{ TARGET\nunrelated-body', 'Unterminated', 7, 'environment'],
    [
      'prefix ${{ env.TARGET unrelated-body }}',
      'Unsupported',
      7,
      'environment',
    ],
    ['${{ steps.a.data }}-${{ BAD', 'Unterminated', 20, 'environment'],
    [
      '${{ env.X }}-${{ steps.a.data }}-${{ foo.bar }}',
      'Unsupported',
      33,
      'environment',
    ],
  ] as const)(
    'reports the authored offset without exposing malformed input: %s',
    (input, reason, offset, variableKind) => {
      let failure: unknown;
      try {
        resolveWorkflowVariables(input, { location, env: { X: 'x' } });
      } catch (error) {
        failure = error;
      }
      expect(failure).toBeInstanceOf(WorkflowParseError);
      expect(failure).toMatchObject({
        code: 'WORKFLOW_PARSE_ERROR',
        details: { ...location, variableKind, offset },
        message: `${reason} variable reference at offset ${offset} in cases/order.yaml. Use "\${{ env.NAME }}" for environment variables, "\${{ vars.name }}" for project variables, or "\${{ steps.<name>.data }}" for step outputs.`,
      });
      const diagnostic = formatCliError(failure);
      expect(diagnostic).not.toContain('unrelated-body');
    },
  );

  it.each([
    'value-${{ vars.config }}',
    '${{ vars.config.items }}-value',
    '${{ vars.config }}${{ steps.a.data }}',
    '${{ steps.a.data }}${{ vars.config.items }}',
  ])('rejects non-primitive Project variables embedded in %s', (input) => {
    expect(() =>
      resolveWorkflowVariables(input, {
        variables: { config: { items: [1] } },
        location,
      }),
    ).toThrowError(
      expect.objectContaining({
        code: 'WORKFLOW_PARSE_ERROR',
        message: expect.stringContaining(
          'must be a primitive when embedded in a string',
        ),
        details: expect.objectContaining({
          ...location,
          variableKind: 'project',
        }),
      }),
    );
  });

  it('rejects object and array variables embedded in strings', () => {
    expect(() =>
      resolveWorkflowVariables('value-${object}', {
        variables: { object: { id: 1 } },
        location,
      }),
    ).toThrow('must be a primitive when embedded in a string');
    expect(() =>
      resolveWorkflowVariables('value-${items}', {
        variables: { items: ['one'] },
        location,
      }),
    ).toThrow('must be a primitive when embedded in a string');
  });

  it('resolves node input while preserving its template and normalized engine metadata', () => {
    const directory = mkdtempSync(join(tmpdir(), 'workflow-variables-'));
    directories.push(directory);
    const absolutePath = join(directory, 'case.yaml');
    writeFileSync(
      absolutePath,
      `
cases:
  - name: variable case
    steps:
      - inspect:
          count: \${count}
          nested:
            value: \${{TOKEN}}
          $:
            timeout: 1234
            continue-on-error: true
`,
    );

    const document = collectWorkflowDocument(
      {
        projectId: 'android',
        sourcePath: 'case.yaml',
        absolutePath,
      },
      {
        resolveNode: (name) =>
          name === 'inspect' ? { name, execute() {} } : undefined,
        variables: { count: 2 },
        env: { TOKEN: 'secret' },
      },
    );

    expect(document.cases[0].definition.steps[0]).toEqual({
      node: 'inspect',
      sourceFile: absolutePath,
      input: { count: 2, nested: { value: 'secret' } },
      templateInput: { count: '${count}', nested: { value: '${{TOKEN}}' } },
      stepReferences: [],
      meta: {
        timeoutMs: 1234,
        continueOnError: true,
        sourceLocation: { line: 5, column: 9 },
      },
    });
  });

  it('keeps the display Project name in variable errors', () => {
    const directory = mkdtempSync(join(tmpdir(), 'workflow-variables-'));
    directories.push(directory);
    const absolutePath = join(directory, 'case.yaml');
    writeFileSync(
      absolutePath,
      'cases: [{ name: missing, steps: [{ inspect: "${missing}" }] }]',
    );

    expect(() =>
      collectWorkflowDocument(
        {
          projectId: 'project-1',
          projectName: 'ios-regression',
          sourcePath: 'case.yaml',
          absolutePath,
        },
        {
          resolveNode: (name) =>
            name === 'inspect'
              ? { name, stringInputKey: 'prompt', execute() {} }
              : undefined,
          variables: {},
          env: {},
        },
      ),
    ).toThrowError(
      expect.objectContaining({
        details: expect.objectContaining({
          projectName: 'ios-regression',
          variable: 'missing',
        }),
      }),
    );
  });

  it('resolves whitespace-padded environment references during collection', () => {
    const directory = mkdtempSync(join(tmpdir(), 'workflow-variables-'));
    directories.push(directory);
    const absolutePath = join(directory, 'case.yaml');
    writeFileSync(
      absolutePath,
      `
cases:
  - name: whitespace env case
    steps:
      - launch:
          uri: \${{ APP_URI }}
`,
    );

    const project = {
      projectId: 'android',
      sourcePath: 'case.yaml',
      absolutePath,
    };
    const launchNode = { name: 'launch', execute() {} };

    const document = collectWorkflowDocument(project, {
      resolveNode: (name) => (name === 'launch' ? launchNode : undefined),
      variables: {},
      env: { APP_URI: 'com.example.app' },
    });

    expect(document.cases[0].definition.steps[0].input).toEqual({
      uri: 'com.example.app',
    });

    expect(() =>
      collectWorkflowDocument(project, {
        resolveNode: (name) => (name === 'launch' ? launchNode : undefined),
        variables: {},
        env: {},
      }),
    ).toThrow('Undefined environment variable "APP_URI"');
  });
});
