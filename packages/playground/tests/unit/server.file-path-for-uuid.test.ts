import { join } from 'node:path';
import { expect, it } from '@rstest/core';
import { PlaygroundServer } from '../../src/server';

const server = new PlaygroundServer({} as any);
it.each([
  'abc-123-def',
  'a1b2c3d4',
  '550e8400-e29b-41d4-a716-446655440000',
  'ABCDEF',
  'test-uuid-123',
])('resolves valid context ID %s within the temporary directory', (id) => {
  expect(server.filePathForUuid(id)).toBe(join(server.tmpDir, `${id}.json`));
});
it.each([
  '../etc/passwd',
  '..\\windows\\system32',
  'foo/../bar',
  '..',
  'test.json',
  'test/path',
  'test:name',
  'test name',
  'test\nname',
  'test\x00name',
  '',
])('rejects invalid context ID %s', (id) => {
  expect(() => server.filePathForUuid(id)).toThrow('Invalid uuid format');
});
