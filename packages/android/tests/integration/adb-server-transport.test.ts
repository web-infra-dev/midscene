import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from '@rstest/core';
const execFileAsync = promisify(execFile);
const rejectionFixturePath = path.resolve(
  __dirname,
  'fixtures/adb-server-transport-rejection.ts',
);

it('does not leak the disconnect rejection to the Node.js process', async () => {
  const { stdout } = await execFileAsync(
    process.execPath,
    ['--unhandled-rejections=strict', '--import', 'tsx', rejectionFixturePath],
    { cwd: path.resolve(__dirname, '../..') },
  );

  expect(stdout).toBe('');
});
