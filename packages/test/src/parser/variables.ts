import {
  type StepReferenceField,
  isValidStepName,
  parseReferenceSegments,
  parseStepReferenceTemplate,
} from '@midscene/core/internal/test-runner';
import { getDebug } from '@midscene/shared/logger';
import type { JsonValue } from '../cli/test-project';
import { WorkflowParseError } from '../errors';

export interface VariableResolutionLocation {
  projectName: string;
  sourcePath: string;
  phase: 'beforeAll' | 'beforeEach' | 'steps' | 'afterEach' | 'afterAll';
  stepIndex: number;
  caseIndex?: number;
}

export interface ResolveWorkflowVariablesOptions {
  variables?: Readonly<Record<string, JsonValue>>;
  env?: Readonly<NodeJS.ProcessEnv>;
  onWarning?: (message: string) => void;
  location: VariableResolutionLocation;
}

const warnDeprecatedVariable = getDebug('test-runner:variables', {
  console: true,
});
const supportedReferenceHint =
  'Use "${{ env.NAME }}" for environment variables, "${{ vars.name }}" for project variables, or "${{ steps.<name>.data }}" for step outputs.';

const missingVariable = (
  kind: 'environment' | 'project',
  name: string,
  options: ResolveWorkflowVariablesOptions,
): never => {
  throw new WorkflowParseError(
    `Undefined ${kind} variable "${name}" in ${options.location.sourcePath}.`,
    { ...options.location, variable: name, variableKind: kind },
  );
};

const projectVariable = (
  name: string,
  options: ResolveWorkflowVariablesOptions,
): JsonValue => {
  if (!Object.hasOwn(options.variables ?? {}, name)) {
    return missingVariable('project', name, options);
  }
  return options.variables![name];
};

const interpolationValue = (
  name: string,
  value: JsonValue,
  options: ResolveWorkflowVariablesOptions,
): string => {
  if (typeof value === 'object' && value !== null) {
    throw new WorkflowParseError(
      `Project variable "${name}" must be a primitive when embedded in a string.`,
      {
        ...options.location,
        variable: name,
        variableKind: 'project',
      },
    );
  }
  return String(value);
};

export const resolveWorkflowVariables = (
  value: unknown,
  options: ResolveWorkflowVariablesOptions,
  stepReferences?: StepReferenceField[],
  warned = new Set<string>(),
): unknown => {
  const { sourcePath } = options.location;
  const warn = (message: string) => {
    if (warned.has(message)) return;
    warned.add(message);
    (options.onWarning ?? warnDeprecatedVariable)(message);
  };
  const invalidReference = (
    reason: 'Unsupported' | 'Unterminated',
    offset: number,
    variableKind: 'environment' | 'project' = 'environment',
  ): never => {
    throw new WorkflowParseError(
      `${reason} variable reference at offset ${offset} in ${sourcePath}. ${supportedReferenceHint}`,
      { ...options.location, variableKind, offset },
    );
  };

  const resolveReference = (body: string, offset: number): JsonValue => {
    const env = /^(env\.)?([A-Za-z_][A-Za-z0-9_]*)$/.exec(body);
    if (env) {
      const name = env[2];
      if (!env[1]) {
        warn(
          `Deprecated environment variable syntax "\${{ ${name} }}" in ${sourcePath}. Use "\${{ env.${name} }}" instead.`,
        );
      }
      const result = options.env?.[name];
      if (typeof result !== 'string')
        return missingVariable('environment', name, options);
      return result;
    }

    if (!body.startsWith('vars.'))
      return invalidReference('Unsupported', offset);
    const root = /^vars\.([^.[]+)/.exec(body);
    if (!root || !isValidStepName(root[1]))
      return invalidReference('Unsupported', offset, 'project');
    const segments = parseReferenceSegments(body.slice(root[0].length));
    if (!segments) return invalidReference('Unsupported', offset, 'project');

    let current = projectVariable(root[1], options);
    for (const key of segments) {
      if (
        current === null ||
        typeof current !== 'object' ||
        (typeof key === 'number' &&
          (!Array.isArray(current) || key >= current.length)) ||
        !Object.hasOwn(current, key)
      )
        return missingVariable('project', body, options);
      current = (current as Record<string, JsonValue>)[key];
      if (current === undefined)
        return missingVariable('project', body, options);
    }
    return current;
  };

  const resolveString = (
    text: string,
    baseOffset = 0,
    embedded = false,
  ): JsonValue => {
    const token = /\$\{\{|\$\{([^{}]+)\}/g;
    let result = '';
    let cursor = 0;
    for (let match = token.exec(text); match; match = token.exec(text)) {
      const offset = baseOffset + match.index;
      let name = match[1];
      let resolved: JsonValue;
      if (name === undefined) {
        const end = text.indexOf('}}', token.lastIndex);
        if (end === -1) return invalidReference('Unterminated', offset);
        name = text.slice(token.lastIndex, end).trim();
        resolved = resolveReference(name, offset);
        token.lastIndex = end + 2;
      } else {
        const guidance = isValidStepName(name)
          ? `Use "\${{ vars.${name} }}" instead.`
          : 'Rename it to a valid identifier and use "${{ vars.<name> }}" instead.';
        warn(
          `Deprecated project variable syntax "\${${name}}" in ${sourcePath}. ${guidance}`,
        );
        resolved = projectVariable(name, options);
      }
      if (!embedded && match.index === 0 && token.lastIndex === text.length)
        return resolved;
      result +=
        text.slice(cursor, match.index) +
        interpolationValue(name, resolved, options);
      cursor = token.lastIndex;
    }
    return result + text.slice(cursor);
  };

  const visit = (current: unknown, path: (string | number)[]): unknown => {
    if (typeof current === 'string') {
      const template = parseStepReferenceTemplate(current);
      if (!template) return resolveString(current);

      let baseOffset = 0;
      const parts = template.map((part) => {
        const offset = baseOffset;
        baseOffset +=
          typeof part === 'string' ? part.length : part.expression.length;
        return typeof part === 'string'
          ? String(resolveString(part, offset, true))
          : part;
      });
      stepReferences?.push({ path, parts });
      return parts
        .map((part) => (typeof part === 'string' ? part : part.expression))
        .join('');
    }
    if (Array.isArray(current)) {
      return current.map((child, index) => visit(child, [...path, index]));
    }
    if (typeof current === 'object' && current !== null) {
      const proto = Object.getPrototypeOf(current);
      if (proto !== Object.prototype && proto !== null) return current;
      return Object.fromEntries(
        Object.entries(current).map(([key, child]) => [
          key,
          visit(child, [...path, key]),
        ]),
      );
    }
    return current;
  };
  return visit(value, []);
};
