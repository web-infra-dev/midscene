import { describe, expect, it } from '@rstest/core';
import { needsAiChecks, needsRuntimeChecks } from '../ci-changes.mjs';

describe('CI selection', () => {
  it('keeps runtime checks for device and Studio changes while skipping unrelated AI jobs', () => {
    const files = [
      'apps/studio/src/main.ts',
      'packages/android/src/scrcpy.ts',
      'packages/ios/tests/wda.test.ts',
      'packages/harmony/src/index.ts',
      'packages/android-playground/src/server.ts',
      'README.md',
    ];
    expect(needsRuntimeChecks(files)).toBe(true);
    expect(needsAiChecks(files)).toBe(false);
    for (const file of [
      'packages/android/package.json',
      'packages/shared/src/index.ts',
      'packages/core/src/index.ts',
      'packages/web-integration/src/index.ts',
      'apps/report/e2e/report-single.yaml',
      '.github/actions/ai-ci/action.yml',
      'pnpm-lock.yaml',
      'unknown',
    ]) {
      expect(needsAiChecks([...files, file])).toBe(true);
    }
  });

  it('skips documentation while preserving executable examples and configuration', () => {
    expect(
      needsRuntimeChecks([
        'README.md',
        'README.zh.md',
        'apps/site/docs/en/intro.mdx',
      ]),
    ).toBe(false);
    for (const file of [
      'apps/site/package.json',
      'packages/core/src/prompt.md',
      '.github/actions/ai-ci/action.yml',
      'pnpm-lock.yaml',
      'examples/test.ts',
    ]) {
      expect(needsRuntimeChecks(['README.md', file])).toBe(true);
    }
  });
});

it('coalesces only superseded AI pushes and preserves explicit runs', async () => {
  const { mkdtempSync, writeFileSync, readFileSync, rmSync } = await import(
    'node:fs'
  );
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { execFileSync } = await import('node:child_process');
  const root = mkdtempSync(join(tmpdir(), 'midscene-changes-'));
  const git = (...args) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  try {
    git('init', '-q');
    git('config', 'user.name', 'CI fixture');
    git('config', 'user.email', 'ci@example.invalid');
    writeFileSync(join(root, 'runtime.ts'), 'export const value = 1;\n');
    git('add', '.');
    git('commit', '-qm', 'baseline');
    const before = git('rev-parse', 'HEAD');
    git('mv', 'runtime.ts', 'README.runtime.md');
    git('commit', '-qm', 'rename runtime');
    const event = join(root, 'event.json');
    const output = join(root, 'output');
    const head = git('rev-parse', 'HEAD');
    const select = (overrides = {}, payload = { before }) => {
      writeFileSync(event, JSON.stringify(payload));
      writeFileSync(output, '');
      execFileSync(
        process.execPath,
        [new URL('../ci-changes.mjs', import.meta.url).pathname],
        {
          cwd: root,
          env: {
            ...process.env,
            GITHUB_EVENT_NAME: 'push',
            GITHUB_EVENT_PATH: event,
            GITHUB_OUTPUT: output,
            GITHUB_SHA: head,
            GITHUB_REF: 'refs/heads/main',
            GITHUB_RUN_ATTEMPT: '1',
            COALESCE_AI: 'true',
            ...overrides,
          },
        },
      );
      return readFileSync(output, 'utf8');
    };
    git('remote', 'add', 'origin', root);
    git('branch', '-M', 'main');
    const full = 'code=true\nai=true\n';
    // The rename into docs still deletes executable code.
    expect(select()).toBe(full);
    const commit = (file, message) => {
      writeFileSync(join(root, file), message);
      git('add', file);
      git('commit', '-qm', message);
      return git('rev-parse', 'HEAD');
    };
    const docs = commit('README.md', 'docs only');
    expect(select()).toBe(full);
    expect(select({ GITHUB_SHA: docs }, { before: head })).toBe(
      'code=false\nai=false\n',
    );
    const newer = commit('next.ts', 'new code');
    expect(select({ GITHUB_SHA: newer }, { before: docs })).toBe(full);
    // Earlier change detection finishing last cannot cancel the newer job.
    expect(select()).toBe('code=true\nai=false\n');
    expect(select({ COALESCE_AI: 'false' })).toBe(full);
    expect(select({ GITHUB_RUN_ATTEMPT: '2' })).toBe(full);
    expect(select({ GITHUB_EVENT_NAME: 'workflow_dispatch' })).toBe(full);
    expect(
      select(
        { GITHUB_EVENT_NAME: 'pull_request' },
        {
          pull_request: { base: { sha: before }, head: { sha: head } },
        },
      ),
    ).toBe(full);
    commit('other.ts', 'manual [skip ci]');
    expect(select()).toBe(full);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
