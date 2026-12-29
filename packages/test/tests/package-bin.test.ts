import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from '@rstest/core';
const packageRoot = join(__dirname, '..');
it('publishes only the midscene-test bin', () => {
  const packageJson = JSON.parse(
    readFileSync(join(packageRoot, 'package.json'), 'utf8'),
  );

  expect(packageJson.bin).toEqual({
    'midscene-test': './bin/midscene-test',
  });
  expect(existsSync(join(packageRoot, 'bin', 'midscene-workflow'))).toBe(false);
});
