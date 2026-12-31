import { describe, expect, it } from '@rstest/core';
import {
  findEchoPointEntry,
  parseEchoFrameObject,
  parseEchoFrameYaml,
  toEchoPointKey,
} from '../src';

describe('Echo frame annotations', () => {
  it('uses exact coordinate keys even for overlapping boxes and fractional points', () => {
    const frame = parseEchoFrameYaml(`
points:
  "0,0":
    query: { bbox: { x: 0, y: 0, width: 20, height: 20 }, control_type: icon }
  "1.5,2":
    query: { bbox: { x: 0, y: 0, width: 30, height: 30 }, control_type: button }
`);
    expect(findEchoPointEntry(frame, [1.5, 2])?.query.control_type).toBe(
      'button',
    );
    expect(findEchoPointEntry(frame, [0, 0])?.query.control_type).toBe('icon');
    expect(findEchoPointEntry(frame, [1, 2])).toBeUndefined();
  });

  it('rejects duplicate and noncanonical keys and legacy metadata', () => {
    const entry =
      'query: { bbox: { x: 0, y: 0, width: 1, height: 1 }, control_type: icon }';
    const header = 'points:\n';
    const line = `  "0,0": { ${entry} }\n`;
    expect(() => parseEchoFrameYaml(header + line + line)).toThrow(
      /duplicated mapping key/,
    );
    for (const key of ['01,2', '1, 2', '-1,2', '1,2,3', 'NaN,0']) {
      expect(() =>
        parseEchoFrameYaml(header + line.replace('0,0', key)),
      ).toThrow(/coordinate key/);
    }
    expect(() =>
      parseEchoFrameYaml(`schemaVersion: 1\n${header}${line}`),
    ).toThrow(/Invalid Echo frame annotation/);
    expect(() =>
      parseEchoFrameYaml(`${header}${line}image: {}\ntargets: []`),
    ).toThrow(/Invalid Echo frame annotation/);
  });

  it('validates object entries and optional screenshot bounds without Core', () => {
    const key = toEchoPointKey([10, 20]);
    const query = {
      bbox: { x: 8, y: 18, width: 4, height: 4 },
      control_type: 'icon',
    };
    const data = { points: { [key]: { query } } };
    expect(findEchoPointEntry(parseEchoFrameObject(data), [10, 20])).toEqual({
      query,
    });
    expect(() => parseEchoFrameObject(data, { width: 10, height: 30 })).toThrow(
      'outside image bounds',
    );
  });

  it('checks target fields with the same rules as Echo requests', () => {
    const bbox = { x: 0, y: 0, width: 2, height: 2 };
    const query = { bbox, control_type: 'button' };
    const parse = (entry: unknown) =>
      parseEchoFrameObject({ points: { '1,1': entry } });
    expect(parse({ query, desc: '  Submit  ' }).points['1,1'].desc).toBe(
      'Submit',
    );
    for (const entry of [
      null,
      { query, desc: ' ' },
      { query, point: [1, 1] },
      { query: { ...query, control_type: 'unknown' } },
      { query: { ...query, bbox: { ...bbox, width: 0 } } },
      { query: { ...query, bbox: { ...bbox, extra: true } } },
      { query, references: null },
      { query, references: [{ ...query, target_is: [] }] },
      { query, references: [{ ...query, target_is: ['nearby'] }] },
    ]) {
      expect(() => parse(entry)).toThrow();
    }
  });
});
