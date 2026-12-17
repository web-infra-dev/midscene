import { fork } from 'node:child_process';
import {
  existsSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { open, readFile, rename, unlink } from 'node:fs/promises';
import * as fs from 'node:fs/promises' with { rstest: 'importActual' };
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { ExecutionRecorder } from '@/dump/execution-recorder';
import {
  ReportArtifactStore,
  withReportArtifactLock,
} from '@/dump/report-artifact-store';
import { ScreenshotItem } from '@/screenshot-item';
import { ExecutionDump } from '@/types';
import { afterEach, describe, expect, it, rs } from '@rstest/core';
import {
  createExecution,
  defaultReportMeta,
  fakeBase64,
  getReportGeneratorTmpDir,
} from './test-helpers/report-generator';

rs.mock('node:fs/promises', () => ({
  ...fs,
  open: rs.fn(fs.open),
  readFile: rs.fn(fs.readFile),
  rename: rs.fn(fs.rename),
  unlink: rs.fn(fs.unlink),
}));

const roots: string[] = [];
afterEach(() => {
  rs.restoreAllMocks();
  rs.resetAllMocks();
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

describe('execution recording without HTML', () => {
  it('freezes selected executions, recorded frames, errors and reference images before persistence', () => {
    const recorder = new ExecutionRecorder();
    const first = ScreenshotItem.create(fakeBase64(80), 100);
    const frame = ScreenshotItem.create(fakeBase64(100), 200);
    const reference = fakeBase64(120, 'webp');
    const execution = createExecution([first], 'before', 'selected');
    execution.tasks[0].errorMessage = 'assertion failed';
    execution.tasks[0].recorder = [
      { type: 'screenshot', ts: 200, screenshot: frame },
    ];
    const registered = new ExecutionDump(execution.toJSON(), {
      referenceImageUrls: [reference],
    });
    recorder.record(registered, defaultReportMeta);
    recorder.record(createExecution([], 'other', 'other'), defaultReportMeta);
    const snapshot = recorder.capture(['selected']);
    registered.name = 'after';
    expect(snapshot.dump.executions.map((item) => item.name)).toEqual([
      'before',
    ]);
    expect(snapshot.dump.executions[0].tasks[0].errorMessage).toBe(
      'assertion failed',
    );
    expect(snapshot.dump.executions[0].tasks[0].recorder).toHaveLength(1);
    expect(snapshot.screenshots.map((item) => item.id)).toEqual([
      first.id,
      frame.id,
    ]);
    expect(snapshot.referenceImageUrls).toEqual([reference]);
    recorder.clear();
    expect(() => recorder.capture()).toThrow('metadata');
    expect(snapshot.dump.executions).toHaveLength(1);
  });

  it('stores the latest progress by ID and keeps anonymous observations separate', () => {
    const recorder = new ExecutionRecorder();
    recorder.record(createExecution([], 'first', 'stable'), defaultReportMeta);
    recorder.record(createExecution([], 'latest', 'stable'), defaultReportMeta);
    for (let i = 0; i < 2; i++)
      recorder.record(
        new ExecutionDump({ logTime: 100, name: 'anonymous', tasks: [] }),
        defaultReportMeta,
      );
    expect(
      recorder.toDump().executions.map((execution) => execution.name),
    ).toEqual(['latest', 'anonymous', 'anonymous']);
  });
});

describe('directory data persistence', () => {
  it('releases the lock when publication fails and retains the previous manifest', async () => {
    const root = getReportGeneratorTmpDir('artifact-failed-publication');
    roots.push(root);
    writeFileSync(join(root, 'report.json'), 'invalid manifest');
    const store = new ReportArtifactStore(root, 'failed', 'agent', true);
    await expect(store.writeExecution('step', '{}', {})).rejects.toThrow();
    expect(readFileSync(join(root, 'report.json'), 'utf8')).toBe(
      'invalid manifest',
    );
    expect(existsSync(join(root, '.report.json.lock'))).toBe(false);
    const fresh = new ReportArtifactStore(root, 'fresh');
    await fresh.writeExecution('step', '{}', {});
    await fresh.finalize();
    expect(
      JSON.parse(readFileSync(join(root, 'report.json'), 'utf8')).groups[0].id,
    ).toBe('fresh');
  });

  it('times out without stealing an active publisher lock or running a second transaction', async () => {
    const root = getReportGeneratorTmpDir('artifact-lock-timeout');
    roots.push(root);
    const secondPublication = rs.fn(async () => {});
    await withReportArtifactLock(root, async () => {
      await expect(
        withReportArtifactLock(root, secondPublication, 25),
      ).rejects.toThrow('Timed out waiting for report artifact lock');
      expect(existsSync(join(root, '.report.json.lock'))).toBe(true);
      expect(secondPublication).not.toHaveBeenCalled();
    });
    expect(existsSync(join(root, '.report.json.lock'))).toBe(false);
    await withReportArtifactLock(root, secondPublication);
    expect(secondPublication).toHaveBeenCalledOnce();
  });

  it('serializes concurrent progress, indexes one file per execution and needs no Viewer', async () => {
    const root = getReportGeneratorTmpDir('artifact');
    roots.push(root);
    const store = new ReportArtifactStore(root, 'stream');
    await Promise.all([
      store.writeExecution('step', '{"state":"running"}', {}),
      store.writeExecution('step', '{"state":"finished"}', {}),
      store.writeExecution('other', '{"state":"failed"}', {}),
    ]);
    await store.writeRunner('{"cases":[]}');
    await store.finalize();
    const manifest = JSON.parse(
      readFileSync(join(root, 'report.json'), 'utf8'),
    );
    expect(manifest.status).toBe('complete');
    await expect(store.writeExecution('late', '{}', {})).rejects.toThrow(
      'finalized',
    );
    await expect(store.writeRunner('{}')).rejects.toThrow('finalized');
    expect(manifest.groups[0].dumps).toHaveLength(2);
    expect(
      JSON.parse(readFileSync(join(root, manifest.groups[0].dumps[0]), 'utf8')),
    ).toEqual({ state: 'finished' });
    expect(existsSync(join(root, 'index.html'))).toBe(false);
    expect(readdirSync(join(root, 'data', 'stream')).sort()).toEqual([
      '1.json',
      '2.json',
      'runner.json',
    ]);
  });

  it('preserves concurrent reused streams and rejects invalid report IDs', async () => {
    const root = getReportGeneratorTmpDir('artifact-reuse');
    roots.push(root);
    const stores = ['first', 'second'].map(
      (id) => new ReportArtifactStore(root, id, 'agent', true),
    );
    await Promise.all(
      stores.map((store) => store.writeExecution('step', '{}', {})),
    );
    const manifest = JSON.parse(
      readFileSync(join(root, 'report.json'), 'utf8'),
    );
    expect(
      manifest.groups.map((group: { id: string }) => group.id).sort(),
    ).toEqual(['first', 'second']);
    expect(() => new ReportArtifactStore(root, '../outside')).toThrow(
      'Invalid report artifact ID',
    );
  });

  it('publishes a burst of test recorders in one locked manifest transaction', async () => {
    const root = getReportGeneratorTmpDir('artifact-batch');
    roots.push(root);
    const stores = Array.from(
      { length: 32 },
      (_, i) => new ReportArtifactStore(root, `case-${i}`, 'test', true),
    );
    await Promise.all(
      stores.map((store, i) =>
        store.writeExecution('step', JSON.stringify({ i }), {
          case: String(i),
        }),
      ),
    );
    const opened = rs.mocked(open);
    opened.mockClear();
    await Promise.all(stores.map((store) => store.finalize()));
    expect(
      opened.mock.calls.filter(
        ([file]) => file === join(root, '.report.json.lock'),
      ),
    ).toHaveLength(1);
    const manifest = JSON.parse(
      readFileSync(join(root, 'report.json'), 'utf8'),
    );
    expect(manifest.status).toBe('complete');
    expect(manifest.groups).toHaveLength(32);
    for (const group of manifest.groups) {
      expect(group.status).toBe('complete');
      expect(group.id).toBe(`case-${group.attributes.case}`);
      expect(
        JSON.parse(readFileSync(join(root, group.dumps[0]), 'utf8')),
      ).toEqual({ i: Number(group.attributes.case) });
    }
    expect(existsSync(join(root, '.report.json.lock'))).toBe(false);
  });

  it.each([
    ['agent', 'index.html'],
    ['test', 'other.html'],
  ] as const)(
    'isolates an incompatible %s / %s between a replacement and a merge',
    async (kind, entry) => {
      const root = getReportGeneratorTmpDir('artifact-replacement');
      roots.push(root);
      const old = new ReportArtifactStore(root, 'old', 'test', true);
      const fresh = new ReportArtifactStore(root, 'fresh', 'test');
      const wrong = new ReportArtifactStore(root, 'wrong', kind, true, entry);
      const next = new ReportArtifactStore(root, 'next', 'test', true);
      await Promise.all([
        old.finalize(),
        fresh.finalize(),
        expect(wrong.finalize()).rejects.toThrow('different kinds or entries'),
        next.finalize(),
      ]);
      const manifest = JSON.parse(
        readFileSync(join(root, 'report.json'), 'utf8'),
      );
      expect(manifest.reportId).toBe('fresh');
      expect(manifest.groups.map((group: { id: string }) => group.id)).toEqual([
        'fresh',
        'next',
      ]);
      expect(manifest.status).toBe('complete');
      expect(existsSync(join(root, '.report.json.lock'))).toBe(false);
    },
  );

  it('propagates a failed batch to every caller and allows a new writer to recover', async () => {
    const root = getReportGeneratorTmpDir('artifact-batch-error');
    roots.push(root);
    const create = (id: string) =>
      new ReportArtifactStore(root, id, 'test', true);
    rs.mocked(open).mockRejectedValueOnce(new Error('cannot open lock'));
    await Promise.all(
      ['first', 'second'].map((id) =>
        expect(create(id).finalize()).rejects.toThrow('cannot open lock'),
      ),
    );
    expect(existsSync(join(root, 'report.json'))).toBe(false);
    const runner = create('runner');
    const test = create('test');
    await Promise.all([
      runner.writeRunner('{"cases":[]}'),
      test.writeExecution('step', '{}', {}),
    ]);
    await Promise.all([runner.finalize(), test.finalize()]);
    const manifest = JSON.parse(
      readFileSync(join(root, 'report.json'), 'utf8'),
    );
    expect(manifest.runner).toBe('data/runner/runner.json');
    expect(manifest.groups).toHaveLength(2);
    expect(manifest.status).toBe('complete');
  });

  it.each(['lock metadata', 'manifest read'])(
    'lets a new writer recover during unlock after a %s failure',
    async (stage) => {
      const root = getReportGeneratorTmpDir('artifact-unlock');
      roots.push(root);
      const failure = new Error('transient I/O failure');
      if (stage === 'lock metadata') {
        rs.mocked(open).mockImplementationOnce(async (...args) => {
          const handle = await fs.open(...args);
          rs.spyOn(handle, 'writeFile').mockRejectedValueOnce(failure);
          return handle;
        });
      } else {
        rs.mocked(readFile).mockRejectedValueOnce(failure);
      }
      const publish = (id: string) =>
        new ReportArtifactStore(root, id, 'test', true).finalize();
      let next!: Promise<void>;
      rs.mocked(unlink).mockImplementationOnce(async (path) => {
        next = publish('next');
        return fs.unlink(path);
      });
      await expect(publish('failed')).rejects.toBe(failure);
      await next;
      const manifest = JSON.parse(
        readFileSync(join(root, 'report.json'), 'utf8'),
      );
      expect(manifest.groups.map((group: { id: string }) => group.id)).toEqual([
        'next',
      ]);
      expect(existsSync(join(root, '.report.json.lock'))).toBe(false);
    },
  );

  it('makes an arrival during rename wait for its own atomic publication', async () => {
    const root = getReportGeneratorTmpDir('artifact-rename');
    roots.push(root);
    const publish = (id: string) =>
      new ReportArtifactStore(root, id, 'test', true).finalize();
    let next!: Promise<void>;
    rs.mocked(rename)
      .mockImplementationOnce(async (from, to) => {
        next = publish('next');
        return fs.rename(from, to);
      })
      .mockRejectedValueOnce(new Error('second rename failed'));
    await publish('first');
    await expect(next).rejects.toThrow('second rename failed');
    const manifest = JSON.parse(
      readFileSync(join(root, 'report.json'), 'utf8'),
    );
    expect(manifest.groups.map((group: { id: string }) => group.id)).toEqual([
      'first',
    ]);
    expect(existsSync(join(root, '.report.json.lock'))).toBe(false);
  });

  it('gives late arrivals their own lock wait budget even behind another queued merge', async () => {
    const root = getReportGeneratorTmpDir('artifact-late');
    roots.push(root);
    const publish = (id: string) =>
      new ReportArtifactStore(root, id, 'test', true).finalize();
    const busy = Object.assign(new Error('busy'), { code: 'EEXIST' });
    const clock = rs.spyOn(Date, 'now').mockReturnValue(0);
    let queued!: Promise<void>;
    let late!: Promise<void>;
    rs.mocked(open)
      .mockImplementationOnce(async () => {
        clock.mockReturnValue(100);
        queued = publish('queued');
        // Let finalize enqueue its manifest, then advance an event loop turn.
        await Promise.resolve();
        await setImmediate();
        clock.mockReturnValue(9_000);
        late = publish('late');
        await Promise.resolve();
        clock.mockReturnValue(10_001);
        throw busy;
      })
      .mockImplementationOnce(async () => {
        clock.mockReturnValue(10_101);
        throw busy;
      })
      .mockRejectedValueOnce(busy)
      .mockImplementationOnce(async (...args) => {
        clock.mockReturnValue(10_500);
        return fs.open(...args);
      });
    await expect(publish('first')).rejects.toThrow('Timed out');
    await expect(queued).rejects.toThrow('Timed out');
    await late;
    const manifest = JSON.parse(
      readFileSync(join(root, 'report.json'), 'utf8'),
    );
    expect(manifest.reportId).toBe('late');
  });

  it('counts time in the local queue towards the lock timeout for fresh reports', async () => {
    const root = getReportGeneratorTmpDir('artifact-stale-lock');
    roots.push(root);
    const clock = rs.spyOn(Date, 'now').mockReturnValue(0);
    let attempts = 0;
    rs.mocked(open).mockImplementation(async () => {
      attempts++;
      // A stale lock consumes one full wait budget. A new retry loop would
      // advance the clock by another ten seconds for each queued replacement.
      if (attempts === 1 || attempts > 3)
        clock.mockReturnValue(Date.now() + 10_001);
      throw Object.assign(new Error('busy'), { code: 'EEXIST' });
    });
    await Promise.all(
      ['a', 'b', 'c'].map((id) =>
        expect(new ReportArtifactStore(root, id).finalize()).rejects.toThrow(
          'Timed out',
        ),
      ),
    );
    expect(Date.now()).toBe(10_001);
    expect(existsSync(join(root, 'report.json'))).toBe(false);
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
});
