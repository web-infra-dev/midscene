import {
  type ResolvedStepString,
  type StepReferenceField,
  isStepReferenceBody,
  parseStepReferenceTemplate,
  recordResolvedStepReferences,
} from '@midscene/core/internal/test-runner';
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
  location: VariableResolutionLocation;
}

const variableNamePattern = '[A-Za-z_][A-Za-z0-9_]*';

const interpolationExpression = new RegExp(
  `\\$\\{\\{\\s*(${variableNamePattern})\\s*\\}\\}|\\$\\{([^{}]+)\\}`,
  'g',
);
const exactProjectExpression = /^\$\{([^{}]+)\}$/;
const supportedEnvBody = new RegExp(`^\\s*(${variableNamePattern})\\s*$`);

const supportedReferenceHint =
  'Use "${{NAME}}" for environment variables or "${name}" for project variables.';

export function validateProjectVariableNames(
  variables: Readonly<Record<string, unknown>>,
  label: string,
): void {
  for (const key of Object.keys(variables)) {
    if (isStepReferenceBody(key)) {
      throw new WorkflowParseError(
        `${label}: project variable "${key}" uses the reserved steps namespace.`,
      );
    }
  }
}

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

const environmentVariable = (
  name: string,
  options: ResolveWorkflowVariablesOptions,
): string => {
  const value = options.env?.[name];
  if (value === undefined) return missingVariable('environment', name, options);
  return value;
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

const assertSupportedEnvReferences = (
  value: string,
  options: ResolveWorkflowVariablesOptions,
): void => {
  let searchFrom = 0;
  while (searchFrom < value.length) {
    const start = value.indexOf('${{', searchFrom);
    if (start === -1) return;

    const end = value.indexOf('}}', start + 3);
    if (end === -1 || !supportedEnvBody.test(value.slice(start + 3, end))) {
      const reason = end === -1 ? 'Unterminated' : 'Unsupported';
      throw new WorkflowParseError(
        `${reason} variable reference at offset ${start} in ${options.location.sourcePath}. ${supportedReferenceHint}`,
        { ...options.location, variableKind: 'environment', offset: start },
      );
    }

    searchFrom = end + 2;
  }
};

const resolveString = (
  value: string,
  options: ResolveWorkflowVariablesOptions,
  embedded = false,
): JsonValue => {
  const exactProject = exactProjectExpression.exec(value);
  if (!embedded && exactProject)
    return isStepReferenceBody(exactProject[1])
      ? value
      : projectVariable(exactProject[1], options);

  return value.replace(
    interpolationExpression,
    (match, environmentName: string | undefined, projectName: string) =>
      environmentName
        ? environmentVariable(environmentName, options)
        : isStepReferenceBody(projectName)
          ? match
          : interpolationValue(
              projectName,
              projectVariable(projectName, options),
              options,
            ),
  );
};

export const resolveWorkflowVariables = (
  value: unknown,
  options: ResolveWorkflowVariablesOptions,
  stepReferences?: StepReferenceField[],
): unknown => {
  if (options.variables)
    validateProjectVariableNames(
      options.variables,
      options.location.sourcePath,
    );
  const visit = (
    current: unknown,
    path: (string | number)[],
    parentStrings?: Map<string, ResolvedStepString>,
  ): unknown => {
    let parts: ResolvedStepString['parts'];
    if (typeof current === 'string') {
      assertSupportedEnvReferences(current, options);
      const template = parseStepReferenceTemplate(current);
      if (template) {
        parts = template.map((part) =>
          typeof part === 'string'
            ? String(resolveString(part, options, true))
            : part,
        );
        stepReferences?.push({ path, parts });
        current = parts
          .map((part) => (typeof part === 'string' ? part : part.expression))
          .join('');
      } else current = resolveString(current, options);
      if (typeof current === 'string')
        parentStrings?.set(String(path.at(-1)), { raw: current, parts });
      else if (typeof current === 'object' && current !== null)
        recordResolvedStepReferences(current, null);
      return current;
    }
    if (typeof current === 'object' && current !== null) {
      const strings = new Map<string, ResolvedStepString>();
      const visitChild = (child: unknown, key: string | number) =>
        visit(child, [...path, key], strings);
      const resolved = Array.isArray(current)
        ? current.map(visitChild)
        : Object.fromEntries(
            Object.entries(current).map(([key, child]) => [
              key,
              visitChild(child, key),
            ]),
          );
      if (strings.size) recordResolvedStepReferences(resolved, strings);
      return resolved;
    }
    return current;
  };
  return visit(value, []);
};
