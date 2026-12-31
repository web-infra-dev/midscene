import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { open, readFile, rename } from 'node:fs/promises';
import * as fs from 'node:fs/promises' with { rstest: 'importActual' };
import { join } from 'node:path';
import { Agent } from '@/agent/agent';
import { ReportSession } from '@/dump/report-session';
import type { WorkflowReportSource } from '@/test-runner/engine/types';
import { ExecutionDump } from '@/types';
import { setMidsceneRunDir } from '@midscene/shared/common';
import { parseReportArtifactManifest } from '@midscene/shared/report-artifact';
import { afterEach, beforeEach, describe, expect, it, rs } from '@rstest/core';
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
}));

let root: string;
beforeEach(() => {
  root = getReportGeneratorTmpDir('hosted-records');
  setMidsceneRunDir(join(root, 'standalone'));
});
afterEach(() => {
  rs.resetAllMocks();
  setMidsceneRunDir(undefined);
  rmSync(root, { recursive: true, force: true });
});
const agent = (generateReport = true) =>
  new Agent(
    {
      interfaceType: 'puppeteer',
      actionSpace: () => [],
      screenshotBase64: async () => fakeBase64(80),
      destroy: async () => {},
    } as any,
    {
      generateReport,
      autoPrintReportMsg: false,
      modelConfig: {
        MIDSCENE_MODEL_NAME: 'fixture',
        MIDSCENE_MODEL_API_KEY: 'unused',
      },
    },
  );
const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'));

describe('Test-owned report records', () => {
  it('shares progress across 48 recorders without locking or re-reading report.json', async () => {
    const session = new ReportSession(join(root, 'concurrent'));
    const path = join(session.directory, 'report.json');
    const progress = () => parseReportArtifactManifest(read(path));
    await session.run(async () => {
      const writers = Array.from({ length: 48 }, () =>
        session.createRecorder(() => false),
      );
      await Promise.all(
        writers.map(async (writer, i) => {
          for (const name of ['first', 'latest']) {
            writer.onExecutionUpdate(
              createExecution([], name, 'step'),
              defaultReportMeta,
              { case: String(i) },
            );
            await writer.flush();
          }
        }),
      );
      const running = progress();
      expect(running.status).toBe('running');
      expect(running.groups).toHaveLength(writers.length);
      expect(new Set(running.groups.map((g) => g.attributes.case)).size).toBe(
        writers.length,
      );
      for (const group of running.groups) {
        expect(group.dumps).toHaveLength(1);
        expect(
          read(join(session.directory, group.dumps[0])).executions[0].name,
        ).toBe('latest');
      }
      await Promise.all(writers.slice(1).map((writer) => writer.finalize()));
      const partial = progress();
      expect(partial.reportId).toBe(running.reportId);
      expect(partial.status).toBe('running');
      expect(
        partial.groups.filter((g) => g.status === 'complete'),
      ).toHaveLength(47);
    });
    expect(await session.finish()).toHaveLength(48);
    expect(progress().status).toBe('complete');
    expect(
      rs
        .mocked(open)
        .mock.calls.some(
          ([file]) => file === join(session.directory, '.report.json.lock'),
        ),
    ).toBe(false);
    expect(rs.mocked(readFile).mock.calls.some(([file]) => file === path)).toBe(
      false,
    );
  });

  it('publishes one final manifest for 48 idle recorders and preserves their sources in order', async () => {
    const session = new ReportSession(join(root, 'finish'));
    const path = join(session.directory, 'report.json');
    const names = Array.from({ length: 48 }, (_, i) => `case-${i}`);
    await session.run(async () => {
      await Promise.all(
        names.map(async (name) => {
          const writer = session.createRecorder(() => false);
          writer.onExecutionUpdate(
            createExecution([], name),
            defaultReportMeta,
          );
          await writer.flush();
        }),
      );
    });
    rs.mocked(rename).mockClear();
    const sources = await session.finish();
    expect(await session.finish()).toBe(sources);
    expect(
      sources.map((source) => read(source.dumpPath!).executions[0].name),
    ).toEqual(names);
    const manifest = parseReportArtifactManifest(read(path));
    expect(manifest.groups).toHaveLength(48);
    expect(manifest.status).toBe('complete');
    expect(
      rs.mocked(rename).mock.calls.filter(([, target]) => target === path)
        .length,
    ).toBe(1);
  });

  it('leaves busy groups running and does not rewrite completed groups', async () => {
    const session = new ReportSession(join(root, 'mixed'));
    const path = join(session.directory, 'report.json');
    const progress = () => parseReportArtifactManifest(read(path));
    let busy = true;
    const late = await session.run(async () => {
      const closed = session.createRecorder(() => false);
      session.createRecorder(() => false);
      session.createRecorder(() => false);
      const active = session.createRecorder(() => busy);
      await closed.finalize();
      expect(progress().groups[0].status).toBe('complete');
      return active;
    });
    rs.mocked(rename).mockClear();
    await session.finish();
    expect(rename).toHaveBeenCalledTimes(1);
    expect(progress().status).toBe('running');
    expect(progress().groups.map((group) => group.status)).toEqual([
      'complete',
      'complete',
      'complete',
      'running',
    ]);
    busy = false;
    await late.finalize();
    expect(rename).toHaveBeenCalledTimes(2);
    expect(progress().status).toBe('complete');
  });

  it('freezes busy evidence at the session cutoff while idle recorders finish', async () => {
    const session = new ReportSession(join(root, 'late-progress'));
    let busy = true;
    const writer = await session.run(async () => {
      const active = session.createRecorder(() => busy);
      session.createRecorder(() => false);
      active.onExecutionUpdate(
        createExecution([], 'before', 'step'),
        defaultReportMeta,
      );
      await active.flush();
      return active;
    });
    const finishing = session.finish();
    busy = false;
    writer.onExecutionUpdate(
      createExecution([], 'after', 'step'),
      defaultReportMeta,
    );
    const [source] = await finishing;
    expect(source.collection?.status).toBe('partial');
    expect(read(source.dumpPath!).executions[0].name).toBe('before');
    await writer.finalize();
  });

  it('shares a failed session flush with concurrent recorder finalizers', async () => {
    const session = new ReportSession(join(root, 'failed-finish'));
    const writers = await session.run(async () => [
      session.createRecorder(() => false),
      session.createRecorder(() => false),
    ]);
    const error = new Error('cannot publish the final manifest');
    rs.mocked(rename).mockRejectedValueOnce(error);
    const results = await Promise.allSettled([
      session.finish(),
      ...writers.map((writer) => writer.finalize()),
    ]);
    expect(results).toEqual(
      Array(3).fill({ status: 'rejected', reason: error }),
    );
    await expect(session.finish()).rejects.toBe(error);
    expect(rename).toHaveBeenCalledTimes(1);
  });

  it('rejects a second session trying to own the same records directory', async () => {
    const path = join(root, 'exclusive');
    await new ReportSession(path).run(async () => {
      const other = new ReportSession(path);
      await expect(other.run(async () => {})).rejects.toMatchObject({
        code: 'EEXIST',
      });
      expect(() => other.createRecorder(() => false)).toThrow(
        'Start the report session',
      );
      await other.finish();
      await other.prune();
      expect(existsSync(path)).toBe(true);
    });
  });

  it('serializes progress arriving during a rename and propagates the failed flush', async () => {
    const session = new ReportSession(join(root, 'ordered'));
    const path = join(session.directory, 'report.json');
    await session.run(async () => {
      const first = session.createRecorder(() => false);
      const second = session.createRecorder(() => false);
      const third = session.createRecorder(() => false);
      const error = new Error('cannot publish progress');
      let late!: Promise<undefined>;
      rs.mocked(rename).mockImplementationOnce(async (_, target) => {
        expect(target).toBe(path);
        late = third.finalize();
        await new Promise((resolve) => setImmediate(resolve));
        expect(rename).toHaveBeenCalledTimes(1);
        throw error;
      });
      const results = await Promise.allSettled([
        first.finalize(),
        second.finalize(),
      ]);
      expect(results).toEqual(
        Array(2).fill({ status: 'rejected', reason: error }),
      );
      await late;
      expect(rename).toHaveBeenCalledTimes(2);
      expect(parseReportArtifactManifest(read(path)).groups).toHaveLength(3);
      expect(read(path).status).toBe('complete');
      await expect(session.finish()).rejects.toBe(error);
    });
  });

  it.each([true, false])(
    'freezes busy=%s with the execution data before queued I/O',
    async (busyAtCutoff) => {
      const session = new ReportSession(join(root, 'busy-cutoff'));
      let busy = busyAtCutoff;
      await session.run(async () => {
        const writer = session.createRecorder(() => busy);
        const execution = (status: 'running' | 'finished') =>
          new ExecutionDump({
            id: 'work',
            name: 'work',
            logTime: 0,
            tasks: [
              {
                taskId: 'work',
                type: 'Log',
                status,
                param: {},
                recorder: [],
                executor: async () => {},
              },
            ],
          });
        const meta = {
          sdkVersion: 'fixture',
          groupName: 'work',
          modelBriefs: [],
        };
        writer.onExecutionUpdate(execution('running'), meta);
        const pending = writer.createSourceSnapshot('case', ['work']);
        busy = !busyAtCutoff;
        writer.onExecutionUpdate(execution('finished'), meta);
        const source = await pending;
        expect(source.collection?.status).toBe(
          busyAtCutoff ? 'partial' : 'complete',
        );
        expect(Boolean(source.collection?.reason)).toBe(busyAtCutoff);
        expect(read(source.dumpPath!).executions[0].tasks[0].status).toBe(
          'running',
        );
        busy = false;
      });
      await session.finish();
    },
  );

  it('releases finished writers immediately while preserving uncollected diagnostics until Session finish', async () => {
    const session = new ReportSession(join(root, 'released-records'));
    const sources: WorkflowReportSource[] = [];
    await session.run(async () => {
      for (let index = 0; index < 8; index++) {
        const a = agent();
        await a.recordToReport(`case-${index}`, {
          content: 'A'.repeat(64 * 1024),
        });
        if (index % 2 === 0)
          sources.push(
            (await a._createReportSource(
              `case-${index}`,
              a.dump.executions.map((e) => e.id!),
            ))!,
          );
        const writer = (a as any).reportManager.reportState.generator;
        await a.destroy();
        expect(writer.recorder.executions).toEqual([]);
        expect(writer.busy).toBeUndefined();
      }
    });
    rs.mocked(rename).mockClear();
    const uncollected = await session.finish();
    expect(rename).not.toHaveBeenCalled();
    expect(uncollected).toHaveLength(4);
    expect(
      uncollected.map((source) => read(source.dumpPath!).executions[0].name),
    ).toEqual(['Log - case-1', 'Log - case-3', 'Log - case-5', 'Log - case-7']);
    await session.prune();
    for (const source of [...sources, ...uncollected])
      expect(read(source!.dumpPath!).executions).toHaveLength(1);
  });

  it.each([true, false])(
    'records without publishing Agent HTML, generateReport=%s',
    async (enabled) => {
      const session = new ReportSession(join(root, 'records'));
      await session.run(async () => {
        const a = agent(enabled);
        await a.recordToReport('first');
        const first = await a._createReportSource(
          'case',
          a.dump.executions.map((e) => e.id!),
        );
        const cutoff = readFileSync(first!.dumpPath!, 'utf8');
        await a.recordToReport('later');
        const second = await a._createReportSource('case', [
          a.dump.executions.at(-1)!.id!,
        ]);
        expect(second!.sourcePath).toBe(first!.sourcePath);
        expect(read(second!.dumpPath!).executions[0].name).toBe('Log - later');
        expect(readFileSync(first!.dumpPath!, 'utf8')).toBe(cutoff);
        expect(a.reportFile).toBeUndefined();
        await a.destroy();
      });
      expect(await session.finish()).toEqual([]);
      expect(read(join(session.directory, 'report.json')).status).toBe(
        'complete',
      );
      expect(readdirSync(join(session.directory, 'screenshots'))).toHaveLength(
        1,
      );
      await session.prune();
      expect(existsSync(join(session.directory, 'data'))).toBe(false);
      expect(
        readdirSync(session.directory).filter((name) => name.endsWith('.json')),
      ).toHaveLength(2);
      expect(existsSync(join(root, 'standalone', 'report'))).toBe(false);
    },
  );

  it('preserves setup records when execution fails before any Node collects a source', async () => {
    const session = new ReportSession(join(root, 'setup-records'));
    await expect(
      session.run(async () => {
        const a = agent();
        await a.recordToReport('setup diagnostic');
        await a.destroy();
        throw new Error('setup failed');
      }),
    ).rejects.toThrow('setup failed');
    const sources = await session.finish();
    expect(sources).toHaveLength(1);
    expect(read(sources[0].dumpPath!).executions[0].name).toBe(
      'Log - setup diagnostic',
    );
    expect(await session.finish()).toBe(sources);
  });

  it('isolates concurrent Test hosts and adopts a previously unused external Agent', async () => {
    const borrowed = agent();
    await Promise.all(
      ['a', 'b'].map(async (name) => {
        const session = new ReportSession(join(root, name));
        await session.run(async () => {
          const a = name === 'a' ? borrowed : agent();
          await a._prepareForTestRunner();
          await a.recordToReport(name);
          await a.destroy();
        });
        const sources = await session.finish();
        expect(
          read(sources[0].dumpPath!).executions.map(
            (e: { name: string }) => e.name,
          ),
        ).toEqual([`Log - ${name}`]);
      }),
    );
    expect(existsSync(join(root, 'standalone', 'report'))).toBe(true); // factory path only; no page was written
    expect(
      readdirSync(join(root, 'standalone', 'report')).filter((name) =>
        name.endsWith('.html'),
      ),
    ).toEqual([]);
  });

  it('keeps pre-existing standalone history outside the adopted Test stream', async () => {
    const borrowed = agent();
    await borrowed.recordToReport('previous script');
    const previous = await borrowed.flushReport();
    const session = new ReportSession(join(root, 'adopted'));
    await session.run(async () => {
      await borrowed._prepareForTestRunner();
      await borrowed.recordToReport('current Test');
      await borrowed.destroy();
    });
    const sources = await session.finish();
    expect(
      read(sources[0].dumpPath!).executions.map(
        (e: { name: string }) => e.name,
      ),
    ).toEqual(['Log - current Test']);
    expect(readFileSync(previous!, 'utf8')).toContain('Log - previous script');
    expect(readFileSync(previous!, 'utf8')).not.toContain('Log - current Test');
  });

  it('retains active writer data and an immutable cutoff after the host returns', async () => {
    const session = new ReportSession(join(root, 'pending'));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let pending!: Promise<void>;
    let a!: Agent;
    await session.run(async () => {
      a = agent();
      pending = a.recordToReport('before pending').then(async () => {
        // Exercise the same operation guard as an actual long device action.
        await (a as any).reportManager.withReportOperation(async () => {
          await gate;
        });
        await a.recordToReport('late completion');
      });
      await a.flushReport();
      await Promise.resolve();
    });
    const sources = await session.finish();
    const frozen = readFileSync(sources[0].dumpPath!, 'utf8');
    expect(sources[0].collection?.status).toBe('partial');
    await session.prune();
    expect(existsSync(join(session.directory, 'data'))).toBe(true);
    release();
    await pending;
    await a.destroy();
    expect(readFileSync(sources[0].dumpPath!, 'utf8')).toBe(frozen);
    expect(read(join(session.directory, 'report.json')).status).toBe(
      'complete',
    );
  });
});
