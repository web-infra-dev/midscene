import yaml from 'js-yaml';
import { z } from 'zod';
import {
  ECHO_CONTROL_TYPES,
  ECHO_SPATIAL_RELATIONS,
  type EchoImageSize,
  type EchoQueryTarget,
  type EchoReferenceAnchor,
} from './types';

export type EchoPointKey = `${number},${number}`;

export function toEchoPointKey([x, y]: readonly [
  number,
  number,
]): EchoPointKey {
  return `${x},${y}`;
}

// Only accept keys that the recorded numeric coordinates can reproduce exactly.
const pointKeySchema = z.string().refine((key) => {
  const [x, y] = key.split(',').map(Number);
  return (
    Number.isFinite(x) &&
    Number.isFinite(y) &&
    x >= 0 &&
    y >= 0 &&
    key === toEchoPointKey([x, y])
  );
}, 'Expected a canonical non-negative coordinate key "x,y"');

const bboxSchema = z
  .object({
    x: z.number().finite().nonnegative(),
    y: z.number().finite().nonnegative(),
    width: z.number().finite().positive(),
    height: z.number().finite().positive(),
  })
  .strict();

const querySchema = z
  .object({
    bbox: bboxSchema,
    control_type: z.enum(ECHO_CONTROL_TYPES),
  })
  .strict();

export interface EchoSidecarEntry {
  desc?: string;
  query: EchoQueryTarget;
  references?: EchoReferenceAnchor[];
}

export interface EchoSidecar {
  schemaVersion: 1;
  points: Record<EchoPointKey, EchoSidecarEntry>;
}

export const echoSidecarEntrySchema = z
  .object({
    desc: z.string().trim().min(1).optional(),
    query: querySchema,
    references: z
      .array(
        querySchema.extend({
          target_is: z.array(z.enum(ECHO_SPATIAL_RELATIONS)).min(1),
        }),
      )
      .optional(),
  })
  .strict();

export const echoSidecarSchema = z
  .object({
    schemaVersion: z.literal(1),
    points: z.record(pointKeySchema, echoSidecarEntrySchema),
  })
  .strict();

export function findEchoSidecarEntry(
  sidecar: EchoSidecar,
  point: readonly [number, number],
): EchoSidecarEntry | undefined {
  return sidecar.points[toEchoPointKey(point)];
}

export function parseEchoSidecarObject(
  input: unknown,
  imageSize?: EchoImageSize,
): EchoSidecar {
  const parsed = echoSidecarSchema.safeParse(input);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'root'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid Echo sidecar: ${detail}`);
  }
  const sidecar = parsed.data;
  if (imageSize) {
    const { width, height } = imageSize;
    for (const [key, entry] of Object.entries(sidecar.points)) {
      const [x, y] = key.split(',').map(Number);
      if (x >= width || y >= height) {
        throw new Error(
          `Point "${key}" is outside image bounds (${width}x${height})`,
        );
      }
      for (const { bbox } of [entry.query, ...(entry.references ?? [])]) {
        if (bbox.x >= width || bbox.y >= height) {
          throw new Error(
            `BBox origin for "${key}" is outside image bounds (${width}x${height})`,
          );
        }
      }
    }
  }
  return sidecar;
}

export function parseEchoSidecarYaml(
  content: string,
  imageSize?: EchoImageSize,
): EchoSidecar {
  let doc: unknown;
  try {
    doc = yaml.load(content, { schema: yaml.JSON_SCHEMA });
  } catch (error) {
    throw new Error(
      `Failed to parse Echo sidecar YAML: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  return parseEchoSidecarObject(doc, imageSize);
}
