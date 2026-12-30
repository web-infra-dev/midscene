import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from '@rstest/core';
const execFileAsync = promisify(execFile);
const runStaplerSubprocess = async (responses, action) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-stapler-'));
  const fixturePath = path.join(root, 'responses.json');
  const helperUrl = new URL('../../scripts/mac-stapler.mjs', import.meta.url)
    .href;
  const targetPath = path.join(root, 'Midscene Studio Beta.app');
  try {
    await fs.copyFile(
      new URL('../fixtures/fake-stapler.cjs', import.meta.url),
      path.join(root, 'xcrun'),
    );
    await fs.chmod(path.join(root, 'xcrun'), 0o755);
    await fs.writeFile(fixturePath, JSON.stringify({ calls: [], responses }));

    // Keep execute at its production default. Only bypass the real retry waits.
    const source = `
      import { runMacStapler } from ${JSON.stringify(helperUrl)};
      const delays = [];
      let outcome;
      try {
        await runMacStapler(${JSON.stringify(action)}, ${JSON.stringify(targetPath)}, {
          wait: async (ms) => { delays.push(ms); },
        });
        outcome = { success: true, delays };
      } catch (error) {
        outcome = { success: false, code: error.code, message: error.message, delays };
      }
      console.log('STAPLER_RESULT=' + JSON.stringify(outcome));
    `;
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      ['--input-type=module', '-e', source],
      {
        timeout: 10000,
        env: {
          ...process.env,
          PATH: `${root}${path.delimiter}${process.env.PATH}`,
          MIDSCENE_STAPLER_FIXTURE: fixturePath,
        },
      },
    );
    const resultLine = stdout
      .split('\n')
      .find((line) => line.startsWith('STAPLER_RESULT='));
    expect(resultLine).toBeDefined();
    const { calls } = JSON.parse(await fs.readFile(fixturePath, 'utf8'));
    for (const args of calls) {
      expect(args).toEqual(['stapler', action, targetPath]);
    }
    return {
      result: JSON.parse(resultLine.slice('STAPLER_RESULT='.length)),
      attempts: calls.length,
      stdout,
      stderr,
    };
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
};

describe.skipIf(process.platform === 'win32')('real stapler subprocess', () => {
  it.each(['stdout', 'stderr'])(
    'captures %s from execFile and recovers from a network failure',
    async (stream) => {
      const diagnostic = 'Error Domain=NSURLErrorDomain Code=-1005\n';
      const outcome = await runStaplerSubprocess(
        [
          { code: 68, [stream]: diagnostic },
          { code: 0, stdout: 'The validate action worked!\n' },
        ],
        'validate',
      );

      expect(outcome.result).toEqual({ success: true, delays: [5000] });
      expect(outcome.attempts).toBe(2);
      expect(outcome[stream]).toContain(diagnostic);
      expect(outcome.stdout).toContain('The validate action worked!');
    },
  );

  it('does not retry a real exit 68 without a network diagnostic', async () => {
    const diagnostic = 'A ticket has not been stapled to this software.\n';
    const outcome = await runStaplerSubprocess(
      [{ code: 68, stdout: diagnostic }],
      'validate',
    );

    expect(outcome.result).toMatchObject({
      success: false,
      code: 68,
      delays: [],
    });
    expect(outcome.attempts).toBe(1);
    expect(outcome.stdout).toContain(diagnostic);
  });

  it('propagates the final subprocess error after exhausting retries', async () => {
    const diagnostic = 'Error Domain=kCFErrorDomainCFNetwork Code=-1001\n';
    const outcome = await runStaplerSubprocess(
      [{ code: 68, stderr: diagnostic }],
      'staple',
    );

    expect(outcome.result).toMatchObject({
      success: false,
      code: 68,
      delays: [5000, 10000],
    });
    expect(outcome.result.message).toContain(diagnostic.trim());
    expect(outcome.attempts).toBe(3);
    expect(outcome.stderr).toContain(diagnostic);
  });
});
