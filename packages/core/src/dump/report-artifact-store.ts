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
  const temporary = `${path}.${uuid()}.tmp`;
  const writeTemp = () =>
    typeof content === 'string'
      ? writeFile(temporary, content, 'utf8')
      : writeFile(temporary, content);
  try {
    try {
      await writeTemp();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      await mkdir(dirname(path), { recursive: true });
      await writeTemp();
    }
    await rename(temporary, path);
  } catch (error) {
    await unlink(temporary).catch((unlinkError) => {
      if ((unlinkError as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw unlinkError;
      }
    });
    throw error;
  }
}

function shallowEqualRecord(
  a: Record<string, unknown>,
  b: Record<string, unknown>,
): boolean {
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) {
    if (a[key] !== b[key]) return false;
  }
  return true;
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

/** Stores report data without rendering HTML or owning execution resources. */
export class ReportArtifactStore {
  private readonly executionPaths = new Map<string, string>();
  private readonly dumpPathSet = new Set<string>();
  private nextExecution = 0;
  private readonly manifest: ReportArtifactManifest;
  private queue: Promise<void> = Promise.resolve();
  private hasPublished = false;
  private manifestDirty = false;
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
    await this.enqueue(async () => {
      let path = this.executionPaths.get(key);
      if (!path) {
        path = `data/${this.manifest.reportId}/${++this.nextExecution}.json`;
        this.executionPaths.set(key, path);
      }
      await writeReportArtifactFile(join(this.root, path), serialized);
      const group = this.manifest.groups[0];
      const isNewPath = !this.dumpPathSet.has(path);
      const attributesChanged = !shallowEqualRecord(
        group.attributes,
        attributes,
      );
      if (attributesChanged) {
        group.attributes = { ...attributes };
      }
      if (isNewPath) {
        this.dumpPathSet.add(path);
        group.dumps.push(path);
      }
      if (isNewPath || attributesChanged) {
        this.manifestDirty = true;
      }
      // Skip lock + manifest read/rewrite when report.json is already up to
      // date (same execution file updated in place with identical attributes
      // and no previously failed manifest publish pending).
      if (!this.hasPublished || this.manifestDirty) {
        await this.publish();
      }
    });
  }

  async writeRunner(serialized: string): Promise<void> {
    this.assertOpen();
    await this.enqueue(async () => {
      const path = `data/${this.manifest.reportId}/runner.json`;
      await writeReportArtifactFile(join(this.root, path), serialized);
      this.manifest.runner = path;
      this.manifestDirty = true;
      await this.publish();
    });
  }

  async finalize(): Promise<void> {
    if (!this.finalization) {
      this.finalization = this.enqueue(async () => {
        this.manifest.groups[0].status = 'complete';
        this.manifestDirty = true;
        await this.publish();
      });
    }
    await this.finalization;
  }

  private enqueue(operation: () => Promise<void>): Promise<void> {
    const run = this.queue.then(operation);
    this.queue = run.catch(() => {});
    return run;
  }

  private assertOpen(): void {
    if (this.finalization)
      throw new Error('The report artifact stream has been finalized.');
  }

  private async publish(): Promise<void> {
    const path = resolve(this.root, 'report.json');
    await withReportArtifactLock(this.root, async () => {
      let manifest = this.manifest;
      if (this.reuseExistingReport || this.hasPublished) {
        const existing = await readFile(path, 'utf8').catch((error) => {
          if (error.code === 'ENOENT') return undefined;
          throw error;
        });
        if (existing !== undefined) {
          const previous = parseReportArtifactManifest(JSON.parse(existing));
          if (
            previous.kind !== manifest.kind ||
            previous.entry !== manifest.entry
          )
            throw new Error(
              'Cannot combine reports with different kinds or entries',
            );
          manifest = {
            ...previous,
            groups: [
              ...new Map(
                [...previous.groups, ...manifest.groups].map((group) => [
                  group.id,
                  group,
                ]),
              ).values(),
            ],
            runner: manifest.runner ?? previous.runner,
          };
        }
      }
      manifest = {
        ...manifest,
        status: manifest.groups.every((group) => group.status === 'complete')
          ? 'complete'
          : 'running',
      };
      parseReportArtifactManifest(manifest);
      await writeReportArtifactFile(path, JSON.stringify(manifest));
      this.hasPublished = true;
      this.manifestDirty = false;
    });
  }
}
