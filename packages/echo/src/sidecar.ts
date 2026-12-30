import yaml from 'js-yaml';
import { assertValidPoint, validateEchoTargets } from './match';
import type {
  EchoImageSize,
  EchoQueryTarget,
  EchoReferenceAnchor,
} from './types';

export type EchoPointKey = `${number},${number}`;

export function toEchoPointKey([x, y]: readonly [
  number,
  number,
]): EchoPointKey {
  return `${x},${y}`;
}

export interface EchoPointEntry {
  desc?: string;
  query: EchoQueryTarget;
  references?: EchoReferenceAnchor[];
}

export interface EchoFramePoints {
  points: Record<EchoPointKey, EchoPointEntry>;
}

export function findEchoPointEntry(
  frame: EchoFramePoints,
  point: readonly [number, number],
): EchoPointEntry | undefined {
  return frame.points[toEchoPointKey(point)];
}

function assertObject(
  value: unknown,
  label: string,
  fields?: string[],
): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(
      `Invalid Echo frame annotation: expected an object at ${label}`,
    );
  }
  if (fields) {
    const extra = Object.keys(value).find((key) => !fields.includes(key));
    if (extra) {
      throw new Error(
        `Invalid Echo frame annotation: unknown field ${label}.${extra}`,
      );
    }
  }
}

function parseEntry(
  entry: unknown,
  key: string,
  imageSize?: EchoImageSize,
): EchoPointEntry {
  assertObject(entry, key, ['desc', 'query', 'references']);
  const { desc, query, references } = entry;
  if (desc !== undefined && (typeof desc !== 'string' || !desc.trim())) {
    throw new Error(
      `Invalid Echo frame annotation: expected a non-empty description at ${key}.desc`,
    );
  }
  assertObject(query, `${key}.query`, ['bbox', 'control_type']);
  if (Array.isArray(references)) {
    for (const ref of references) {
      assertObject(ref, `${key}.references`, [
        'bbox',
        'control_type',
        'target_is',
      ]);
    }
  }
  const targets = validateEchoTargets(query, references);
  for (const { bbox } of [targets.query, ...targets.references]) {
    assertObject(bbox, `${key}.bbox`, ['x', 'y', 'width', 'height']);
    if (imageSize)
      assertValidPoint(bbox, `BBox origin for "${key}"`, imageSize);
  }
  return {
    query: targets.query,
    ...(references !== undefined && { references: targets.references }),
    ...(desc !== undefined && { desc: desc.trim() }),
  };
}

export function parseEchoFrameObject(
  input: unknown,
  imageSize?: EchoImageSize,
): EchoFramePoints {
  assertObject(input, 'root', ['points']);
  assertObject(input.points, 'points');
  const points: EchoFramePoints['points'] = {};
  for (const [key, entry] of Object.entries(input.points)) {
    const [x, y] = key.split(',').map(Number);
    const pointKey = toEchoPointKey([x, y]);
    assertValidPoint({ x, y }, `Echo coordinate key "${key}"`, imageSize);
    if (key !== pointKey) {
      throw new Error(`Invalid Echo coordinate key "${key}": expected "x,y"`);
    }
    points[pointKey] = parseEntry(entry, key, imageSize);
  }
  return { points };
}

export function parseEchoFrameYaml(
  content: string,
  imageSize?: EchoImageSize,
): EchoFramePoints {
  let doc: unknown;
  try {
    doc = yaml.load(content, { schema: yaml.JSON_SCHEMA });
  } catch (error) {
    throw new Error(
      `Failed to parse Echo frame YAML: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  return parseEchoFrameObject(doc, imageSize);
}
