import { imageInfoOfBase64 } from '@midscene/shared/img';
import addFormats from 'ajv-formats';
import Ajv2020 from 'ajv/dist/2020.js';
import { Parser } from 'htmlparser2';
import {
  $defs,
  $schema,
  additionalProperties,
  properties,
  required,
  type,
} from './roadbook.schema.json';

export type RoadbookPoint = [number, number];
export interface RoadbookSnapshot {
  screenshotRef: string;
  capturedAt?: number;
}
export interface RoadbookScreenshot {
  width: number;
  height: number;
  dataUrl: string;
}
export interface RoadbookStep {
  id: number;
  /** A self-contained instruction for recovering just this step. */
  desc: string;
  /** Follows Midscene PlanningAction / ActionSpace. Locator fields contain RoadbookPoint tuples. */
  action: { type: string; param?: Record<string, unknown> };
  before: RoadbookSnapshot;
  after: RoadbookSnapshot;
}
export interface Roadbook {
  schemaVersion: 1;
  meta: {
    title: string;
    createdAt: string;
    updatedAt?: string;
    platform?: string;
  };
  task: { prompt: string };
  steps: RoadbookStep[];
  screenshots: Record<string, RoadbookScreenshot>;
}
const ajv = new Ajv2020({ strict: true, allErrors: true });
addFormats(ajv);
const validate = ajv.compile<Roadbook>({
  $schema,
  $defs,
  type,
  required,
  additionalProperties,
  properties,
});
export function assertRoadbookPoint(
  value: unknown,
  image: RoadbookScreenshot,
  field: string,
): asserts value is RoadbookPoint {
  if (
    !Array.isArray(value) ||
    value.length !== 2 ||
    !value.every(Number.isFinite) ||
    value[0] < 0 ||
    value[1] < 0 ||
    value[0] >= image.width ||
    value[1] >= image.height
  ) {
    throw new Error(
      `Invalid roadbook point for ${field}: expected [x, y] inside the before screenshot`,
    );
  }
}
export const roadbookSchema = {
  parse(input: unknown): Roadbook {
    if (!validate(input)) {
      throw new Error(`Invalid roadbook: ${ajv.errorsText(validate.errors)}`);
    }
    if (
      input.meta.updatedAt &&
      Date.parse(input.meta.updatedAt) < Date.parse(input.meta.createdAt)
    ) {
      throw new Error('Roadbook updatedAt must not precede createdAt');
    }
    const ids = new Set<number>();
    for (const step of input.steps) {
      if (ids.has(step.id)) {
        throw new Error(`Duplicate roadbook step ID: ${step.id}`);
      }
      ids.add(step.id);
      for (const phase of [step.before, step.after]) {
        if (!Object.hasOwn(input.screenshots, phase.screenshotRef)) {
          throw new Error(
            `Missing roadbook screenshot: ${phase.screenshotRef}`,
          );
        }
      }
    }
    return input;
  },
};

/** Parse only the stable data entry, never the presentation DOM or scripts. */
export function parseRoadbookHtml(html: string): Roadbook {
  const entries: string[][] = [];
  const active: { parts?: string[] } = {};
  const parser = new Parser({
    onopentag(name, attrs) {
      if (name === 'script' && attrs.id === 'story-data') {
        if (attrs.type !== 'application/json') {
          throw new Error(
            'Roadbook story-data must have type application/json',
          );
        }
        const parts: string[] = [];
        entries.push(parts);
        active.parts = parts;
      }
    },
    ontext(text) {
      active.parts?.push(text);
    },
    onclosetag(name) {
      if (name === 'script') {
        active.parts = undefined;
      }
    },
  });
  parser.end(html);
  if (entries.length !== 1) {
    throw new Error('Roadbook must contain exactly one story-data entry');
  }
  return roadbookSchema.parse(JSON.parse(entries[0].join('')));
}
export async function validateRoadbookImages(story: Roadbook): Promise<void> {
  for (const image of Object.values(story.screenshots)) {
    const size = await imageInfoOfBase64(image.dataUrl);
    if (size.width !== image.width || size.height !== image.height) {
      throw new Error('Roadbook screenshot dimensions do not match image data');
    }
  }
}
