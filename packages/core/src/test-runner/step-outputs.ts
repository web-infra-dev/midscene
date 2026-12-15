import { NodeExecutionError } from './errors';

export interface StoredStepOutput {
  readonly id: string;
  readonly node: string;
  readonly status: 'success' | 'failed';
  readonly sensitive: boolean;
  readonly summary?: string;
  readonly data?: unknown;
}

export type StepOutputStore = Map<string, StoredStepOutput>;
export const MAX_STEP_OUTPUT_BYTES = 1024 * 1024;

const encoder = new TextEncoder();
const invalid = new TypeError(
  'Named step output.data must be JSON-serializable with finite numbers.',
);
const tooLarge = new RangeError(
  `Named step output.data exceeds the 1 MiB (${MAX_STEP_OUTPUT_BYTES} bytes) limit.`,
);

/** Clone only JSON values and charge their serialized UTF-8 size as we go. */
export function snapshotStepData(node: string, data: unknown): unknown {
  const ancestors = new Set<object>();
  let remaining = MAX_STEP_OUTPUT_BYTES;
  const charge = (bytes: number) => {
    remaining -= bytes;
    if (remaining < 0) throw tooLarge;
  };
  const chargeScalar = (value: string | number | boolean | null) => {
    if (typeof value === 'string' && value.length > remaining) throw tooLarge;
    charge(encoder.encode(JSON.stringify(value)).length);
  };

  const copy = (value: unknown): unknown => {
    if (
      value === null ||
      typeof value === 'string' ||
      typeof value === 'boolean' ||
      (typeof value === 'number' && Number.isFinite(value))
    ) {
      chargeScalar(value);
      return value;
    }
    if (typeof value !== 'object' || ancestors.has(value)) throw invalid;
    const array = Array.isArray(value);
    const prototype = Object.getPrototypeOf(value);
    if (
      array
        ? prototype !== Array.prototype
        : prototype !== null && prototype !== Object.prototype
    )
      throw invalid;
    ancestors.add(value);
    const keys = Reflect.ownKeys(value);
    if (array && keys.length !== value.length + 1) throw invalid;
    charge(2); // Brackets.
    let entries = 0;
    const result: unknown[] | Record<string, unknown> = array ? [] : {};
    for (const key of keys) {
      if (array && key === 'length') continue;
      if (typeof key !== 'string') throw invalid;
      const property = Object.getOwnPropertyDescriptor(value, key)!;
      if (!property.enumerable || !('value' in property)) throw invalid;
      if (!array && property.value === undefined) continue;
      if (entries++ > 0) charge(1); // Comma.
      if (Array.isArray(result)) {
        if (key !== String(result.length)) throw invalid;
        result.push(copy(property.value));
      } else {
        chargeScalar(key);
        charge(1); // Colon.
        Object.defineProperty(result, key, {
          value: copy(property.value),
          enumerable: true,
        });
      }
    }
    ancestors.delete(value);
    return Object.freeze(result);
  };

  try {
    return copy(data);
  } catch (error) {
    // A proxy can throw arbitrary user data. Publish only our own diagnostics.
    const reason = error === tooLarge ? tooLarge.message : invalid.message;
    throw new NodeExecutionError(
      node,
      new TypeError(
        `${reason} Use Project context or pass a file path for other values.`,
      ),
    );
  }
}
