import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { buildRecordingBrief } from './brief';
import {
  TRACE_VERSION,
  type Trace,
  type TraceEvent,
  type TraceMeta,
} from './trace';
import { writeJsonFile } from './trace-io';

/** Salvage already delivered evidence after disconnect, never reconstruct user actions. */
export function recoverTrace(source: string, destination: string): string {
  const root = resolve(source);
  const output = resolve(destination);
  const meta = JSON.parse(
    readFileSync(join(root, 'trace.json'), 'utf8'),
  ) as TraceMeta;
  const failure = JSON.parse(
    readFileSync(join(root, 'failure.json'), 'utf8'),
  ).error;
  if (
    meta.version !== TRACE_VERSION ||
    meta.status !== 'incomplete' ||
    typeof failure !== 'string' ||
    !/Browser disconnected/.test(failure)
  )
    throw new Error(
      'Recovery requires an incomplete trace with a browser disconnect failure; inspect other failures manually',
    );
  const events: TraceEvent[] = readFileSync(join(root, 'events.jsonl'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  if (!events.length) throw new Error('No recorded events to recover');
  const frames: Record<string, string> = {};
  for (const event of events) {
    for (const id of [
      event.before,
      event.type === 'effect' ? event.after : undefined,
    ]) {
      if (!id) continue;
      if (!/^f\d+$/.test(id))
        throw new Error(`Invalid recorded frame id: ${id}`);
      // Verify all referenced files before creating output. Missing evidence is an error.
      readFileSync(join(root, 'frames', `${id}.jpg`));
      frames[id] = `frames/${id}.jpg`;
    }
  }
  const trace: Trace = {
    meta: {
      version: TRACE_VERSION,
      id: randomUUID(),
      platform: 'web',
      capture: 'native',
      status: 'complete',
      termination: 'recovered',
      start: meta.start,
      startedAt: meta.startedAt,
      collector: '@midscene/web/recorder',
      recovery: { sourceId: meta.id, failure },
      limitations: [
        ...meta.limitations,
        'Recovered from delivered events after disconnect; buffered input and final capture are unavailable. Review business coverage before authoring.',
        'Original frame timestamps and page mapping were not persisted; none are inferred.',
      ],
    },
    events,
    frames,
  };
  mkdirSync(output); // Never overwrite or modify the original recording.
  writeJsonFile(join(output, 'trace.json'), {
    ...trace.meta,
    status: 'incomplete',
    frames,
  });
  try {
    mkdirSync(join(output, 'frames'));
    for (const file of Object.values(frames))
      copyFileSync(join(root, file), join(output, file));
    copyFileSync(join(root, 'events.jsonl'), join(output, 'events.jsonl'));
    writeFileSync(join(output, 'brief.md'), buildRecordingBrief(trace));
    writeJsonFile(join(output, 'trace.json'), { ...trace.meta, frames });
  } catch (error) {
    writeJsonFile(join(output, 'failure.json'), { error: String(error) });
    throw error;
  }
  return output;
}
