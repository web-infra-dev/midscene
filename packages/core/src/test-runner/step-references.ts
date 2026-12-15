import { StepOutputReferenceError, WorkflowParseError } from './errors';
import type { CollectedWorkflowDocument, NormalizedStep } from './parser/types';
import type { StoredStepOutput } from './step-outputs';

type Segment = string | number;

interface StepReference {
  expression: string;
  name: string;
  segments: Segment[];
}

type Template = (string | StepReference)[];
export interface StepReferenceField {
  path: Segment[];
  parts: Template;
}

export interface ResolvedStepString {
  raw: string;
  parts?: Template;
}

// null marks a whole Project value whose contents are literal, even after normalization.
type ResolvedStrings = ReadonlyMap<string, ResolvedStepString> | null;
const forbidden = new Set(['__proto__', 'constructor', 'prototype']);
// A CommonJS config can resolve a workflow for an ESM CaseRunner (or vice versa).
const referencesKey = Symbol.for('@midscene/core/resolved-step-references');
const host = globalThis as typeof globalThis & {
  [referencesKey]?: WeakMap<object, ResolvedStrings>;
};
host[referencesKey] ??= new WeakMap();
const resolvedStepReferences = host[referencesKey];

export function recordResolvedStepReferences(
  target: object,
  fields: ResolvedStrings,
): void {
  resolvedStepReferences.set(target, fields);
}

export function getResolvedStepReferences(
  target: object,
): ResolvedStrings | undefined {
  return resolvedStepReferences.get(target);
}

export function isValidStepName(name: unknown): name is string {
  return (
    typeof name === 'string' &&
    /^[A-Za-z_][A-Za-z0-9_-]*$/.test(name) &&
    !forbidden.has(name)
  );
}

export function isStepReferenceBody(body: string): boolean {
  const name = body.trim();
  return (
    name === 'steps' || name.startsWith('steps.') || name.startsWith('steps[')
  );
}

/** Tokenize authored spans only. Literal text and substituted values are never evaluated. */
export function parseStepReferenceTemplate(text: string): Template | undefined {
  const start = /\$\{\s*steps(?=\s*(?:\??\.|\[|\}|$))/g;
  let parts: Template | undefined;
  let offset = 0;
  for (let match = start.exec(text); match; match = start.exec(text)) {
    const end = text.indexOf('}', start.lastIndex);
    const invalid = () =>
      new WorkflowParseError(
        `Invalid step output reference at offset ${match.index}. Expected steps.<name>.data, with optional property names or non-negative array indices.`,
      );
    if (end === -1) throw invalid();
    const body = text.slice(match.index + 2, end).trim();
    const root = /^steps\.([^.]+)\.data/.exec(body);
    if (!root || !isValidStepName(root[1])) throw invalid();
    const segments: Segment[] = [];
    const segment = /\.([A-Za-z_$][\w$]*)|\[(\d+)\]/y;
    segment.lastIndex = root[0].length;
    while (segment.lastIndex < body.length) {
      const next = segment.exec(body);
      if (!next || forbidden.has(next[1])) throw invalid();
      segments.push(next[1] ?? Number(next[2]));
    }
    parts ??= [];
    if (offset < match.index) parts.push(text.slice(offset, match.index));
    parts.push({
      expression: text.slice(match.index, end + 1),
      name: root[1],
      segments,
    });
    offset = end + 1;
    start.lastIndex = offset;
  }
  if (parts && offset < text.length) parts.push(text.slice(offset));
  return parts;
}

export function collectStepReferenceFields(
  input: Record<string, unknown>,
): StepReferenceField[] {
  const fields: StepReferenceField[] = [];
  const ancestors = new Set<object>();
  const visit = (
    value: unknown,
    path: Segment[],
    record?: ResolvedStepString,
  ) => {
    if (typeof value === 'string') {
      const parts =
        record?.raw === value
          ? record.parts
          : parseStepReferenceTemplate(value);
      if (parts) fields.push({ path, parts });
    } else if (
      value !== null &&
      typeof value === 'object' &&
      !ancestors.has(value)
    ) {
      const array = Array.isArray(value);
      const proto = Object.getPrototypeOf(value);
      if (!array && proto !== null && proto !== Object.prototype) return;
      const records = getResolvedStepReferences(value);
      if (records === null) return;
      ancestors.add(value);
      for (const key of Object.keys(value)) {
        const property = Object.getOwnPropertyDescriptor(value, key)!;
        if ('value' in property)
          visit(
            property.value,
            [...path, array && /^(0|[1-9]\d*)$/.test(key) ? Number(key) : key],
            records?.get(key),
          );
      }
      ancestors.delete(value);
    }
  };
  visit(input, []);
  return fields;
}

const referenceFields = (step: NormalizedStep) =>
  step.stepReferences ?? collectStepReferenceFields(step.input);

export function validateCaseStepReferences(
  steps: readonly NormalizedStep[],
  options: { visible?: ReadonlySet<string>; scope?: string } = {},
): Set<string> {
  const visible = new Set(options.visible);
  for (const [index, step] of steps.entries()) {
    const location = `${options.scope ?? 'steps'}[${index}]`;
    for (const { parts } of referenceFields(step)) {
      for (const part of parts) {
        if (typeof part !== 'string' && !visible.has(part.name)) {
          throw new WorkflowParseError(
            `${location} references step "${part.name}", which is not visible here. Only earlier steps in this scope are available.`,
          );
        }
      }
    }
    const name = step.meta.name;
    if (name !== undefined) {
      if (!isValidStepName(name))
        throw new WorkflowParseError(`Invalid step name at ${location}.`);
      if (visible.has(name))
        throw new WorkflowParseError(
          `Duplicate step name "${name}" at ${location}.`,
        );
      visible.add(name);
    }
  }
  return visible;
}

export function validateWorkflowStepReferences(
  document: CollectedWorkflowDocument,
): void {
  const { beforeAll, beforeEach, afterEach, afterAll } = document.lifecycle;
  const shared = validateCaseStepReferences(beforeAll, { scope: 'beforeAll' });
  const setup = validateCaseStepReferences(beforeEach, {
    visible: shared,
    scope: 'beforeEach',
  });
  for (const item of document.cases) {
    const label = `cases[${item.caseIndex}] "${item.definition.name}"`;
    const visible = validateCaseStepReferences(item.definition.steps, {
      visible: setup,
      scope: `${label} steps`,
    });
    validateCaseStepReferences(afterEach, {
      visible,
      scope: `afterEach for ${label}`,
    });
  }
  validateCaseStepReferences(afterAll, { visible: shared, scope: 'afterAll' });
}

function readReference(
  { name, segments }: StepReference,
  output?: StoredStepOutput,
) {
  const fail = (reason: string): never => {
    throw new StepOutputReferenceError(name, reason);
  };
  if (!output) return fail('the step has not executed');
  if (output.status === 'failed') return fail('the step failed');
  let value = output.data;
  if (value === undefined) return fail('output.data is undefined');
  for (const key of segments) {
    if (typeof key === 'number') {
      if (!Array.isArray(value))
        return fail('an array index requires an array');
      if (key >= value.length)
        return fail(`array index ${key} is out of bounds`);
    }
    if (
      typeof value !== 'object' ||
      value === null ||
      !Object.hasOwn(value, key)
    )
      return fail(`cannot read own property "${key}"`);
    value = (value as Record<Segment, unknown>)[key];
    if (value === undefined)
      return fail('the referenced property is undefined');
  }
  return value;
}

export function resolveStepInput(
  step: NormalizedStep,
  lookup: (name: string) => StoredStepOutput | undefined,
): Record<string, unknown> {
  const fields = referenceFields(step);
  if (fields.length === 0) return step.input;

  const input = { ...step.input };
  for (const { path, parts } of fields) {
    const resolved = parts.map((part) => {
      if (typeof part === 'string') return part;
      const value = readReference(part, lookup(part.name));
      if (parts.length === 1) return value;
      return typeof value === 'object' ? JSON.stringify(value) : String(value);
    });
    // Copy each shared prefix once so retries still see the authored input.
    let source = step.input;
    let target = input;
    for (const key of path.slice(0, -1)) {
      source = source[key] as Record<string, unknown>;
      if (target[key] === source)
        target[key] = Array.isArray(source) ? source.slice() : { ...source };
      target = target[key] as Record<string, unknown>;
    }
    target[path[path.length - 1]] =
      resolved.length === 1 ? resolved[0] : resolved.join('');
  }
  return input;
}
