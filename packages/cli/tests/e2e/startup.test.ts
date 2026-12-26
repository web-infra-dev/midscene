import { resolve } from 'node:path';
import { describe, expect, test } from '@rstest/core';
import { execa } from 'execa';
import { version } from '../../package.json';

const cwd = resolve(__dirname, '../..');

describe('CLI startup', () => {
  test.each([
    ['--help', 'Midscene legacy YAML runner'],
    ['--version', version],
  ])('%s exits without loading execution runtimes', async (flag, expected) => {
    // Check the built binary in a fresh process, without machine-specific timings.
    const probe = `
      process.on('exit', () => {
        for (const name of ['@midscene/core', '@midscene/core/yaml', '@midscene/test/internal/model-command', 'puppeteer']) {
          if (require.cache[require.resolve(name)]) throw new Error('Unexpected startup dependency: ' + name);
        }
      });
      require(process.argv[1]);
    `;
    const { stdout } = await execa(
      process.execPath,
      ['-e', probe, './bin/midscene', flag],
      { cwd },
    );
    expect(stdout).toContain(expected);
  });

  test.each(['./bin/midscene', './dist/es/index.mjs'])(
    '%s can load model and report subcommands',
    async (entry) => {
      const runHelp = (command: string) =>
        execa(process.execPath, [entry, command, '--help'], { cwd });
      expect((await runHelp('model')).stdout).toContain(
        'midscene model verify',
      );
      expect((await runHelp('report-tool')).stdout).toContain(
        'midscene report-tool',
      );
    },
  );

  test.each(['./bin/midscene', './dist/es/index.mjs'])(
    '%s still routes batch inputs through YAML validation',
    async (entry) => {
      const { exitCode, stderr } = await execa(
        process.execPath,
        [entry, '--config', 'project.ts'],
        { cwd, reject: false },
      );
      expect(exitCode).toBe(1);
      expect(stderr).toContain('only accepts a legacy YAML batch config');
    },
  );
});
