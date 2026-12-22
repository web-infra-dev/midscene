import { mkdir, readdir, rm } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import {
  type ReportArtifactManifest,
  parseReportArtifactManifest,
} from '@midscene/shared/report-artifact';
import { uuid } from '@midscene/shared/utils';
import { createExecutionContext } from '#yaml-execution-context';
import type { IReportGenerator } from '../report-generator';
import type { WorkflowReportSource } from '../test-runner/engine/types';
import type { ExecutionDump, ReportAttributes, ReportMeta } from '../types';
import {
  type ExecutionRecordSnapshot,
  ExecutionRecorder,
} from './execution-recorder';
import { normalizeStoredImageRef } from './image-reference';
import { PreEncodedAssetStore } from './pre-encoded-asset-store';
import {
  ReportArtifactGroupStore,
  writeReportArtifactFile,
} from './report-artifact-store';
import { TileDeltaImageEncoder } from './report-image-codec';
import { type ImageUrlRef, ReportImageStore } from './screenshot-store';

const contextKey = Symbol.for('@midscene/core/report-session/v1');
const host = globalThis as typeof globalThis & {
  [contextKey]?: ReturnType<typeof createExecutionContext<ReportSession>>;
};
host[contextKey] ??= createExecutionContext<ReportSession>();
const context = host[contextKey];

/** ReportSession exclusively creates the records directory. Only its
 * recorders contribute to this manifest, so disk is never an input. */
class SessionManifest {
  private readonly manifest: ReportArtifactManifest = {
    schemaVersion: 1,
    kind: 'test',
    reportId: uuid(),
    entry: 'index.html',
    status: 'running',
    groups: [],
  };
  private tail = Promise.resolve();
  private scheduled = false;

  constructor(private readonly directory: string) {}

  createGroup(id: string): ReportArtifactGroupStore {
    const store = new ReportArtifactGroupStore(this.directory, id);
    this.manifest.groups.push(store.group);
    return store;
  }

  flush(): Promise<void> {
    if (!this.scheduled) {
      this.scheduled = true;
      const write = () => {
        // Updates after this snapshot need a new flush behind this write.
        this.scheduled = false;
        const manifest = this.manifest;
        manifest.status = manifest.groups.every(
          (group) => group.status === 'complete',
        )
          ? 'complete'
          : 'running';
        parseReportArtifactManifest(manifest);
        return writeReportArtifactFile(
          join(this.directory, 'report.json'),
          JSON.stringify(manifest),
        );
      };
      // A failed write rejects its callers, but cannot block a later snapshot.
      this.tail = this.tail.then(write, write);
    }
    return this.tail;
  }
}

/** The execution host owns the records; Agents do not publish independent pages. */
export class ReportSession {
  private progress?: SessionManifest;
  private readonly writers = new Set<ReportSourceRecorder>();
  private ended = false;
  private completion?: Promise<WorkflowReportSource[]>;
  private ownership?: Promise<void>;

  constructor(readonly directory: string) {
    if (!isAbsolute(directory))
      throw new Error('Report session directory must be absolute.');
  }

  async run<T>(callback: () => Promise<T>): Promise<T> {
    if (this.ended) throw new Error('The report session has ended.');
    this.ownership ??= (async () => {
      await mkdir(dirname(this.directory), { recursive: true });
      await mkdir(this.directory);
      this.progress = new SessionManifest(this.directory);
    })();
    await this.ownership;
    return context.run(this, callback);
  }

  createRecorder(isBusy: () => boolean): ReportSourceRecorder {
    if (!this.progress)
      throw new Error('Start the report session before creating a writer.');
    if (this.ended)
      throw new Error('Cannot add a writer to an ended report session.');
    const writer = new ReportSourceRecorder(
      this.directory,
      this.progress,
      isBusy,
    );
    this.writers.add(writer);
    return writer;
  }

  /** Persist untraced setup/teardown evidence too, without waiting on device calls. */
  async finish(): Promise<WorkflowReportSource[]> {
    this.ended = true;
    this.completion ??= (async () => {
      if (!this.progress) return [];
      const writers = [...this.writers];
      const idle = writers.filter((writer) => !writer.isBusy());
      // Seal idle streams first, then freeze busy evidence before any await.
      const closing = ReportSourceRecorder.finalizeAll(idle, this.progress);
      const [, ...sources] = await Promise.all([
        closing,
        ...writers.map((writer) => writer.captureUncollected()),
      ]);
      return sources.filter((source) => source !== undefined);
    })();
    return this.completion;
  }

  /** Cutoff records remain authoritative facts; discard replaceable progress only after delivery. */
  async prune(): Promise<void> {
    if (!this.completion)
      throw new Error('Finish the report session before pruning it.');
    await this.completion;
    if (!this.progress) return;
    if (!this.writers.size) {
      await rm(this.directory, { recursive: true, force: true });
      return;
    }
    if ([...this.writers].some((writer) => writer.isBusy())) return;
    await rm(join(this.directory, 'data'), { recursive: true, force: true });
    await rm(join(this.directory, 'report.json'), { force: true });
    await PreEncodedAssetStore.prune(this.directory);
    const retained = new Set(
      [...this.writers].flatMap((writer) => [...writer.snapshotImages]),
    );
    const images = join(this.directory, 'screenshots');
    const files = await readdir(images).catch((error) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    for (const file of files)
      if (!retained.has(`./screenshots/${file}`)) await rm(join(images, file));
  }
}

export const currentReportSession = (): ReportSession | undefined =>
  context.getStore();

/** Structured Agent records and immutable Step cutoffs, with shared image assets. */
class ReportSourceRecorder implements IReportGenerator {
  readonly snapshotImages = new Set<string>();
  private readonly recorder = new ExecutionRecorder();
  private readonly id = uuid();
  private readonly images: ReportImageStore;
  private readonly store: ReportArtifactGroupStore;
  private readonly inlineEncoder: TileDeltaImageEncoder;
  private readonly preEncodedAssets: PreEncodedAssetStore;
  private readonly collected = new Set<string>();
  private sourcePath?: string;
  private queue: Promise<void> = Promise.resolve();
  private finalization?: Promise<undefined>;
  private uncollectedSource?: WorkflowReportSource;

  constructor(
    private readonly directory: string,
    private readonly progress: SessionManifest,
    private busy: (() => boolean) | undefined,
  ) {
    this.images = new ReportImageStore({
      mode: 'directory',
      reportPath: join(directory, `${this.id}.json`),
      screenshotsDir: join(directory, 'screenshots'),
    });
    this.store = progress.createGroup(this.id);
    this.inlineEncoder = new TileDeltaImageEncoder();
    this.preEncodedAssets = new PreEncodedAssetStore(
      directory,
      this.inlineEncoder.encoderId,
    );
  }

  getReportPath(): undefined {
    return undefined;
  }
  getImageEncoderContext():
    | {
        imageEncoder: TileDeltaImageEncoder;
        isRefAvailable: (id: string) => boolean;
      }
    | undefined {
    if (this.inlineEncoder.mode === 'off') return undefined;
    return {
      imageEncoder: this.inlineEncoder,
      isRefAvailable: (id) => this.preEncodedAssets.has(id),
    };
  }
  enableSourceSnapshots(): void {}
  isBusy(): boolean {
    return this.busy?.() ?? false;
  }

  onExecutionUpdate(
    execution: ExecutionDump,
    meta: ReportMeta,
    attributes: ReportAttributes = {},
  ): void {
    if (this.finalization)
      throw new Error('The report record stream has been finalized.');
    const key = this.recorder.record(execution, meta);
    const update = new ExecutionRecorder();
    update.record(execution, meta);
    const captured = update.capture();
    this.queue = this.queue.then(async () => {
      const serialized = await this.serialize(captured);
      await this.store.writeExecution(
        key,
        serialized,
        Object.fromEntries(
          Object.entries(attributes).map(([key, value]) => [
            key,
            String(value),
          ]),
        ),
      );
      await this.progress.flush();
    });
  }

  private async serialize(captured: ExecutionRecordSnapshot): Promise<string> {
    for (const screenshot of captured.screenshots) {
      const preEncoded = screenshot.encodedInlineAsset;
      const persistedRef = await this.images.persist(screenshot);
      screenshot.clearEncodedInlineAsset();
      if (preEncoded && persistedRef.path) {
        await this.preEncodedAssets.saveForFile(persistedRef.path, preEncoded);
      }
    }
    const references = new Map<string, ImageUrlRef>();
    for (const url of captured.referenceImageUrls)
      references.set(url, await this.images.persistReferenceImage(url));
    return JSON.stringify(
      JSON.parse(captured.dump.serializeWithReferenceImages(references)),
      (_key, value) => {
        const ref = normalizeStoredImageRef(value);
        if (!ref) return value;
        return {
          ...ref,
          storage: 'file',
          path: this.images.getFilePath(ref.id),
        };
      },
    );
  }

  async createSourceSnapshot(
    scopeId: string,
    executionIds?: readonly string[],
  ): Promise<WorkflowReportSource> {
    if (this.finalization)
      throw new Error('The report record stream has been finalized.');
    return this.snapshot(scopeId, executionIds);
  }

  private async snapshot(
    scopeId: string,
    executionIds?: readonly string[],
  ): Promise<WorkflowReportSource> {
    if (typeof scopeId !== 'string' || !scopeId.trim())
      throw new Error('Invalid report scope ID');
    // Freeze before any I/O: late progress cannot mutate this Step's evidence.
    const busyAtCutoff = this.isBusy();
    const captured = this.recorder.capture(
      executionIds,
      this.recorder.reportMeta ?? {
        sdkVersion: '',
        groupName: 'Test execution',
        modelBriefs: [],
      },
    );
    const path = join(this.directory, `${this.id}.${uuid()}.json`);
    const publication = this.queue.then(async () => {
      const serialized = await this.serialize(captured);
      await writeReportArtifactFile(path, serialized);
      JSON.parse(serialized, (_key, value) => {
        const ref = normalizeStoredImageRef(value);
        if (ref?.path) this.snapshotImages.add(ref.path);
        return value;
      });
      this.sourcePath ??= path;
      for (const execution of captured.dump.executions)
        if (execution.id) this.collected.add(execution.id);
    });
    this.queue = publication;
    await publication;
    return {
      sourcePath: this.sourcePath!,
      dumpPath: path,
      collection: {
        status: busyAtCutoff ? 'partial' : 'complete',
        capturedAt: captured.capturedAt,
        ...(busyAtCutoff
          ? {
              reason:
                'An Agent operation was still running at the snapshot cutoff.',
            }
          : {}),
      },
    };
  }

  async captureUncollected(): Promise<WorkflowReportSource | undefined> {
    if (this.finalization) {
      await this.finalization;
      const source = this.uncollectedSource;
      this.uncollectedSource = undefined;
      return source;
    }
    // A busy recorder stays open. Drain queued progress without waiting on
    // the device, even if every execution already has a snapshot.
    const source = await this.capturePending();
    await this.flush();
    return source;
  }

  private async capturePending(): Promise<WorkflowReportSource | undefined> {
    const ids = this.recorder.executions.flatMap((execution) =>
      execution.id && !this.collected.has(execution.id) ? [execution.id] : [],
    );
    return ids.length ? this.snapshot(this.id, ids) : undefined;
  }

  async flush(): Promise<void> {
    await this.queue;
  }

  finalize(): Promise<undefined> {
    return (
      this.finalization ??
      ReportSourceRecorder.finalizeAll([this], this.progress)
    );
  }

  static finalizeAll(
    writers: ReportSourceRecorder[],
    progress: SessionManifest,
  ): Promise<undefined> {
    const pending = writers.filter((writer) => !writer.finalization);
    if (!pending.length) return Promise.resolve(undefined);

    // Seal all participating streams before awaiting I/O. Concurrent Agent
    // finalizers share the result of the single manifest publication.
    const done = (async () => {
      for (const writer of pending) {
        await writer.flush();
        // Preserve setup/teardown evidence for later collection by the host.
        writer.uncollectedSource = await writer.capturePending();
      }
      for (const writer of pending) writer.store.group.status = 'complete';
      await progress.flush();
      for (const writer of pending) {
        writer.inlineEncoder.clear();
        writer.preEncodedAssets.clear();
        writer.recorder.clear();
        writer.collected.clear();
        writer.busy = undefined;
      }
      return undefined;
    })();
    for (const writer of pending) writer.finalization = done;
    return done;
  }
}
