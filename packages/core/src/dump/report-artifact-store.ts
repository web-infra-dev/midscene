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

/** Serialize the entire read/merge/write transaction across Node processes. */
export async function withReportArtifactLock<T>(
  root: string,
  publish: () => Promise<T>,
  timeoutMs = 10_000,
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

interface ManifestBatch {
  updates: ReportArtifactManifest[];
  accepting: boolean;
  done: Promise<void>;
}

// Test cases in one process share a report directory. Only the head batch
// competes for the cross-process lock, even on slow filesystems.
const pendingManifests = new Map<string, ManifestBatch>();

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
    previous.updates[0].kind === update.kind &&
    previous.updates[0].entry === update.entry
  ) {
    previous.updates.push(update);
    return previous.done;
  }

  const updates = [update];
  const write = () =>
    withReportArtifactLock(dirname(path), async () => {
      let base = update;
      if (mergeExisting) {
        const existing = await readFile(path, 'utf8').catch((error) => {
          if (error.code === 'ENOENT') return undefined;
          throw error;
        });
        if (existing !== undefined) {
          base = parseReportArtifactManifest(JSON.parse(existing));
          if (base.kind !== update.kind || base.entry !== update.entry)
            throw new Error(
              'Cannot combine reports with different kinds or entries',
            );
        }
      }

      // Close the batch before taking the snapshot. Later arrivals must wait
      // for their own atomic rename before reporting success.
      batch.accepting = false;
      const groups = new Map(base.groups.map((group) => [group.id, group]));
      let runner = base.runner;
      for (const manifest of updates) {
        for (const group of manifest.groups) groups.set(group.id, group);
        runner = manifest.runner ?? runner;
      }
      const merged = [...groups.values()];
      const manifest = parseReportArtifactManifest({
        ...base,
        groups: merged,
        runner,
        status: merged.every((group) => group.status === 'complete')
          ? 'complete'
          : 'running',
      });
      await writeReportArtifactFile(path, JSON.stringify(manifest));
    });

  // A fresh report is an ordered replacement. Keep it separate from merges.
  // A failed transaction rejects its callers but must not poison the next one.
  const batch: ManifestBatch = {
    updates,
    accepting: mergeExisting,
    done: (previous?.done ?? Promise.resolve())
      .then(write, write)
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
