import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from '@rstest/core';
import { recoverTrace } from '../../../src/recorder/recover';
import { readTrace } from '../../../src/recorder/trace-io';

it('recovers delivered references without modifying source or inventing frame metadata', () => {
  const root = mkdtempSync(join(tmpdir(), 'recover-'));
  try {
    const source = join(root, 'source');
    mkdirSync(join(source, 'frames'), { recursive: true });
    const meta = {
      version: 1,
      id: 'original',
      status: 'incomplete',
      start: { screen: 'https://example.com', size: [0, 0] },
      limitations: [],
    };
    writeFileSync(join(source, 'trace.json'), JSON.stringify(meta));
    writeFileSync(
      join(source, 'failure.json'),
      JSON.stringify({ error: 'Error: Browser disconnected during recording' }),
    );
    const events =
      '{"id":"1","type":"pointer","phase":"down","before":"f1","t":123,"x":10,"y":10}\n';
    writeFileSync(join(source, 'events.jsonl'), events);
    writeFileSync(join(source, 'frames/f1.jpg'), 'original bytes');
    writeFileSync(join(source, 'frames/f99.jpg'), 'unreferenced');
    const out = join(root, 'recovered');
    recoverTrace(source, out);
    const trace = readTrace(out);
    expect(trace.meta.termination).toBe('recovered');
    expect(trace.meta.recovery?.sourceId).toBe('original');
    expect(trace.meta.frameMeta).toBeUndefined();
    expect(trace.meta.end).toBeUndefined();
    expect(trace.frames).toEqual({ f1: 'frames/f1.jpg' });
    expect(readFileSync(join(out, 'events.jsonl'), 'utf8')).toBe(events);
    expect(readFileSync(join(source, 'trace.json'), 'utf8')).toBe(
      JSON.stringify(meta),
    );
    expect(() => recoverTrace(source, out)).toThrow();
    writeFileSync(
      join(source, 'events.jsonl'),
      events.replace('f1', '../other'),
    );
    expect(() => recoverTrace(source, join(root, 'invalid'))).toThrow(
      'Invalid recorded frame',
    );
    writeFileSync(join(source, 'failure.json'), '{"error":"disk full"}');
    expect(() => recoverTrace(source, join(root, 'disk'))).toThrow(
      'inspect other failures',
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
