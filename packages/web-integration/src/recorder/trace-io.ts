import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { TRACE_VERSION, type Trace, type TraceMeta } from './trace';

/** Publish metadata last so incomplete recordings cannot appear complete. */
export function writeJsonFile(path: string, value: unknown) {
  const temporary = `${path}.tmp`;
  writeFileSync(temporary, JSON.stringify(value, null, 2));
  renameSync(temporary, path);
}

export function readTrace(directory: string): Trace & { directory: string } {
  const root = resolve(directory);
  const { frames, ...meta } = JSON.parse(
    readFileSync(join(root, 'trace.json'), 'utf8'),
  ) as TraceMeta & { frames: Record<string, string> };
  if (meta.version !== TRACE_VERSION)
    throw new Error(`Unsupported trace version ${meta.version}`);
  if (meta.status !== 'complete')
    throw new Error(
      'Recording is incomplete; inspect events.jsonl and failure.json before retrying',
    );
  const events = readFileSync(join(root, 'events.jsonl'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  return { directory: root, meta, frames, events };
}
