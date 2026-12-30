import path from 'node:path';
import { type EchoFramePoints, parseEchoFrameObject } from '@midscene/echo';
import yaml from 'js-yaml';
import { z } from 'zod';

const nonBlankString = z
  .string()
  .min(1)
  .refine((val) => val.trim().length > 0, {
    message: 'String must not be blank',
  });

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
    title: nonBlankString,
    instruction: nonBlankString,
    steps: z.array(replayBookStepSchema).min(1),
    echo: plainRecordSchema.optional(),
  })
  .strict();

export type ReplayBookStepFrames = z.infer<typeof replayBookStepFramesSchema>;
export type ReplayBookStep = z.infer<typeof replayBookStepSchema>;
export interface ReplayBook {
  schemaVersion: 1;
  title: string;
  instruction: string;
  steps: ReplayBookStep[];
  echo?: Record<string, EchoFramePoints>;
}

export function parseReplayBookObject(input: unknown): ReplayBook {
  const parsed = replayBookSchema.safeParse(input);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'root'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid ReplayBook: ${detail}`);
  }
  let echo: Record<string, EchoFramePoints> | undefined;
  if (parsed.data.echo !== undefined) {
    echo = {};
    for (const [frameKey, rawEntry] of Object.entries(parsed.data.echo)) {
      if (!frameKey.trim()) {
        throw new Error('Invalid ReplayBook: echo frame key must not be blank');
      }
      try {
        echo[frameKey] = parseEchoFrameObject(rawEntry);
      } catch (error) {
        throw new Error(
          `Invalid ReplayBook echo["${frameKey}"]: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        );
      }
    }
  }
  return {
    schemaVersion: 1,
    title: parsed.data.title,
    instruction: parsed.data.instruction,
    steps: parsed.data.steps,
    ...(echo !== undefined ? { echo } : {}),
  };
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

export function stringifyReplayBookYaml(book: ReplayBook): string {
  const validated = parseReplayBookObject(book);
  return yaml.dump(validated, {
    indent: 2,
    lineWidth: 120,
    noCompatMode: true,
    noRefs: true,
  });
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
