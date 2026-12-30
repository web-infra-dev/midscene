import path from 'node:path';
import yaml from 'js-yaml';
import { z } from 'zod';

const ISO_DATETIME_WITH_TZ =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

const nonBlankString = z
  .string()
  .min(1)
  .refine((val) => val.trim().length > 0, {
    message: 'String must not be blank',
  });

const isoDateTimeString = z
  .string()
  .refine(
    (val) => ISO_DATETIME_WITH_TZ.test(val) && !Number.isNaN(Date.parse(val)),
    {
      message: 'Expected an ISO 8601 date-time string with timezone',
    },
  );

const SUPPORTED_IMAGE_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};

const plainRecordSchema = z
  .record(z.string(), z.unknown())
  .refine((val) => !Array.isArray(val), {
    message: 'Expected a key-value parameter object',
  });

export const replayBookStepFramesSchema = z
  .object({
    before: nonBlankString,
    after: nonBlankString,
  })
  .strict();

export const replayBookStepSchema = z
  .object({
    action: nonBlankString,
    // Human-readable note only. Replay and planning ignore it.
    desc: z.string().optional(),
    param: plainRecordSchema.optional(),
    frames: replayBookStepFramesSchema,
  })
  .strict();

export const replayBookSchema = z
  .object({
    schemaVersion: z.literal(1),
    meta: z
      .object({
        title: nonBlankString,
        createdAt: isoDateTimeString,
        updatedAt: isoDateTimeString.optional(),
        platform: nonBlankString.optional(),
      })
      .strict(),
    task: z
      .object({
        prompt: nonBlankString,
      })
      .strict(),
    steps: z.array(replayBookStepSchema).min(1),
  })
  .strict();

export type ReplayBookStepFrames = z.infer<typeof replayBookStepFramesSchema>;
export type ReplayBookStep = z.infer<typeof replayBookStepSchema>;
export type ReplayBook = z.infer<typeof replayBookSchema>;
export type ReplayBookMeta = ReplayBook['meta'];
export type ReplayBookTask = ReplayBook['task'];

export function parseReplayBookObject(input: unknown): ReplayBook {
  const parsed = replayBookSchema.safeParse(input);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'root'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid ReplayBook: ${detail}`);
  }
  const { createdAt, updatedAt } = parsed.data.meta;
  if (updatedAt && Date.parse(updatedAt) < Date.parse(createdAt)) {
    throw new Error(
      'ReplayBook meta.updatedAt must not precede meta.createdAt',
    );
  }
  return parsed.data;
}

export function parseReplayBookYaml(yamlContent: string): ReplayBook {
  let doc: unknown;
  try {
    doc = yaml.load(yamlContent, { schema: yaml.JSON_SCHEMA });
  } catch (error) {
    throw new Error(
      `Failed to parse ReplayBook YAML: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  return parseReplayBookObject(doc);
}

export function getImageMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  const mime = SUPPORTED_IMAGE_MIME[ext];
  if (!mime) {
    throw new Error(
      `Unsupported ReplayBook frame format "${ext || filePath}": expected .png, .jpg, .jpeg, or .webp`,
    );
  }
  return mime;
}

export function deriveEchoSidecarPath(imageFilePath: string): string {
  getImageMimeType(imageFilePath);
  const ext = path.extname(imageFilePath);
  return `${imageFilePath.slice(0, -ext.length)}.echo.yaml`;
}
