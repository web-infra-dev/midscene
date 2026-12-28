/*
 * PERF INVARIANT — DO NOT reintroduce sync fs APIs (writeFileSync /
 * appendFileSync) in this file's write paths. `ReportGenerator` runs on
 * the Electron main event loop during agent execution, and a single
 * progress tick appends a multi-MB ExecutionDump payload. Sync I/O here
 * blocked the loop for 20+ seconds per run, freezing IPC, scrcpy and
 * every renderer round-trip. Always use `fs/promises`. See commit
 * 6a25e05c and `report-generator-async-contract.test.ts`.
 */
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import {
  appendFile as appendFileAsync,
  readFile as readFileAsync,
  rename as renameAsync,
  unlink as unlinkAsync,
  writeFile as writeFileAsync,
} from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { getMidsceneRunSubDir } from '@midscene/shared/common';
import {
  MIDSCENE_REPORT_QUIET,
  globalConfigManager,
} from '@midscene/shared/env';
import { getDebug, logReport } from '@midscene/shared/logger';
import { ifInBrowser, uuid } from '@midscene/shared/utils';
import {
  type ExecutionRecordSnapshot,
  ExecutionRecorder,
} from './dump/execution-recorder';
import {
  DATA_SCREENSHOT_MODE_ATTR,
  IMAGE_ENCODING_DELTA,
  generateAgentReportComment,
  generateDumpScriptTag,
  generateImageScriptTag,
  generateReportArtifactScriptTag,
  generateTestRunReportScriptTag,
  getBaseUrlFixScript,
  streamInlineReportImagesAsync,
} from './dump/html-utils';
import {
  type ScreenshotRef,
  normalizeStoredImageRef,
} from './dump/image-reference';
import { readReportArtifactManifest } from './dump/report-artifact-reader';
import { ReportArtifactStore } from './dump/report-artifact-store';
import { compactReportDumps } from './dump/report-dump-compactor';
import {
  type DeltaImagePayload,
  type EncodedInlineImage,
  type RawInlineImageEntry,
  TileDeltaImageEncoder,
} from './dump/report-image-codec';
import { type ImageUrlRef, ReportImageStore } from './dump/screenshot-store';
import type { WorkflowReportSource } from './test-runner/engine/types';
import { buildAgentTestRunReportDump } from './test-runner/reporting/agent-report';
import type { RunReportInput } from './test-runner/reporting/types';
import {
  type ExecutionDump,
  ReportActionDump,
  type ReportAttributes,
  type ReportMeta,
  type ScreenshotMode,
} from './types';
import { getReportTpl } from './utils';

const warnReport = getDebug('report-generator', { console: true });
const maxReportFilenameBytes = 255;

export interface IReportGenerator {
  /**
   * Write or update a single execution.
   * Inline reports append dump tags; directory reports replace the execution's
   * data file. Both retain the latest state for each stable execution ID.
   *
   * @param execution  Current execution's full data
   * @param reportMeta  Report-level metadata (groupName, sdkVersion, etc.)
   */
  onExecutionUpdate(
    execution: ExecutionDump,
    reportMeta: ReportMeta,
    attributes?: ReportAttributes,
  ): void;

  /**
   * @deprecated Use onExecutionUpdate instead. Kept for backward compatibility.
   */
  onDumpUpdate?(dump: ReportActionDump): void;

  /**
   * Wait for all queued write operations to complete.
   */
  flush(): Promise<void>;
  enableSourceSnapshots?(scopeId?: string): void;
  createSourceSnapshot?(
    scopeId: string,
    executionIds?: readonly string[],
  ): Promise<WorkflowReportSource | undefined>;

  /**
   * Finalize the report. Calls flush() internally.
   */
  finalize(): Promise<string | undefined>;

  getReportPath(): string | undefined;
  /** Publish a single root Runner snapshot into this Agent's existing report. */
  writeRunnerReport?(
    input: RunReportInput,
    scopeId: string,
    meta: ReportMeta,
  ): Promise<string | undefined>;
}

export const nullReportGenerator: IReportGenerator = {
  onExecutionUpdate: () => {},
  flush: async () => {},
  finalize: async () => undefined,
  getReportPath: () => undefined,
  writeRunnerReport: async () => undefined,
};

export function assertReportGenerationOptions(opts: {
  generateReport?: boolean;
  persistExecutionDump?: boolean;
}): void {
  if (opts.generateReport === false && opts.persistExecutionDump === true) {
    throw new Error(
      'persistExecutionDump cannot be true when generateReport is false',
    );
  }
}

export class ReportGenerator implements IReportGenerator {
  private reportPath: string;
  private screenshotMode: ScreenshotMode;
  private shouldPersistExecutionDump: boolean;
  private autoPrint: boolean;
  private firstWriteDone = false;
  private executionLogIndex = 0;
  private executionLogFileIndexByExecutionKey = new Map<string, number>();

  // Unique identifier for this report stream — used as data-group-id
  private readonly reportStreamId: string;

  // Tracks screenshots already written to disk (by id) to avoid duplicates
  private screenshotStore: ReportImageStore;
  private sourceStore?: ReportImageStore;
  private sourceDirectory?: string;
  private initialized = false;

  // Tracks the last execution + groupMeta for re-writing on finalize
  private lastExecution?: ExecutionDump;
  private lastReportMeta?: ReportMeta;
  private readonly recorder = new ExecutionRecorder();
  private readonly artifactStore?: ReportArtifactStore;
  private executionCommentKeyByObject = new WeakMap<ExecutionDump, string>();
  private executionCommentKeyIndex = 0;
  private reportAttributes: Record<string, string> = {};
  private agentCommentWritten = false;

  // write queue for serial execution
  private writeQueue: Promise<void> = Promise.resolve();
  private finalization?: Promise<string | undefined>;
  private sourcePublications = new Set<Promise<unknown>>();

  constructor(options: {
    reportPath: string;
    screenshotMode: ScreenshotMode;
    persistExecutionDump?: boolean;
    autoPrint?: boolean;
    reuseExistingReport?: boolean;
  }) {
    this.reportPath = options.reportPath;
    this.screenshotMode = options.screenshotMode;
    this.shouldPersistExecutionDump = options.persistExecutionDump ?? false;
    this.autoPrint = options.autoPrint ?? true;
    this.reportStreamId = uuid();
    if (this.screenshotMode === 'directory') {
      this.artifactStore = new ReportArtifactStore(
        dirname(this.reportPath),
        this.reportStreamId,
        'agent',
        options.reuseExistingReport,
        basename(this.reportPath),
      );
    }
    this.screenshotStore = new ReportImageStore({
      mode: this.screenshotMode === 'inline' ? 'inline' : 'directory',
      reportPath: this.reportPath,
      screenshotsDir: join(dirname(this.reportPath), 'screenshots'),
      writeInlineImage: async (id, base64, encoding) => {
        await appendFileAsync(
          this.reportPath,
          `\n${generateImageScriptTag(id, base64, encoding)}`,
        );
      },
      alsoWriteFileCopy: this.shouldPersistExecutionDump,
      reuseExistingReport: options.reuseExistingReport,
    });
    if (options.reuseExistingReport) {
      this.hydrateStateFromExistingReport();
    }
  }

  static create(
    reportFileName: string,
    opts: {
      generateReport?: boolean;
      persistExecutionDump?: boolean;
      outputFormat?: 'single-html' | 'html-and-external-assets';
      autoPrintReportMsg?: boolean;
      reuseExistingReport?: boolean;
    },
  ): IReportGenerator {
    assertReportGenerationOptions(opts);
    validateReportFileName(reportFileName, opts.outputFormat);
    if (opts.generateReport === false) return nullReportGenerator;

    // In browser environment, file system is not available
    if (ifInBrowser) return nullReportGenerator;

    const reportRootDir = getMidsceneRunSubDir('report');
    const outputDir = join(reportRootDir, reportFileName);
    const reportPath =
      opts.outputFormat === 'html-and-external-assets'
        ? join(outputDir, 'index.html')
        : join(reportRootDir, ensureHtmlFileName(reportFileName));
    return new ReportGenerator({
      reportPath,
      screenshotMode:
        opts.outputFormat === 'html-and-external-assets'
          ? 'directory'
          : 'inline',
      persistExecutionDump: opts.persistExecutionDump,
      autoPrint: opts.autoPrintReportMsg,
      reuseExistingReport: opts.reuseExistingReport,
    });
  }

  onExecutionUpdate(
    execution: ExecutionDump,
    reportMeta: ReportMeta,
    attributes?: ReportAttributes,
  ): void {
    this.assertOpen();
    this.lastExecution = execution;
    this.lastReportMeta = reportMeta;
    this.recorder.record(execution, reportMeta);
    this.mergeReportAttributes(attributes);
    this.writeQueue = this.writeQueue.then(async () => {
      await this.doWriteExecution(execution, reportMeta);
    });
  }

  async flush(): Promise<void> {
    await this.writeQueue;
  }

  async finalize(): Promise<string | undefined> {
    if (!this.finalization) {
      // Enqueue the final state before sealing the generator to new writes.
      if (this.lastExecution && this.lastReportMeta) {
        this.onExecutionUpdate(this.lastExecution, this.lastReportMeta);
      }
      this.finalization = this.finishPublication();
    }
    return this.finalization;
  }

  private async finishPublication(): Promise<string | undefined> {
    // Snapshots freeze independently of the HTML queue, but both must be on
    // disk before their backing executions and diagnostic data are released.
    await Promise.all([this.flush(), ...this.sourcePublications]);
    if (this.initialized) {
      if (this.artifactStore) {
        await this.artifactStore.finalize();
      } else {
        await this.appendAgentReportComment();
        try {
          await compactReportDumps(this.reportPath);
        } catch (error) {
          warnReport(
            `Failed to compact report ${this.reportPath}; keeping the uncompressed report: ${String(error)}`,
          );
        }
      }
    }
    this.recorder.clear();
    this.screenshotStore.clearEncoder();
    this.lastExecution = undefined;
    this.lastReportMeta = undefined;
    this.executionCommentKeyByObject = new WeakMap();
    this.executionLogFileIndexByExecutionKey.clear();
    return this.initialized ? this.reportPath : undefined;
  }

  private assertOpen(): void {
    if (this.finalization) throw new Error('The report has been finalized.');
  }

  getReportPath(): string | undefined {
    return this.reportPath;
  }

  async writeRunnerReport(
    input: RunReportInput,
    scopeId: string,
    meta: ReportMeta,
  ): Promise<string> {
    this.assertOpen();
    this.writeQueue = this.writeQueue.then(async () => {
      // This runs at YAML invocation completion, never on progress ticks. Keep
      // all file I/O asynchronous and publish atomically for an open viewer.
      const reportMeta = this.lastReportMeta ?? meta;
      const executions = this.recorder.executions;
      const agentDump = new ReportActionDump({ ...reportMeta, executions });
      const reportId =
        this.reportAttributes['data-report-id'] ??
        this.reportAttributes['data-group-id'] ??
        this.reportStreamId;
      const dump = buildAgentTestRunReportDump(input, agentDump, {
        reportId,
        scopeId,
        sourcePath: this.reportPath,
      });
      for (const diagnostic of dump.diagnostics ?? [])
        warnReport(diagnostic.message);
      this.enableSourceSnapshots(scopeId);
      const sourceDump = await this.serializeSourceDump();
      const images: string[] = [];
      const rewrittenImageMap = new Map<
        string,
        { id: string; mimeType: EncodedInlineImage['mimeType'] }
      >();
      if (this.screenshotMode === 'inline') {
        // Reuse inline images already persisted to this report verbatim (preserving
        // exact AI-input pixels without a second lossy encode pass), and fall back
        // to encoding only for screenshots not yet present in the report file.
        const existingInlineImages = new Map<string, RawInlineImageEntry>();
        if (existsSync(this.reportPath)) {
          for await (const image of streamInlineReportImagesAsync(
            this.reportPath,
          )) {
            existingInlineImages.set(image.id, {
              content: image.data,
              encoding: image.encoding,
            });
          }
        }
        const writtenIds = new Set<string>();
        const emitExistingChain = (
          assetId: string,
          seen = new Set<string>(),
        ): boolean => {
          if (writtenIds.has(assetId)) return true;
          if (seen.has(assetId)) return false;
          seen.add(assetId);
          const entry = existingInlineImages.get(assetId);
          if (!entry) return false;
          if (entry.encoding === IMAGE_ENCODING_DELTA) {
            const payload = JSON.parse(entry.content) as DeltaImagePayload;
            if (!emitExistingChain(payload.b, seen)) return false;
          }
          images.push(
            generateImageScriptTag(assetId, entry.content, entry.encoding),
          );
          writtenIds.add(assetId);
          return true;
        };

        let runnerEncoder: TileDeltaImageEncoder | undefined;
        try {
          for (const ref of sourceDump.images.values()) {
            const existingAssetId = ref.assetId ?? ref.id;
            if (emitExistingChain(existingAssetId)) {
              rewrittenImageMap.set(ref.id, {
                id: existingAssetId,
                mimeType: ref.mimeType as EncodedInlineImage['mimeType'],
              });
              continue;
            }
            runnerEncoder ??= new TileDeltaImageEncoder();
            const bytes = await readFileAsync(
              join(this.sourceDirectory!, ref.path!),
            );
            const dataUri = `data:${ref.mimeType};base64,${bytes.toString('base64')}`;
            const encoded = await runnerEncoder.encodeDataUri(ref.id, dataUri, {
              isRefAvailable: (id) => writtenIds.has(id),
            });
            if (!encoded.reused && !writtenIds.has(encoded.id)) {
              images.push(
                generateImageScriptTag(
                  encoded.id,
                  encoded.content,
                  encoded.encoding,
                ),
              );
              writtenIds.add(encoded.id);
            }
            rewrittenImageMap.set(ref.id, {
              id: encoded.id,
              mimeType: encoded.mimeType,
            });
          }
        } finally {
          runnerEncoder?.clear();
        }
      }
      if (this.artifactStore) {
        for (const execution of executions) {
          await this.writeExecution(
            execution,
            this.wrapAsReportDump(execution, reportMeta),
          );
        }
        if (!executions.length) {
          // An empty execution group still carries setup/collection diagnostics.
          await this.artifactStore.writeExecution(
            'empty',
            sourceDump.serialized,
            this.getDumpScriptAttributes(),
          );
          if (!this.initialized) {
            const marker = generateReportArtifactScriptTag('report.json');
            await writeFileAsync(
              this.reportPath,
              `${getReportTpl()}${getBaseUrlFixScript()}\n${marker}`,
            );
            this.initialized = true;
          }
        }
        await this.artifactStore.writeRunner(JSON.stringify(dump));
        if (!this.firstWriteDone) {
          this.firstWriteDone = true;
          this.printReportPath();
        }
        return;
      }
      // Rebuild from the owned dump and image index, never parse this HTML back.
      const renderedDump =
        this.screenshotMode === 'inline'
          ? JSON.stringify(JSON.parse(sourceDump.serialized), (_key, value) => {
              const ref = normalizeStoredImageRef(value);
              if (!ref) return value;
              const rewritten = rewrittenImageMap.get(ref.id);
              return {
                ...ref,
                ...(rewritten
                  ? {
                      assetId:
                        rewritten.id !== ref.id ? rewritten.id : undefined,
                      mimeType: rewritten.mimeType,
                    }
                  : {}),
                storage: 'inline',
                path: undefined,
              };
            })
          : sourceDump.serialized;
      const contents = `${getReportTpl()}${this.screenshotMode === 'directory' ? getBaseUrlFixScript() : ''}
${generateDumpScriptTag(renderedDump, this.getDumpScriptAttributes(), { compress: true })}
${images.join('\n')}
${generateTestRunReportScriptTag(dump)}
${generateAgentReportComment(agentDump)}`;
      mkdirSync(dirname(this.reportPath), { recursive: true });
      const temporaryPath = `${this.reportPath}.runner-${uuid()}.tmp`;
      try {
        await writeFileAsync(temporaryPath, contents);
        await renameAsync(temporaryPath, this.reportPath);
      } finally {
        await unlinkAsync(temporaryPath).catch((error) => {
          if (error.code !== 'ENOENT') throw error;
        });
      }
      this.initialized = true;
      if (!this.firstWriteDone) {
        this.firstWriteDone = true;
        this.printReportPath();
      }
    });
    await this.flush();
    return this.reportPath;
  }

  enableSourceSnapshots(scopeId = this.reportStreamId): void {
    if (
      !scopeId ||
      scopeId === '.' ||
      scopeId === '..' ||
      /[/\\]/.test(scopeId)
    )
      throw new Error('Invalid report scope ID');
    if (this.sourceStore) return;
    this.sourceDirectory = join(
      getMidsceneRunSubDir('test-results'),
      scopeId,
      'records',
    );
    this.sourceStore = new ReportImageStore({
      mode: 'directory',
      reportPath: join(this.sourceDirectory, 'source.json'),
      screenshotsDir: join(this.sourceDirectory, 'screenshots'),
    });
  }

  private async serializeSourceDump(snapshot?: ExecutionRecordSnapshot) {
    this.enableSourceSnapshots();
    const store = this.sourceStore!;
    const captured =
      snapshot ??
      this.recorder.capture(
        undefined,
        this.lastReportMeta ?? {
          sdkVersion: '',
          groupName: 'YAML execution',
          modelBriefs: [],
        },
      );
    const persistedScreenshotRefs = new Map<string, ScreenshotRef>();
    for (const screenshot of captured.screenshots) {
      persistedScreenshotRefs.set(
        screenshot.id,
        await store.persistFileCopy(screenshot),
      );
    }
    const references = new Map<string, ImageUrlRef>();
    const persistedReferenceRefs = new Map<string, ImageUrlRef>();
    for (const url of captured.referenceImageUrls) {
      const persistedRef = await store.persistReferenceImage(url);
      references.set(url, persistedRef);
      persistedReferenceRefs.set(persistedRef.id, persistedRef);
    }
    const images = new Map<
      string,
      ReturnType<typeof normalizeStoredImageRef> & {}
    >();
    const serialized = JSON.stringify(
      JSON.parse(captured.dump.serializeWithReferenceImages(references)),
      (_key, value) => {
        const ref = normalizeStoredImageRef(value);
        if (!ref) return value;
        if (ref.type === 'midscene_screenshot_ref') {
          const persisted = persistedScreenshotRefs.get(ref.id);
          const { assetId: _droppedInlineAssetId, ...baseRef } = ref;
          const stored: ScreenshotRef = {
            ...baseRef,
            mimeType: persisted?.mimeType ?? ref.mimeType,
            storage: 'file',
            path: persisted?.path ?? store.getFilePath(ref.id),
          };
          images.set(ref.id, stored);
          return stored;
        }
        const persisted = persistedReferenceRefs.get(ref.id);
        const { assetId: _droppedInlineAssetId, ...baseRef } = ref;
        const stored: ImageUrlRef = {
          ...baseRef,
          mimeType: persisted?.mimeType ?? ref.mimeType,
          storage: 'file',
          path: persisted?.path ?? store.getFilePath(ref.id),
        };
        images.set(ref.id, stored);
        return stored;
      },
    );
    return { serialized, images };
  }

  async createSourceSnapshot(
    scopeId: string,
    executionIds?: readonly string[],
  ): Promise<WorkflowReportSource & { dumpPath: string }> {
    this.assertOpen();
    if (!scopeId || basename(scopeId) !== scopeId)
      throw new Error('Invalid report scope ID');
    const snapshot = this.recorder.capture(
      executionIds,
      this.lastReportMeta ?? {
        sdkVersion: '',
        groupName: 'YAML execution',
        modelBriefs: [],
      },
    );
    const publication = (async () => {
      const { serialized } = await this.serializeSourceDump(snapshot);
      const dumpPath = join(
        this.sourceDirectory!,
        `${this.reportStreamId}.${scopeId}.${uuid()}.json`,
      );
      mkdirSync(dirname(dumpPath), { recursive: true });
      await writeFileAsync(dumpPath, serialized, { flag: 'wx' });
      return {
        sourcePath: this.reportPath,
        dumpPath,
        collection: {
          status: 'complete' as const,
          capturedAt: snapshot.capturedAt,
        },
      };
    })();
    this.sourcePublications.add(publication);
    try {
      return await publication;
    } finally {
      this.sourcePublications.delete(publication);
    }
  }

  private printReportPath(): void {
    if (!this.autoPrint || !this.reportPath) return;
    if (globalConfigManager.getEnvConfigInBoolean(MIDSCENE_REPORT_QUIET))
      return;

    if (this.screenshotMode === 'directory') {
      logReport(
        `Midscene - report file updated: npx serve ${dirname(this.reportPath)}`,
      );
    } else {
      logReport(`Midscene - report file updated: ${this.reportPath}`);
    }
  }

  private async doWriteExecution(
    execution: ExecutionDump,
    reportMeta: ReportMeta,
  ): Promise<void> {
    const singleDump = this.wrapAsReportDump(execution, reportMeta);

    const referenceImageRefs = await this.writeExecution(execution, singleDump);

    if (this.shouldPersistExecutionDump && !this.artifactStore) {
      await this.persistExecutionDumpToFile(
        execution,
        singleDump,
        referenceImageRefs,
      );
    }

    if (!this.firstWriteDone) {
      this.firstWriteDone = true;
      this.printReportPath();
    }
  }

  private mergeReportAttributes(attributes?: ReportAttributes): void {
    if (!attributes) {
      return;
    }

    for (const [key, value] of Object.entries(attributes)) {
      if (value === undefined || value === null) {
        continue;
      }
      this.reportAttributes[key] = String(value);
    }
  }

  private hydrateStateFromExistingReport(): void {
    if (!existsSync(this.reportPath)) {
      return;
    }

    if (this.artifactStore && !readReportArtifactManifest(this.reportPath)) {
      throw new Error(
        'Cannot reuse an incompatible directory report. Choose a new reportFileName or regenerate the report.',
      );
    }

    // Reuse existing report file and append new updates instead of rewriting.
    this.initialized = true;

    if (!this.shouldPersistExecutionDump) {
      return;
    }

    if (!existsSync(this.executionDumpDir)) return;
    const existingExecutionIndices = readdirSync(this.executionDumpDir)
      .map((name) => /^(\d+)\.execution\.json$/.exec(name)?.[1])
      .filter((index): index is string => Boolean(index))
      .map((index) => Number.parseInt(index, 10))
      .filter((index) => Number.isFinite(index));

    if (existingExecutionIndices.length > 0) {
      this.executionLogIndex = Math.max(...existingExecutionIndices);
    }
  }

  private getDumpScriptAttributes(): Record<string, string> {
    return {
      'data-group-id': this.reportStreamId,
      // Self-describe how this report file stores screenshots so consumers
      // (merge/delete) never have to guess the mode from the filesystem.
      [DATA_SCREENSHOT_MODE_ATTR]: this.screenshotMode,
      ...this.reportAttributes,
      'data-report-kind': 'agent',
    };
  }

  /**
   * Wrap an ExecutionDump + ReportMeta into a single-execution ReportActionDump.
   */
  private wrapAsReportDump(
    execution: ExecutionDump,
    reportMeta: ReportMeta,
  ): ReportActionDump {
    return new ReportActionDump({
      sdkVersion: reportMeta.sdkVersion,
      groupName: reportMeta.groupName,
      groupDescription: reportMeta.groupDescription,
      modelBriefs: reportMeta.modelBriefs,
      deviceType: reportMeta.deviceType,
      executions: [execution],
    });
  }

  /**
   * Append assets and a dump tag without duplicating mode-specific workflows.
   * The frontend deduplicates executions with the same id/name (keeps last).
   * Duplicate dump JSON is acceptable; only screenshots are deduplicated.
   *
   * All writes go through `fs/promises` so they run on libuv's thread pool
   * rather than blocking the Node event loop. A long agent run previously
   * appended multi-MB dumps (screenshots + serialized tasks) per progress
   * tick on the main thread, starving IPC and UI for >10s per stall.
   */
  private async writeExecution(
    execution: ExecutionDump,
    singleDump: ReportActionDump,
  ): Promise<Map<string, ImageUrlRef>> {
    const dir = dirname(this.reportPath);
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }

    // Initialize: write HTML template once
    if (!this.initialized) {
      const baseUrlFix =
        this.screenshotMode === 'directory' ? getBaseUrlFixScript() : '';
      const marker = this.artifactStore
        ? `\n${generateReportArtifactScriptTag('report.json')}`
        : '';
      await writeFileAsync(
        this.reportPath,
        `${getReportTpl()}${baseUrlFix}${marker}`,
      );
      this.initialized = true;
    }

    // Append new screenshots (skip already-written ones)
    for (const screenshot of execution.collectScreenshots()) {
      await this.sourceStore?.persistFileCopy(screenshot);
      await this.screenshotStore.persist(screenshot);
    }
    const referenceImageRefs = await this.persistReferenceImages(execution);

    // Publish the latest facts using the selected storage format.
    const serialized =
      singleDump.serializeWithReferenceImages(referenceImageRefs);
    if (this.artifactStore) {
      await this.artifactStore.writeExecution(
        this.getExecutionCommentKey(execution),
        serialized,
        this.getDumpScriptAttributes(),
      );
    } else {
      await appendFileAsync(
        this.reportPath,
        `\n${generateDumpScriptTag(serialized, this.getDumpScriptAttributes())}`,
      );
    }
    return referenceImageRefs;
  }

  private async persistReferenceImages(
    execution: ExecutionDump,
  ): Promise<Map<string, ImageUrlRef>> {
    const refs = new Map<string, ImageUrlRef>();
    for (const imageUrl of execution.getReferenceImageUrls()) {
      const ref = await this.screenshotStore.persistReferenceImage(imageUrl);
      refs.set(imageUrl, ref);
    }
    return refs;
  }

  private async appendAgentReportComment(): Promise<void> {
    if (
      this.agentCommentWritten ||
      !this.lastReportMeta ||
      this.recorder.executions.length === 0
    ) {
      return;
    }

    const reportDump = new ReportActionDump({
      sdkVersion: this.lastReportMeta.sdkVersion,
      groupName: this.lastReportMeta.groupName,
      groupDescription: this.lastReportMeta.groupDescription,
      modelBriefs: this.lastReportMeta.modelBriefs,
      deviceType: this.lastReportMeta.deviceType,
      executions: this.recorder.executions,
    });
    await appendFileAsync(
      this.reportPath,
      `\n${generateAgentReportComment(reportDump)}`,
    );
    this.agentCommentWritten = true;
  }

  private getExecutionLogKey(execution: ExecutionDump): string {
    if (!execution.id) {
      throw new Error(
        'ReportGenerator: execution.id is required for persisting execution dumps',
      );
    }
    return `id:${execution.id}`;
  }

  private getExecutionCommentKey(execution: ExecutionDump): string {
    if (execution.id) {
      return `id:${execution.id}`;
    }

    const existingKey = this.executionCommentKeyByObject.get(execution);
    if (existingKey) {
      return existingKey;
    }

    const key = `no-id:${this.executionCommentKeyIndex++}`;
    this.executionCommentKeyByObject.set(execution, key);
    return key;
  }

  private get executionDumpDir(): string {
    // Inline HTML files share their parent directory. Each needs its own
    // numbered JSON namespace; external-asset reports already have one.
    return this.screenshotMode === 'inline'
      ? join(
          dirname(this.reportPath),
          '.execution-dumps',
          basename(this.reportPath),
        )
      : dirname(this.reportPath);
  }

  private async persistExecutionDumpToFile(
    execution: ExecutionDump,
    singleDump: ReportActionDump,
    referenceImageRefs: ReadonlyMap<string, ImageUrlRef>,
  ): Promise<void> {
    const dir = this.executionDumpDir;
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }

    const executionLogKey = this.getExecutionLogKey(execution);
    let fileIndex =
      this.executionLogFileIndexByExecutionKey.get(executionLogKey);
    if (!fileIndex) {
      this.executionLogIndex += 1;
      fileIndex = this.executionLogIndex;
      this.executionLogFileIndexByExecutionKey.set(executionLogKey, fileIndex);
    }

    const fileName = `${fileIndex}.execution.json`;
    const filePath = join(dir, fileName);
    let serialized = singleDump.serializeWithReferenceImages(
      referenceImageRefs,
      2,
    );
    if (this.screenshotMode === 'inline') {
      // JSON is two directories below the HTML. Point to the existing file
      // copies so it can be consumed without resolving inline HTML assets.
      serialized = JSON.stringify(
        JSON.parse(serialized),
        (_key, value) => {
          const ref = normalizeStoredImageRef(value);
          return ref
            ? {
                ...ref,
                storage: 'file',
                path: `../../${this.screenshotStore.getFilePath(ref.id).replace(/^\.\//, '')}`,
              }
            : value;
        },
        2,
      );
    }
    await writeFileAsync(filePath, serialized, 'utf-8');
  }
}

function ensureHtmlFileName(reportFileName: string): string {
  return reportFileName.endsWith('.html')
    ? reportFileName
    : `${reportFileName}.html`;
}

function validateReportFileName(
  reportFileName: string,
  outputFormat?: 'single-html' | 'html-and-external-assets',
): void {
  if (!reportFileName?.trim()) {
    throw new Error('reportFileName must be a non-empty string');
  }

  if (/[\\/]/.test(reportFileName)) {
    throw new Error(
      'reportFileName must not contain path separators (`/` or `\\\\`)',
    );
  }

  if (/[:*?"<>|]/.test(reportFileName)) {
    throw new Error(
      'reportFileName contains illegal filename characters: : * ? " < > |',
    );
  }

  const filenameComponent =
    outputFormat === 'html-and-external-assets'
      ? reportFileName
      : ensureHtmlFileName(reportFileName);
  const filenameBytes = new TextEncoder().encode(filenameComponent).byteLength;
  if (filenameBytes > maxReportFilenameBytes) {
    throw new Error(
      `reportFileName produces a filename component of ${filenameBytes} UTF-8 bytes; maximum is ${maxReportFilenameBytes}`,
    );
  }
}
