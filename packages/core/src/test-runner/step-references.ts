import {
  StepOutputReferenceError,
  WorkflowParseError,
  reportableStepError,
} from './errors';
import type { CollectedWorkflowDocument, NormalizedStep } from './parser/types';
import {
  REDACTED,
  objectPath,
  sanitizeReportValue,
} from './reporting/sanitize';
import type { StoredStepOutput } from './step-outputs';

type Segment = string | number;

interface StepReference {
  expression: string;
  id: string;
  root: 'data' | 'summary';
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

export function isValidStepId(id: unknown): id is string {
  return (
    typeof id === 'string' &&
    /^[A-Za-z_][A-Za-z0-9_-]*$/.test(id) &&
    !forbidden.has(id)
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
  const start = /\$\{\s*steps(?=\.|\[|\s*(?:\}|$))/g;
  let parts: Template | undefined;
  let offset = 0;
  for (let match = start.exec(text); match; match = start.exec(text)) {
    const end = text.indexOf('}', start.lastIndex);
    const invalid = () =>
      new WorkflowParseError(
        `Invalid step output reference at offset ${match.index}. Expected steps.<id>.data or steps.<id>.summary, with property names or non-negative array indices under data.`,
      );
    if (end === -1) throw invalid();
    const body = text.slice(match.index + 2, end).trim();
    const root = /^steps\.([A-Za-z_][\w-]*)\.(data|summary)/.exec(body);
    if (!root || !isValidStepId(root[1])) throw invalid();
    const segments: Segment[] = [];
    const segment = /\.([A-Za-z_$][\w$]*)|\[(\d+)\]/y;
    segment.lastIndex = root[0].length;
    while (segment.lastIndex < body.length) {
      const next = segment.exec(body);
      if (!next || root[2] === 'summary' || forbidden.has(next[1]))
        throw invalid();
      segments.push(next[1] ?? Number(next[2]));
    }
    parts ??= [];
    if (offset < match.index) parts.push(text.slice(offset, match.index));
    parts.push({
      expression: text.slice(match.index, end + 1),
      id: root[1],
      root: root[2] as StepReference['root'],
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
        if (typeof part !== 'string' && !visible.has(part.id)) {
          throw new WorkflowParseError(
            `${location} references step "${part.id}", which is not visible here. Only earlier steps in this scope are available.`,
          );
        }
      }
    }
    const id = step.meta.id;
    if (id !== undefined) {
      if (!isValidStepId(id))
        throw new WorkflowParseError(`Invalid step id at ${location}.`);
      if (visible.has(id))
        throw new WorkflowParseError(
          `Duplicate step id "${id}" at ${location}.`,
        );
      visible.add(id);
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
  { id, root, segments }: StepReference,
  output?: StoredStepOutput,
) {
  const fail = (reason: string): never => {
    throw reportableStepError(() => new StepOutputReferenceError(id, reason));
  };
  if (!output) return fail('the step has not executed');
  if (output.status === 'failed') return fail('the step failed');
  let value = output[root];
  if (value === undefined) return fail(`output.${root} is undefined`);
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
  return { value, sensitive: output.sensitive };
}

function cloneInput<T>(
  value: T,
  forReport = false,
  seen = new WeakMap<object, object>(),
): T {
  if (typeof value !== 'object' || value === null) {
    if (forReport && (typeof value === 'function' || typeof value === 'bigint'))
      return sanitizeReportValue(value).value as T;
    return value;
  }
  if (
    !forReport &&
    getResolvedStepReferences(value) === null &&
    Object.isFrozen(value)
  )
    return value;
  const array = Array.isArray(value);
  const proto = Object.getPrototypeOf(value);
  if (!array && proto !== Object.prototype && proto !== null) {
    if (!forReport) return value;
    return sanitizeReportValue(value).value as T;
  }
  const existing = seen.get(value);
  if (existing)
    return (forReport ? '[Unsupported circular value]' : existing) as T;
  const copy = array ? new Array(value.length) : Object.create(proto);
  seen.set(value, copy);
  for (const key of Reflect.ownKeys(value)) {
    if (!Object.prototype.propertyIsEnumerable.call(value, key)) continue;
    Object.defineProperty(copy, key, {
      value: cloneInput(Reflect.get(value, key), forReport, seen),
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
  if (forReport) seen.delete(value);
  return copy as T;
}

function setField(
  copy: Record<string, unknown>,
  path: Segment[],
  value: unknown,
) {
  for (const key of path.slice(0, -1))
    copy = copy[key] as Record<string, unknown>;
  copy[path[path.length - 1]] = value;
}

export function redactStepInput(input: Record<string, unknown>) {
  const keys = Reflect.ownKeys(input).filter((key) =>
    Object.prototype.propertyIsEnumerable.call(input, key),
  );
  return {
    reportInput: Object.fromEntries(keys.map((key) => [key, REDACTED])),
    ...(keys.length ? { inputRedactedPaths: ['$'] } : {}),
  };
}

export function resolveStepInput(
  step: NormalizedStep,
  lookup: (id: string) => StoredStepOutput | undefined,
) {
  const fields = referenceFields(step);
  if (!fields.length && !step.meta.sensitive)
    return { resolvedInput: step.input, reportInput: step.input };
  const resolvedInput = cloneInput(step.input);
  const reportInput = step.meta.sensitive
    ? undefined
    : cloneInput(resolvedInput, true);
  const inputRedactedPaths: string[] = [];
  for (const { path, parts } of fields) {
    let sensitive = false;
    const resolved: unknown[] = [];
    const reported: unknown[] = [];
    for (const part of parts) {
      if (typeof part === 'string') {
        resolved.push(part);
        reported.push(part);
      } else {
        const ref = readReference(part, lookup(part.id));
        const value =
          parts.length === 1
            ? ref.value
            : typeof ref.value === 'object'
              ? JSON.stringify(ref.value)
              : String(ref.value);
        sensitive ||= ref.sensitive;
        resolved.push(value);
        reported.push(ref.sensitive ? REDACTED : value);
      }
    }
    setField(
      resolvedInput,
      path,
      parts.length === 1 ? resolved[0] : resolved.join(''),
    );
    if (!reportInput) continue;
    setField(
      reportInput,
      path,
      parts.length === 1 ? cloneInput(reported[0], true) : reported.join(''),
    );
    if (sensitive)
      inputRedactedPaths.push(
        path.reduce<string>(
          (p, key) =>
            typeof key === 'number' ? `${p}[${key}]` : objectPath(p, key),
          '$',
        ),
      );
  }
  if (!reportInput) return { resolvedInput, ...redactStepInput(step.input) };
  return { resolvedInput, reportInput, inputRedactedPaths };
}
