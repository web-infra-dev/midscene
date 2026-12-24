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
  type ReportArtifactGroup,
  type ReportArtifactManifest,
  parseReportArtifactManifest,
} from '@midscene/shared/report-artifact';
import { uuid } from '@midscene/shared/utils';

const WINDOWS_RENAME_RETRY_DELAYS_MS = [25, 50, 100];

/** Retry transient Windows file locks without removing the previous report. */
export async function renameWithRetry(
  source: string,
  destination: string,
): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rename(source, destination);
      return;
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      const delayMs = WINDOWS_RENAME_RETRY_DELAYS_MS[attempt];
      if (
        process.platform !== 'win32' ||
        delayMs === undefined ||
        (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY')
      ) {
        throw error;
      }
      // An open handle can briefly block the source or destination on Windows.
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

/** Publish individual files atomically; readers never observe truncated JSON. */
export async function writeReportArtifactFile(
  path: string,
  content: string | Uint8Array,
): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${uuid()}.tmp`;
  try {
    await writeFile(temporary, content, 'utf8');
    await renameWithRetry(temporary, path);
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

/* One recorder owns each group and serializes its writes. Publish paths only
 * after the corresponding data file is on disk. */
export class ReportArtifactGroupStore {
  readonly group: ReportArtifactGroup;
  private readonly executionPaths = new Map<string, string>();

  constructor(
    private readonly root: string,
    id: string,
  ) {
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id))
      throw new Error('Invalid report artifact ID');
    this.group = { id, status: 'running', attributes: {}, dumps: [] };
  }

  async writeExecution(
    key: string,
    serialized: string,
    attributes: Record<string, string>,
  ): Promise<void> {
    const existing = this.executionPaths.get(key);
    const path =
      existing ?? `data/${this.group.id}/${this.executionPaths.size + 1}.json`;
    await writeReportArtifactFile(join(this.root, path), serialized);
    this.group.attributes = attributes;
    if (!existing) {
      this.executionPaths.set(key, path);
      this.group.dumps.push(path);
    }
  }
}

/** Stores report data without rendering HTML or owning execution resources. */
export class ReportArtifactStore {
  private readonly store: ReportArtifactGroupStore;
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
    this.store = new ReportArtifactGroupStore(root, reportId);
    this.manifest = {
      schemaVersion: 1,
      kind,
      status: 'running',
      reportId,
      entry,
      groups: [this.store.group],
    };
  }

  async writeExecution(
    key: string,
    serialized: string,
    attributes: Record<string, string>,
  ): Promise<void> {
    this.assertOpen();
    this.queue = this.queue.then(async () => {
      await this.store.writeExecution(key, serialized, attributes);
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
        this.store.group.status = 'complete';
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
    });
  }
}
