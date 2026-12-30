import { fork } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { ReportArtifactStore } from '@/dump/report-artifact-store';
import { afterEach, expect, it } from '@rstest/core';
import { getReportGeneratorTmpDir } from '../unit-test/test-helpers/report-generator';
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});
it('retains the existing group and all eight process publishers, including later original-writer updates', async () => {
  const root = getReportGeneratorTmpDir('artifact-processes');
  roots.push(root);
  const original = new ReportArtifactStore(root, 'original');
  await original.writeExecution('step', '{"reportId":"original"}', {});
  const ids = Array.from({ length: 8 }, (_, index) => `worker-${index}`);
  const publishers = ids.map((id) => {
    const child = fork(
      join(__dirname, 'test-helpers/report-artifact-publisher.cjs'),
      [
        join(__dirname, '../../src/dump/report-artifact-store.ts'),
        root,
        id,
        require.resolve('typescript'),
      ],
      { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] },
    );
    let stderr = '';
    child.stderr!.on('data', (chunk) => {
      stderr += chunk;
    });
    const ready = new Promise<void>((resolve, reject) => {
      child.once('message', () => resolve());
      child.once('error', reject);
      child.once('exit', () =>
        reject(new Error(`Publisher ${id} exited before ready: ${stderr}`)),
      );
    });
    const done = new Promise<void>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code) =>
        code === 0
          ? resolve()
          : reject(new Error(`Publisher ${id} failed: ${stderr}`)),
      );
    });
    // A startup failure is observed by both promises, including before ready.
    void done.catch(() => {});
    return { child, ready, done };
  });
  try {
    await Promise.all(publishers.map(({ ready }) => ready));
    for (const { child } of publishers) child.send('publish');
    await Promise.all(publishers.map(({ done }) => done));
    const readManifest = () =>
      JSON.parse(readFileSync(join(root, 'report.json'), 'utf8'));
    expect(
      readManifest()
        .groups.map((group: { id: string }) => group.id)
        .sort(),
    ).toEqual(['original', ...ids].sort());
    expect(readManifest().status).toBe('running');
    // The first writer also joins subsequent read/merge/write transactions.
    await original.writeExecution(
      'step',
      '{"reportId":"original","state":"complete"}',
      {},
    );
    await original.finalize();
    const manifest = readManifest();
    expect(manifest.status).toBe('complete');
    expect(
      manifest.groups.every(
        (group: { status: string }) => group.status === 'complete',
      ),
    ).toBe(true);
    expect(manifest.groups).toHaveLength(9);
    for (const group of manifest.groups) {
      expect(group.dumps).toHaveLength(1);
      expect(
        JSON.parse(readFileSync(join(root, group.dumps[0]), 'utf8')),
      ).toEqual({ reportId: group.id, state: 'complete' });
    }
  } finally {
    for (const { child } of publishers)
      if (child.exitCode === null) child.kill();
    await Promise.allSettled(publishers.map(({ done }) => done));
  }
}, 30_000);
