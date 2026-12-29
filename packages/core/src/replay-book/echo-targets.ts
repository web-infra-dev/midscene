import {
  ECHO_CONTROL_TYPES,
  ECHO_SPATIAL_RELATIONS,
  type EchoBbox,
  type EchoQueryTarget,
  type EchoReferenceAnchor,
} from '@midscene/echo';
import yaml from 'js-yaml';
import { z } from 'zod';

const SHA256_HEX_PATTERN = /^[a-fA-F0-9]{64}$/;

const nonBlankTrimmedString = z
  .string()
  .min(1)
  .transform((val) => val.trim())
  .refine((val) => val.length > 0, {
    message: 'String must not be blank',
  });

const echoBboxSchema = z
  .object({
    x: z.number().finite().nonnegative(),
    y: z.number().finite().nonnegative(),
    width: z.number().finite().positive(),
    height: z.number().finite().positive(),
  })
  .strict();

const echoControlTypeSchema = z.enum(ECHO_CONTROL_TYPES);
const echoSpatialRelationSchema = z.enum(ECHO_SPATIAL_RELATIONS);

export const echoFrameReferenceSchema = z
  .object({
    bbox: echoBboxSchema,
    control_type: echoControlTypeSchema,
    target_is: z.array(echoSpatialRelationSchema).min(1),
    desc: nonBlankTrimmedString.optional(),
  })
  .strict();

export const echoFrameTargetSchema = z
  .object({
    desc: nonBlankTrimmedString,
    query: z
      .object({
        bbox: echoBboxSchema,
        control_type: echoControlTypeSchema,
      })
      .strict(),
    references: z.array(echoFrameReferenceSchema).optional().default([]),
  })
  .strict();

export const echoFrameTargetsSchema = z
  .object({
    schemaVersion: z.literal(1),
    image: z
      .object({
        file: nonBlankTrimmedString,
        width: z.number().int().positive(),
        height: z.number().int().positive(),
        capturedAt: z.number().finite().nonnegative().optional(),
        sha256: z
          .string()
          .regex(SHA256_HEX_PATTERN, 'Expected a 64-character hex string')
          .transform((val) => val.toLowerCase())
          .optional(),
      })
      .strict(),
    targets: z.array(echoFrameTargetSchema),
  })
  .strict();

export type EchoFrameReference = z.infer<typeof echoFrameReferenceSchema>;
export interface EchoFrameTarget {
  desc: string;
  query: EchoQueryTarget;
  references: EchoFrameReference[];
}
export type EchoFrameImageMeta = z.infer<
  typeof echoFrameTargetsSchema
>['image'];
export interface EchoFrameTargets {
  schemaVersion: 1;
  image: EchoFrameImageMeta;
  targets: EchoFrameTarget[];
}

function assertBboxInsideImage(
  bbox: EchoBbox,
  width: number,
  height: number,
  label: string,
): void {
  if (bbox.x >= width || bbox.y >= height) {
    throw new Error(
      `Invalid ${label}: origin (${bbox.x}, ${bbox.y}) is outside image bounds (${width}x${height})`,
    );
  }
}

export function parseEchoFrameTargetsObject(input: unknown): EchoFrameTargets {
  const parsed = echoFrameTargetsSchema.safeParse(input);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'root'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid Echo targets file: ${detail}`);
  }
  const { image, targets } = parsed.data;
  targets.forEach((target, index) => {
    assertBboxInsideImage(
      target.query.bbox,
      image.width,
      image.height,
      `targets[${index}].query.bbox`,
    );
    target.references.forEach((ref, refIndex) => {
      assertBboxInsideImage(
        ref.bbox,
        image.width,
        image.height,
        `targets[${index}].references[${refIndex}].bbox`,
      );
    });
  });
  return parsed.data;
}

export function parseEchoFrameTargetsYaml(
  yamlContent: string,
): EchoFrameTargets {
  let doc: unknown;
  try {
    doc = yaml.load(yamlContent, { schema: yaml.JSON_SCHEMA });
  } catch (error) {
    throw new Error(
      `Failed to parse Echo targets YAML: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  return parseEchoFrameTargetsObject(doc);
}

function isPointInsideBbox(
  point: readonly [number, number],
  bbox: EchoBbox,
): boolean {
  const [px, py] = point;
  return (
    px >= bbox.x &&
    px <= bbox.x + bbox.width &&
    py >= bbox.y &&
    py <= bbox.y + bbox.height
  );
}

/**
 * Resolve which precompiled BBox target on a screenshot contains the recorded
 * click point `[x, y]`. When nested controls overlap (e.g. a button inside a
 * card), the tightest (smallest-area) containing BBox wins; equal-area ties
 * break by closest BBox center.
 */
export function resolveEchoTargetForPoint(
  frameTargets: EchoFrameTargets,
  point: readonly [number, number],
): EchoFrameTarget | undefined {
  let best:
    | { target: EchoFrameTarget; area: number; distanceSq: number }
    | undefined;

  for (const target of frameTargets.targets) {
    const { bbox } = target.query;
    if (!isPointInsideBbox(point, bbox)) continue;
    const area = bbox.width * bbox.height;
    const centerX = bbox.x + bbox.width / 2;
    const centerY = bbox.y + bbox.height / 2;
    const distanceSq = (point[0] - centerX) ** 2 + (point[1] - centerY) ** 2;

    if (
      !best ||
      area < best.area ||
      (area === best.area && distanceSq < best.distanceSq)
    ) {
      best = { target, area, distanceSq };
    }
  }

  return best?.target;
}

export function toEchoReferenceAnchors(
  references: readonly EchoFrameReference[],
): EchoReferenceAnchor[] {
  return references.map(({ bbox, control_type, target_is }) => ({
    bbox: { ...bbox },
    control_type,
    target_is: [...target_is],
  }));
}
