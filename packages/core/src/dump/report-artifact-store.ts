import {
  mkdir,
  open,
  readFile,
  rename,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import {
  type ReportArtifactManifest,
  parseReportArtifactManifest,
} from '@midscene/shared/report-artifact';
import { uuid } from '@midscene/shared/utils';

/** Publish individual files atomically; readers never observe truncated JSON. */
export async function writeReportArtifactFile(
  path: string,
  content: string | Uint8Array,
): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${uuid()}.tmp`;
  try {
    await writeFile(temporary, content, 'utf8');
    await rename(temporary, path);
  } finally {
    await unlink(temporary).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
  }
}

const defaultLockTimeoutMs = 10_000;

/** Serialize the entire read/merge/write transaction across Node processes. */
export async function withReportArtifactLock<T>(
  root: string,
  publish: () => Promise<T>,
  timeoutMs = defaultLockTimeoutMs,
  lockFileName = '.report.json.lock',
): Promise<T> {
  const lockPath = resolve(root, lockFileName);
  await mkdir(dirname(lockPath), { recursive: true });
  const startedAt = Date.now();
  const acquire = async () => {
    while (true) {
      try {
        return await open(lockPath, 'wx');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        if (Date.now() - startedAt >= timeoutMs) {
          throw new Error(
            `Timed out waiting for report artifact lock ${lockPath}. Another publisher may still be running. If its owner crashed, remove the lock only after confirming that process has exited.`,
            { cause: error },
          );
        }
        await new Promise((resolve) =>
          setTimeout(resolve, 20 + Math.random() * 10),
        );
      }
    }
  };
  const lock = await acquire();
  try {
    await lock.writeFile(JSON.stringify({ pid: process.pid }));
    return await publish();
  } finally {
    // Never expire a live publisher's lock based on elapsed time: a slow
    // filesystem or paused process must not result in two simultaneous owners.
    await lock.close().finally(() => unlink(lockPath));
  }
}

type ManifestUpdates = [ReportArtifactManifest, ...ReportArtifactManifest[]];

interface ManifestBatch {
  updates: ManifestUpdates;
  accepting: boolean;
  done: Promise<void>;
}

// Only the head batch competes for the cross-process lock. The map tracks
// the tail so a replacement or an incompatible entry always breaks a batch.
const pendingManifests = new Map<string, ManifestBatch>();

function canMerge(
  base: ReportArtifactManifest,
  update: ReportArtifactManifest,
) {
  return base.kind === update.kind && base.entry === update.entry;
}

function mergeManifests(
  updates: Readonly<ManifestUpdates>,
  existing?: ReportArtifactManifest,
): ReportArtifactManifest {
  const base = existing ?? updates[0];
  const groups = new Map(existing?.groups.map((group) => [group.id, group]));
  let runner = existing?.runner;
  for (const update of updates) {
    if (!canMerge(base, update))
      throw new Error('Cannot combine reports with different kinds or entries');
    for (const group of update.groups) groups.set(group.id, group);
    runner = update.runner ?? runner;
  }
  const merged = [...groups.values()];
  return parseReportArtifactManifest({
    ...base,
    groups: merged,
    runner,
    status: merged.every((group) => group.status === 'complete')
      ? 'complete'
      : 'running',
  });
}

function publishManifest(
  path: string,
  update: ReportArtifactManifest,
  mergeExisting: boolean,
): Promise<void> {
  parseReportArtifactManifest(update);
  const previous = pendingManifests.get(path);
  if (
    mergeExisting &&
    previous?.accepting &&
    canMerge(previous.updates[0], update)
  ) {
    previous.updates.push(update);
    return previous.done;
  }

  const deadline = Date.now() + defaultLockTimeoutMs;
  const write = () =>
    withReportArtifactLock(
      dirname(path),
      async () => {
        let manifest = update;
        if (mergeExisting) {
          const existing = await readFile(path, 'utf8').catch((error) => {
            if (error.code === 'ENOENT') return undefined;
            throw error;
          });
          manifest = mergeManifests(
            batch.updates,
            existing === undefined
              ? undefined
              : parseReportArtifactManifest(JSON.parse(existing)),
          );
        }
        await writeReportArtifactFile(path, JSON.stringify(manifest));
      },
      // Time spent queued counts against retries. Always try a free lock once.
      Math.max(0, deadline - Date.now()),
    );

  // Collect one turn of completions, then seal even if another batch is
  // still running. Later callers get their own deadline and transaction.
  const batch: ManifestBatch = {
    updates: [update],
    accepting: mergeExisting,
    done: new Promise<void>((resolve) => setImmediate(resolve))
      .then(() => {
        batch.accepting = false;
        return previous ? previous.done.then(write, write) : write();
      })
      .finally(() => {
        if (pendingManifests.get(path) === batch) pendingManifests.delete(path);
      }),
  };
  pendingManifests.set(path, batch);
  return batch.done;
}

/** Stores report data without rendering HTML or owning execution resources. */
export class ReportArtifactStore {
  private readonly executionPaths = new Map<string, string>();
  private nextExecution = 0;
  private readonly manifest: ReportArtifactManifest;
  private queue: Promise<void> = Promise.resolve();
  private hasPublished = false;
  private finalization?: Promise<void>;

  constructor(
    private readonly root: string,
    reportId: string,
    kind: 'agent' | 'test' = 'agent',
    private readonly reuseExistingReport = false,
    entry = 'index.html',
  ) {
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(reportId))
      throw new Error('Invalid report artifact ID');
    this.manifest = {
      schemaVersion: 1,
      kind,
      status: 'running',
      reportId,
      entry,
      groups: [{ id: reportId, status: 'running', attributes: {}, dumps: [] }],
    };
  }

  async writeExecution(
    key: string,
    serialized: string,
    attributes: Record<string, string>,
  ): Promise<void> {
    this.assertOpen();
    this.queue = this.queue.then(async () => {
      let path = this.executionPaths.get(key);
      if (!path) {
        path = `data/${this.manifest.reportId}/${++this.nextExecution}.json`;
        this.executionPaths.set(key, path);
      }
      await writeReportArtifactFile(join(this.root, path), serialized);
      const group = this.manifest.groups[0];
      group.attributes = attributes;
      if (!group.dumps.includes(path)) group.dumps.push(path);
      await this.publish();
    });
    await this.queue;
  }

  async writeRunner(serialized: string): Promise<void> {
    this.assertOpen();
    this.queue = this.queue.then(async () => {
      const path = `data/${this.manifest.reportId}/runner.json`;
      await writeReportArtifactFile(join(this.root, path), serialized);
      this.manifest.runner = path;
      await this.publish();
    });
    await this.queue;
  }

  async finalize(): Promise<void> {
    if (!this.finalization) {
      this.finalization = this.queue = this.queue.then(async () => {
        this.manifest.status = 'complete';
        this.manifest.groups[0].status = 'complete';
        await this.publish();
      });
    }
    await this.finalization;
  }

  private assertOpen(): void {
    if (this.finalization)
      throw new Error('The report artifact stream has been finalized.');
  }

  private async publish(): Promise<void> {
    await publishManifest(
      resolve(this.root, 'report.json'),
      this.manifest,
      this.reuseExistingReport || this.hasPublished,
    );
    this.hasPublished = true;
  }
}
