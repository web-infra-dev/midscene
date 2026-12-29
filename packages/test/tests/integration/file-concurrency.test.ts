import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, expect, it } from '@rstest/core';
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});
it('keeps the process alive until the held-admission wait times out in an isolated child process', () => {
  const root = mkdtempSync(join(tmpdir(), 'midscene-held-wait-child-'));
  roots.push(root);
  for (const name of ['stuck', 'peer']) {
    mkdirSync(join(root, name));
    writeFileSync(
      join(root, name, '1.yaml'),
      'cases:\n  - name: one\n    steps:\n      - noop: {}\n',
    );
  }
  writeFileSync(
    join(root, 'midscene.config.ts'),
    `
      const fileSetup = {
        name: 'isolated',
        setup({ file, onTeardown }) {
          onTeardown(() => {
            if (file.sourcePath === 'stuck/1.yaml') return new Promise(() => {});
          });
          return { key: file.sourcePath };
        },
      };
      export default {
        projects: ['stuck', 'peer'].map((name) => ({
          name,
          fileSetup,
          files: { include: [name + '/*.yaml'] },
        })),
        nodes: [{ name: 'noop', execute() {} }],
        test: {
          maxConcurrentFiles: 1,
          bail: 0,
          teardownTimeout: 50,
        },
      };
      `,
  );
  const packageRoot = resolve(__dirname, '../..');
  const runnerUrl = pathToFileURL(
    join(packageRoot, 'src/cli/test-project-runner.ts'),
  ).href;
  const entryPath = join(root, 'run-child.mjs');
  writeFileSync(
    entryPath,
    `
      import { existsSync } from 'node:fs';
      import { runTestProject } from ${JSON.stringify(runnerUrl)};
      runTestProject({
        projectRoot: ${JSON.stringify(root)},
        reportEnabled: false,
      }).then(
        (result) => {
          process.stdout.write(
            'RESULT:' + JSON.stringify({ kind: 'resolved', status: result.status }) + '\\n',
          );
        },
        (error) => {
          const result = error && typeof error === 'object' ? error.result : undefined;
          process.stdout.write(
            'RESULT:' +
              JSON.stringify({
                kind: 'rejected',
                errorCodes: (result?.errors ?? []).map((item) => item.code),
                peerCase: result?.projects?.[1]?.cases?.[0],
                summaryExists: Boolean(result?.summaryPath && existsSync(result.summaryPath)),
              }) +
              '\\n',
          );
          process.exitCode = 1;
        },
      );
      `,
  );
  const child = spawnSync(process.execPath, ['--import', 'tsx', entryPath], {
    cwd: packageRoot,
    encoding: 'utf8',
    timeout: 15_000,
  });

  expect(child.error).toBeUndefined();
  expect(child.status).toBe(1);
  const resultLine = child.stdout
    .split('\n')
    .find((line) => line.startsWith('RESULT:'));
  expect(resultLine).toBeDefined();
  const payload = JSON.parse(resultLine!.slice('RESULT:'.length));
  expect(payload).toMatchObject({
    kind: 'rejected',
    errorCodes: expect.arrayContaining(['UNRESOLVED_FILE_RESOURCES']),
    peerCase: expect.objectContaining({
      status: 'not-run',
      notRunReason: 'interrupted',
    }),
    summaryExists: true,
  });
}, 15_000);
