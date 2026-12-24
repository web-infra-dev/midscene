import { NodeExecutionError } from './errors';

export interface StoredStepOutput {
  readonly name: string;
  readonly node: string;
  readonly status: 'success' | 'failed';
  readonly data?: unknown;
}

export type StepOutputStore = Map<string, StoredStepOutput>;

export function snapshotStepData(node: string, data: unknown): unknown {
  try {
    return structuredClone(data);
  } catch {
    throw new NodeExecutionError(
      node,
      new TypeError(
        'Named step output.data must be cloneable data. Use Project context for non-cloneable values like live handles or functions.',
      ),
    );
  }
}

export function cloneStepData<T>(value: T): T {
  return typeof value === 'object' && value !== null
    ? structuredClone(value)
    : value;
}
