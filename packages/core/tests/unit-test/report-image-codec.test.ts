import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import getSharp from '@midscene/shared/img/get-sharp';
import { afterEach, beforeEach, describe, expect, it } from '@rstest/core';
import { prepareRawScreenshot } from '../../src/agent/screenshot-preparation';
import {
  DUMP_ENCODING_GZIP_BASE64,
  IMAGE_ENCODING_DELTA,
  TileDeltaImageEncoder,
  createInlineImageResolver,
  decodeDumpTagContent,
  decodeInlineImageEntryAsync,
  extractImageByIdAsync,
  extractImageByIdSync,
  generateDumpScriptTag,
  generateImageScriptTag,
  resolveReportImageCompressionConfig,
  restoreImageReferences,
  streamInlineReportImagesAsync,
} from '../../src/dump';
import {
  ENCODED_ASSETS_DIR_NAME,
  loadPreEncodedAssetChain,
} from '../../src/dump/pre-encoded-asset-store';
import {
  readReportActionDump,
  readReportArtifactManifest,
  readReportDumpScripts,
} from '../../src/dump/report-artifact-reader';
import { ReportArtifactWriter } from '../../src/dump/report-artifact-writer';
import { compactReportDumps } from '../../src/dump/report-dump-compactor';
import { ReportSession } from '../../src/dump/report-session';
import {
  applyDeltaToRgb,
  findChangedTiles,
  packChangedTilesStrip,
} from '../../src/dump/tile-delta-math';
import {
  exportReportArtifact,
  splitReportHtmlByExecutionAsync,
} from '../../src/report';
import {
  mergeReportFilesAsync,
  reportFileToMarkdown,
  splitReportFileAsync,
} from '../../src/report-cli';
import { ReportGenerator } from '../../src/report-generator';
import { ScreenshotItem } from '../../src/screenshot-item';
import { ExecutionDump, ReportActionDump } from '../../src/types';

async function createSyntheticPngDataUri(
  width: number,
  height: number,
  drawPixel: (x: number, y: number) => [number, number, number],
): Promise<string> {
  const sharp = await getSharp();
  const rgb = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b] = drawPixel(x, y);
      const idx = (y * width + x) * 3;
      rgb[idx] = r;
      rgb[idx + 1] = g;
      rgb[idx + 2] = b;
    }
  }
  const png = await sharp(rgb, {
    raw: { width, height, channels: 3 },
  })
    .png()
    .toBuffer();
  return `data:image/png;base64,${png.toString('base64')}`;
}

describe('TileDeltaImageEncoder and compressed report pipeline', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = join(
      tmpdir(),
      `midscene-image-codec-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    mkdirSync(tmpDir, { recursive: true });
  });

  afterEach(() => {
    if (existsSync(tmpDir)) {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('deduplicates identical frames, encodes tile deltas, and matches AI JPEG bytes identically', async () => {
    const w = 160;
    const h = 160;
    const frame0 = await createSyntheticPngDataUri(w, h, (x, y) => [
      (x * 2) % 256,
      (y * 2) % 256,
      120,
    ]);
    // Frame 1 modifies only a small 16x16 patch in the center
    const frame1 = await createSyntheticPngDataUri(w, h, (x, y) => {
      if (x >= 64 && x < 80 && y >= 64 && y < 80) {
        return [250, 20, 20];
      }
      return [(x * 2) % 256, (y * 2) % 256, 120];
    });

    const encoder = new TileDeltaImageEncoder({ mode: 'delta' });
    expect(resolveReportImageCompressionConfig()).toMatchObject({
      mode: 'delta',
      format: 'webp',
      quality: 75,
    });
    const written = new Set<string>();
    const stored = new Map<string, { content: string; encoding?: string }>();

    // Frame 0 via unified prepareRawScreenshot
    const prep0 = await prepareRawScreenshot(frame0, {
      imageEncoder: encoder,
      isRefAvailable: (id) => written.has(id),
    });
    expect(prep0.encodedAsset).toBeDefined();
    expect(prep0.encodedAsset?.mimeType).toBe('image/webp');
    expect(prep0.encodedAsset?.encoding).toBeUndefined();
    written.add(prep0.encodedAsset!.id);
    stored.set(prep0.encodedAsset!.id, {
      content: prep0.encodedAsset!.content,
      encoding: prep0.encodedAsset!.encoding,
    });

    // Exact duplicate of frame 0 reuses frame 0's canonical ID with zero extra bytes
    const prep0Dup = await prepareRawScreenshot(frame0, {
      imageEncoder: encoder,
      isRefAvailable: (id) => written.has(id),
    });
    expect(prep0Dup.encodedAsset?.reused).toBe(true);
    expect(prep0Dup.encodedAsset?.id).toBe(prep0.encodedAsset!.id);
    expect(prep0Dup.base64).toBe(prep0.base64);

    // Frame 1 encodes as a small delta referencing frame 0
    const prep1 = await prepareRawScreenshot(frame1, {
      imageEncoder: encoder,
      isRefAvailable: (id) => written.has(id),
    });
    expect(prep1.encodedAsset?.reused).toBe(false);
    expect(prep1.encodedAsset?.encoding).toBe(IMAGE_ENCODING_DELTA);
    expect(prep1.encodedAsset?.baseId).toBe(prep0.encodedAsset!.id);
    written.add(prep1.encodedAsset!.id);
    stored.set(prep1.encodedAsset!.id, {
      content: prep1.encodedAsset!.content,
      encoding: prep1.encodedAsset!.encoding,
    });

    // Reconstructing frame 1 from the stored delta yields the EXACT SAME JPEG bytes sent to AI
    const reconstructed1 = await decodeInlineImageEntryAsync(
      prep1.encodedAsset!.id,
      stored,
    );
    const aiHash = createHash('sha256').update(prep1.base64).digest('hex');
    const reportHash = createHash('sha256')
      .update(reconstructed1)
      .digest('hex');
    expect(reportHash).toBe(aiHash);
  });

  it('compresses dump scripts with gzip-base64 and round-trips through readers and compactor', async () => {
    const htmlPath = join(tmpDir, 'gzip-dump.html');
    const largePayload = JSON.stringify({
      sdkVersion: '1.0.0-test',
      groupName: 'gzip-test',
      modelBriefs: [],
      executions: [
        {
          id: 'exec-1',
          logTime: 1000,
          name: 'repeated-data',
          tasks: Array.from({ length: 120 }, (_, idx) => ({
            taskId: `task-${idx}`,
            type: 'Insight',
            subType: 'Locate',
            status: 'finished',
            param: {
              prompt: `locate element number ${idx} with repeated context text for compression threshold verification`,
            },
            recorder: [],
          })),
        },
      ],
    });

    const compressedTag = generateDumpScriptTag(
      largePayload,
      { 'data-group-id': 'group-gzip', 'data-screenshot-mode': 'inline' },
      { compress: true },
    );
    expect(compressedTag).toContain(
      `data-encoding="${DUMP_ENCODING_GZIP_BASE64}"`,
    );
    expect(compressedTag.length).toBeLessThan(largePayload.length / 3);

    writeFileSync(
      htmlPath,
      `<!doctype html><html><body><div id="root"></div>${compressedTag}</body></html>`,
      'utf-8',
    );

    const dump = await readReportActionDump(htmlPath);
    expect(dump.groupName).toBe('gzip-test');
    expect(dump.executions).toHaveLength(1);
    expect(dump.executions[0].tasks).toHaveLength(120);

    const scripts = readReportDumpScripts(htmlPath);
    expect(scripts).toHaveLength(1);
    expect(JSON.parse(scripts[0].content).groupName).toBe('gzip-test');

    // Test decodeDumpTagContent on both compressed and plain tags
    const openEnd = compressedTag.indexOf('>') + 1;
    const decoded = decodeDumpTagContent(
      compressedTag.slice(0, openEnd),
      compressedTag.slice(openEnd, compressedTag.lastIndexOf('</script>')),
    );
    expect(decoded).toBe(largePayload);

    // Compacting an uncompressed report compresses its dump
    const uncompressedPath = join(tmpDir, 'uncompressed-dump.html');
    const plainTag = generateDumpScriptTag(largePayload, {
      'data-group-id': 'group-plain',
      'data-screenshot-mode': 'inline',
    });
    writeFileSync(
      uncompressedPath,
      `<!doctype html><html><body><div id="root"></div>${plainTag}</body></html>`,
      'utf-8',
    );
    const result = await compactReportDumps(uncompressedPath);
    expect(result.afterBytes).toBeLessThan(result.beforeBytes);
    const compactedHtml = readFileSync(uncompressedPath, 'utf-8');
    expect(compactedHtml).toContain(
      `data-encoding="${DUMP_ENCODING_GZIP_BASE64}"`,
    );
    const compactedDump = await readReportActionDump(uncompressedPath);
    expect(compactedDump.executions[0].tasks).toHaveLength(120);
  });

  it('supports ReportGenerator, exportReportArtifact, splitReportHtmlByExecutionAsync, and reportFileToMarkdown on delta-compressed reports', async () => {
    const reportPath = join(tmpDir, 'agent-compressed.html');
    const w = 160;
    const h = 160;
    const frame0 = await createSyntheticPngDataUri(w, h, (x, y) => [
      30,
      (x + y) % 256,
      200,
    ]);
    const frame1 = await createSyntheticPngDataUri(w, h, (x, y) =>
      x >= 32 && x < 64 && y >= 32 && y < 64
        ? [255, 240, 0]
        : [30, (x + y) % 256, 200],
    );

    const generator = new ReportGenerator({
      reportPath,
      screenshotMode: 'inline',
      autoPrint: false,
    });
    const encoderCtx = generator.getImageEncoderContext();
    expect(encoderCtx).toBeDefined();

    const prep0 = await prepareRawScreenshot(frame0, encoderCtx);
    const shot0 = ScreenshotItem.create(prep0.base64, 1000, prep0.encodedAsset);
    const exec0 = new ExecutionDump({
      id: 'exec-0',
      logTime: 1000,
      name: 'step-0',
      tasks: [
        {
          taskId: 't0',
          type: 'Insight',
          subType: 'Locate',
          status: 'finished',
          param: { prompt: 'click button 0' },
          uiContext: {
            screenshot: shot0,
            shotSize: prep0.shotSize,
            shrunkShotToLogicalRatio: 1,
          },
          recorder: [],
          executor: async () => undefined,
        },
      ],
    });
    generator.onExecutionUpdate(exec0, {
      sdkVersion: '1.0.0-test',
      groupName: 'delta-e2e',
      modelBriefs: [],
    });
    await generator.flush();

    const prep1 = await prepareRawScreenshot(frame1, encoderCtx);
    const shot1 = ScreenshotItem.create(prep1.base64, 2000, prep1.encodedAsset);
    const exec1 = new ExecutionDump({
      id: 'exec-1',
      logTime: 2000,
      name: 'step-1',
      tasks: [
        {
          taskId: 't1',
          type: 'Insight',
          subType: 'Locate',
          status: 'finished',
          param: { prompt: 'click button 1' },
          uiContext: {
            screenshot: shot1,
            shotSize: prep1.shotSize,
            shrunkShotToLogicalRatio: 1,
          },
          recorder: [],
          executor: async () => undefined,
        },
      ],
    });
    generator.onExecutionUpdate(exec1, {
      sdkVersion: '1.0.0-test',
      groupName: 'delta-e2e',
      modelBriefs: [],
    });
    await generator.finalize();

    const html = readFileSync(reportPath, 'utf-8');
    expect(html).toContain('data-encoding="delta"');

    // Synchronous extraction must fail fast on delta-encoded inline images
    expect(() => extractImageByIdSync(reportPath, shot1.id)).toThrow(
      /extractImageByIdAsync/,
    );

    // Async image extraction reconstructs delta frame to exact AI JPEG bytes
    const extracted = await extractImageByIdAsync(reportPath, shot1.id);
    expect(extracted).toBe(prep1.base64);

    // Stream inline images yields encoding metadata
    const seenEncodings = new Map<string, string | undefined>();
    for await (const img of streamInlineReportImagesAsync(reportPath)) {
      seenEncodings.set(img.id, img.encoding);
    }
    expect(seenEncodings.get(shot1.id)).toBe(IMAGE_ENCODING_DELTA);

    // Export to single-html and directory mode both succeed
    const exportedSingle = await exportReportArtifact({
      reportPath,
      outputDir: join(tmpDir, 'export-single'),
      reportFileName: 'compressed',
      outputFormat: 'single-html',
    });
    expect(existsSync(exportedSingle)).toBe(true);

    const exportedDir = await exportReportArtifact({
      reportPath,
      outputDir: join(tmpDir, 'export-dir'),
      reportFileName: 'externalized',
      outputFormat: 'html-and-external-assets',
    });
    expect(existsSync(exportedDir)).toBe(true);

    // Split and markdown export work on delta-compressed single HTML
    const splitRes = await splitReportHtmlByExecutionAsync({
      htmlPath: reportPath,
      outputDir: join(tmpDir, 'split-out'),
    });
    expect(splitRes.executionJsonFiles).toHaveLength(2);
    expect(splitRes.screenshotFiles.length).toBeGreaterThanOrEqual(2);

    const mdRes = await reportFileToMarkdown({
      htmlPath: reportPath,
      outputDir: join(tmpDir, 'md-out'),
    });
    expect(mdRes.markdownFiles).toHaveLength(1);
    expect(mdRes.screenshotFiles.length).toBeGreaterThanOrEqual(2);
  });

  it('generates image script tags with optional delta encoding attribute', () => {
    const plain = generateImageScriptTag('id1', 'data:image/avif;base64,AAA');
    expect(plain).toBe(
      '<script type="midscene-image" data-id="id1">data:image/avif;base64,AAA</script>',
    );
    const delta = generateImageScriptTag('id2', '{"b":"id1"}', 'delta');
    expect(delta).toBe(
      '<script type="midscene-image" data-id="id2" data-encoding="delta">{"b":"id1"}</script>',
    );
  });

  it('keeps ReportSession AI screenshots and published single-HTML report byte-identical via pre-encoded assets', async () => {
    const sessionDir = join(tmpDir, 'session-records');
    const session = new ReportSession(sessionDir);

    const w = 160;
    const h = 160;
    const frame0 = await createSyntheticPngDataUri(w, h, (x, y) => [
      30,
      (x + y) % 256,
      200,
    ]);
    const frame1 = await createSyntheticPngDataUri(w, h, (x, y) =>
      x >= 32 && x < 64 && y >= 32 && y < 64
        ? [255, 240, 0]
        : [30, (x + y) % 256, 200],
    );

    let aiJpeg0 = '';
    let aiJpeg1 = '';
    let assetId0 = '';
    let assetId1 = '';
    let snapshotDumpPath = '';

    await session.run(async () => {
      const recorder = session.createRecorder(() => false);
      const encoderCtx = recorder.getImageEncoderContext();
      expect(encoderCtx).toBeDefined();

      const prep0 = await prepareRawScreenshot(frame0, encoderCtx);
      aiJpeg0 = prep0.base64;
      assetId0 = prep0.encodedAsset!.id;
      const shot0 = ScreenshotItem.create(
        prep0.base64,
        1000,
        prep0.encodedAsset,
      );
      recorder.onExecutionUpdate(
        new ExecutionDump({
          id: 'session-exec-0',
          logTime: 1000,
          name: 'session-step-0',
          tasks: [
            {
              taskId: 'st0',
              type: 'Insight',
              subType: 'Locate',
              status: 'finished',
              param: { prompt: 'click 0' },
              uiContext: {
                screenshot: shot0,
                shotSize: prep0.shotSize,
                shrunkShotToLogicalRatio: 1,
              },
              recorder: [],
              executor: async () => undefined,
            },
          ],
        }),
        {
          sdkVersion: '1.0.0-test',
          groupName: 'session-delta',
          modelBriefs: [],
        },
      );
      await recorder.flush();

      const prep1 = await prepareRawScreenshot(frame1, encoderCtx);
      aiJpeg1 = prep1.base64;
      assetId1 = prep1.encodedAsset!.id;
      expect(prep1.encodedAsset?.encoding).toBe(IMAGE_ENCODING_DELTA);
      expect(prep1.encodedAsset?.baseId).toBe(assetId0);

      const shot1 = ScreenshotItem.create(
        prep1.base64,
        2000,
        prep1.encodedAsset,
      );
      recorder.onExecutionUpdate(
        new ExecutionDump({
          id: 'session-exec-1',
          logTime: 2000,
          name: 'session-step-1',
          tasks: [
            {
              taskId: 'st1',
              type: 'Insight',
              subType: 'Locate',
              status: 'finished',
              param: { prompt: 'click 1' },
              uiContext: {
                screenshot: shot1,
                shotSize: prep1.shotSize,
                shrunkShotToLogicalRatio: 1,
              },
              recorder: [],
              executor: async () => undefined,
            },
          ],
        }),
        {
          sdkVersion: '1.0.0-test',
          groupName: 'session-delta',
          modelBriefs: [],
        },
      );

      // Snapshot ONLY execution 1 (whose screenshot is a delta referencing execution 0)
      // to verify base frame dependency emission from encoded-assets works even across partial snapshots.
      const snapshot = await recorder.createSourceSnapshot('scope-1', [
        'session-exec-1',
      ]);
      snapshotDumpPath = snapshot.dumpPath!;
    });

    await session.finish();
    expect(existsSync(join(sessionDir, 'encoded-assets'))).toBe(true);

    const publishedHtml = join(tmpDir, 'published-session-report.html');
    const writer = new ReportArtifactWriter(
      publishedHtml,
      false,
      'test',
      'run-session-1',
    );
    await writer.initialize();
    await writer.addGroup(
      'group-1',
      readFileSync(snapshotDumpPath, 'utf-8'),
      snapshotDumpPath,
      { 'data-report-id': 'group-1' },
    );
    await writer.finish();

    const html = readFileSync(publishedHtml, 'utf-8');
    expect(html).toContain(`data-id="${assetId0}"`);
    expect(html).toContain(
      `data-id="${assetId1}" data-encoding="${IMAGE_ENCODING_DELTA}"`,
    );

    // Keyframe is stored verbatim as WebP (no double re-encode); decoding it
    // produces the exact JPEG Q90 sent to AI, and the delta frame reconstructs
    // byte-for-byte to AI's JPEG Q90.
    const extracted0 = await extractImageByIdAsync(publishedHtml, assetId0);
    expect(extracted0?.startsWith('data:image/webp;base64,')).toBe(true);
    const sharp = await getSharp();
    const { data: keyRgb, info: keyInfo } = await sharp(
      Buffer.from(extracted0!.slice(extracted0!.indexOf(',') + 1), 'base64'),
    )
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const keyJpegBuf = await sharp(keyRgb, {
      raw: { width: keyInfo.width, height: keyInfo.height, channels: 3 },
    })
      .jpeg({ quality: 90 })
      .toBuffer();
    expect(`data:image/jpeg;base64,${keyJpegBuf.toString('base64')}`).toBe(
      aiJpeg0,
    );
    expect(await extractImageByIdAsync(publishedHtml, assetId1)).toBe(aiJpeg1);

    await session.prune();
    expect(existsSync(join(sessionDir, 'encoded-assets'))).toBe(false);
  });

  it('re-persists deduplicated delta screenshots across repeated updates and source snapshots without failing', async () => {
    const reportPath = join(tmpDir, 'repeat-delta-dedupe.html');
    const w = 160;
    const h = 160;
    const frame0 = await createSyntheticPngDataUri(w, h, (x, y) => [
      30,
      (x + y) % 256,
      200,
    ]);
    const frame1 = await createSyntheticPngDataUri(w, h, (x, y) =>
      x >= 32 && x < 64 && y >= 32 && y < 64
        ? [255, 240, 0]
        : [30, (x + y) % 256, 200],
    );

    const generator = new ReportGenerator({
      reportPath,
      screenshotMode: 'inline',
      autoPrint: false,
    });
    const encoderCtx = generator.getImageEncoderContext();
    expect(encoderCtx).toBeDefined();

    // Frame 0 (keyframe)
    const prep0 = await prepareRawScreenshot(frame0, encoderCtx);
    const shot0 = ScreenshotItem.create(prep0.base64, 1000, prep0.encodedAsset);
    const exec = new ExecutionDump({
      id: 'exec-repeat',
      logTime: 1000,
      name: 'repeat-updates',
      tasks: [
        {
          taskId: 't0',
          type: 'Insight',
          subType: 'Locate',
          status: 'finished',
          param: { prompt: 'step 0' },
          uiContext: {
            screenshot: shot0,
            shotSize: prep0.shotSize,
            shrunkShotToLogicalRatio: 1,
          },
          recorder: [],
          executor: async () => undefined,
        },
      ],
    });
    generator.onExecutionUpdate(exec, {
      sdkVersion: '1.0.0-test',
      groupName: 'repeat-dedupe',
      modelBriefs: [],
    });
    await generator.flush();

    // Frame 1 (delta referencing frame 0)
    const prep1 = await prepareRawScreenshot(frame1, encoderCtx);
    expect(prep1.encodedAsset?.encoding).toBe(IMAGE_ENCODING_DELTA);
    const shot1 = ScreenshotItem.create(prep1.base64, 2000, prep1.encodedAsset);
    exec.tasks.push({
      taskId: 't1',
      type: 'Insight',
      subType: 'Locate',
      status: 'finished',
      param: { prompt: 'step 1' },
      uiContext: {
        screenshot: shot1,
        shotSize: prep1.shotSize,
        shrunkShotToLogicalRatio: 1,
      },
      recorder: [],
      executor: async () => undefined,
    });
    generator.onExecutionUpdate(exec, {
      sdkVersion: '1.0.0-test',
      groupName: 'repeat-dedupe',
      modelBriefs: [],
    });
    await generator.flush();

    // Frame 2: exact duplicate of delta frame 1 (reused=true, assetId=shot1.id)
    const prep2 = await prepareRawScreenshot(frame1, encoderCtx);
    expect(prep2.encodedAsset?.reused).toBe(true);
    expect(prep2.encodedAsset?.id).toBe(shot1.id);
    const shot2 = ScreenshotItem.create(prep2.base64, 3000, prep2.encodedAsset);
    exec.tasks.push({
      taskId: 't2',
      type: 'Insight',
      subType: 'Locate',
      status: 'finished',
      param: { prompt: 'step 2' },
      uiContext: {
        screenshot: shot2,
        shotSize: prep2.shotSize,
        shrunkShotToLogicalRatio: 1,
      },
      recorder: [],
      executor: async () => undefined,
    });
    generator.onExecutionUpdate(exec, {
      sdkVersion: '1.0.0-test',
      groupName: 'repeat-dedupe',
      modelBriefs: [],
    });
    await generator.flush();

    // Another progress update on the same execution must re-persist shot2
    // without trying to synchronously extract the delta image from HTML.
    generator.onExecutionUpdate(exec, {
      sdkVersion: '1.0.0-test',
      groupName: 'repeat-dedupe',
      modelBriefs: [],
    });
    await generator.flush();

    // In-flight synchronous base64 read on a recently persisted delta screenshot
    // resolves from the bounded encoder window without failing.
    expect(shot1.base64).toBe(prep1.base64);
    expect(await ScreenshotItem.loadBase64Async(shot2)).toBe(prep1.base64);

    // Source snapshots enabled mid-run must also recover inline delta frames asynchronously.
    const snapshot = await generator.createSourceSnapshot('scope-mid-run');
    expect(existsSync(snapshot.dumpPath)).toBe(true);

    await generator.finalize();
    // Even after finalize() clears the encoder window, async recovery reconstructs delta frames.
    expect(await ScreenshotItem.loadBase64Async(shot1)).toBe(prep1.base64);
    expect(await extractImageByIdAsync(reportPath, shot1.id)).toBe(
      prep1.base64,
    );
    // Persisted keyframe also recovers as image/jpeg (not image/webp) for AI consistency.
    const recoveredKeyframe = await ScreenshotItem.loadBase64Async(shot0);
    expect(recoveredKeyframe.startsWith('data:image/jpeg;base64,')).toBe(true);
  });

  it('bounds cached AI JPEGs in both delta and single modes and recovers evicted duplicates', async () => {
    for (const mode of ['delta', 'single'] as const) {
      const encoder = new TileDeltaImageEncoder({
        mode,
        maxRefFrames: 2,
      });
      const frames: string[] = [];
      const ids: string[] = [];
      for (let i = 0; i < 5; i++) {
        const uri = await createSyntheticPngDataUri(64, 64, (x, y) => [
          (x * (i + 1) * 7) % 256,
          (y * (i + 2) * 5) % 256,
          (i * 53) % 256,
        ]);
        frames.push(uri);
        const encoded = await encoder.encodeDataUri(`f-${mode}-${i}`, uri, {
          produceAiJpeg: true,
        });
        ids.push(encoded.id);
      }

      // Old frames must be evicted from the bounded JPEG cache (not held via hashCache)
      expect(encoder.getCachedJpeg(ids[0])).toBeUndefined();
      expect(encoder.getCachedJpeg(ids[1])).toBeUndefined();
      expect(encoder.getCachedJpeg(ids[4])).toMatch(
        /^data:image\/jpeg;base64,/,
      );

      // Re-encoding an evicted duplicate still reuses canonical ID and produces a valid JPEG
      const dup = await encoder.encodeDataUri(`f-${mode}-dup`, frames[0], {
        produceAiJpeg: true,
      });
      expect(dup.reused).toBe(true);
      expect(dup.id).toBe(ids[0]);
      expect(dup.reconstructedJpegDataUri).toMatch(/^data:image\/jpeg;base64,/);
    }
  });

  it('packs high-resolution 5K changed-tile strips within WebP 16383px limits and detects low-contrast shifts', () => {
    // 5120x2880 has 160x90 = 14,400 tiles; 8,320 changed tiles previously produced 512x16640 (>16383)
    const w = 5120;
    const h = 2880;
    const tileSize = 32;
    const cols = w / tileSize;
    const changed = Array.from({ length: 8320 }, (_, i) => i);
    const fakeRgb = Buffer.alloc(w * h * 3, 128);
    const { strip, stripWidth, stripHeight } = packChangedTilesStrip(
      fakeRgb,
      w,
      h,
      tileSize,
      cols,
      changed,
    );
    expect(stripWidth).toBeLessThanOrEqual(16383);
    expect(stripHeight).toBeLessThanOrEqual(16383);
    expect(strip.byteLength).toBe(stripWidth * stripHeight * 3);

    // Roundtrip a >16-column strip through applyDeltaToRgb (640x640 = 400 tiles, 300 changed -> 18 cols)
    const rw = 640;
    const rh = 640;
    const baseRgb = Buffer.alloc(rw * rh * 3, 20);
    const curRgb = Buffer.alloc(rw * rh * 3, 20);
    for (let i = 0; i < curRgb.length; i += 3) {
      curRgb[i] = 200;
      curRgb[i + 1] = 100;
      curRgb[i + 2] = 50;
    }
    const changed300 = Array.from({ length: 300 }, (_, i) => i);
    const packed = packChangedTilesStrip(
      curRgb,
      rw,
      rh,
      tileSize,
      rw / tileSize,
      changed300,
    );
    expect(packed.stripWidth).toBeGreaterThan(16 * tileSize);
    const rebuilt = applyDeltaToRgb(
      baseRgb,
      packed.strip,
      packed.stripWidth,
      rw,
      rh,
      tileSize,
      0,
      changed300,
    );
    // Tile 299 (ty=14, tx=19) must be updated; tile 300 (ty=15, tx=0) must remain base
    const off299 = (14 * tileSize * rw + 19 * tileSize) * 3;
    expect([rebuilt[off299], rebuilt[off299 + 1], rebuilt[off299 + 2]]).toEqual(
      [200, 100, 50],
    );
    const off300 = (15 * tileSize * rw + 0) * 3;
    expect([rebuilt[off300], rebuilt[off300 + 1], rebuilt[off300 + 2]]).toEqual(
      [20, 20, 20],
    );

    // Subtle low-contrast UI change (RGB 240 -> 246) must be detected as changed
    const grayA = Buffer.alloc(64 * 64 * 3, 240);
    const grayB = Buffer.alloc(64 * 64 * 3, 240);
    for (let y = 0; y < 32; y++) {
      for (let x = 0; x < 32; x++) {
        const idx = (y * 64 + x) * 3;
        grayB[idx] = 246;
        grayB[idx + 1] = 246;
        grayB[idx + 2] = 246;
      }
    }
    const diff = findChangedTiles(grayA, grayB, 64, 64, 32, 0);
    expect(diff.changed).toContain(0);
  });

  it('strips data-encoding on directory export, avoids double-encoding on inline re-export, and supports async merge/split/assetId resolution', async () => {
    const w = 160;
    const h = 160;
    const frame0 = await createSyntheticPngDataUri(w, h, (x, y) => [
      (x * 3) % 256,
      (y * 3) % 256,
      100,
    ]);
    const frame1 = await createSyntheticPngDataUri(w, h, (x, y) => {
      if (x >= 32 && x < 64 && y >= 32 && y < 64) return [240, 240, 20];
      return [(x * 3) % 256, (y * 3) % 256, 100];
    });

    const srcHtmlPath = join(tmpDir, 'compressed-export-src.html');
    const generator = new ReportGenerator({
      reportPath: srcHtmlPath,
      screenshotMode: 'inline',
      autoPrint: false,
    });
    const encoderCtx = generator.getImageEncoderContext();
    const prep0 = await prepareRawScreenshot(frame0, encoderCtx);
    const shot0 = ScreenshotItem.create(prep0.base64, 1000, prep0.encodedAsset);
    // Make dump > 16 KB so generateDumpScriptTag writes data-encoding="gzip-base64"
    const paddingText = 'x'.repeat(24 * 1024);
    const exec = new ExecutionDump({
      id: 'exec-export-1',
      name: 'gzip-and-delta',
      logTime: 1000,
      userContext: paddingText,
      tasks: [
        {
          taskId: 't0',
          type: 'Insight',
          subType: 'Locate',
          status: 'finished',
          param: { prompt: 'step 0' },
          uiContext: {
            screenshot: shot0,
            shotSize: prep0.shotSize,
            shrunkShotToLogicalRatio: 1,
          },
          recorder: [],
          executor: async () => undefined,
        },
      ],
    });
    generator.onExecutionUpdate(exec, {
      sdkVersion: '1.0.0-test',
      groupName: 'export-test',
      modelBriefs: [],
    });
    await generator.flush();

    const prep1 = await prepareRawScreenshot(frame1, encoderCtx);
    const shot1 = ScreenshotItem.create(prep1.base64, 2000, prep1.encodedAsset);
    exec.tasks.push({
      taskId: 't1',
      type: 'Insight',
      subType: 'Locate',
      status: 'finished',
      param: { prompt: 'step 1' },
      uiContext: {
        screenshot: shot1,
        shotSize: prep1.shotSize,
        shrunkShotToLogicalRatio: 1,
      },
      recorder: [],
      executor: async () => undefined,
    });
    generator.onExecutionUpdate(exec, {
      sdkVersion: '1.0.0-test',
      groupName: 'export-test',
      modelBriefs: [],
    });
    await generator.finalize();

    const srcHtml = readFileSync(srcHtmlPath, 'utf-8');
    expect(srcHtml).toContain(`data-encoding="${DUMP_ENCODING_GZIP_BASE64}"`);

    // 1. Directory export must NOT leak data-encoding="gzip-base64" into report.json manifest
    const dirExportIndex = await exportReportArtifact({
      reportPath: srcHtmlPath,
      outputDir: join(tmpDir, 'dir-export'),
      reportFileName: 'as-dir',
      outputFormat: 'html-and-external-assets',
    });
    const manifest = readReportArtifactManifest(dirExportIndex);
    expect(manifest).toBeDefined();
    expect(manifest!.groups.length).toBeGreaterThan(0);
    for (const group of manifest!.groups) {
      expect(group.attributes['data-encoding']).toBeUndefined();
    }
    const exportedDumpFile = join(
      join(tmpDir, 'dir-export', 'as-dir'),
      manifest!.groups[0].dumps[0],
    );
    expect(JSON.parse(readFileSync(exportedDumpFile, 'utf-8')).groupName).toBe(
      'export-test',
    );

    // 2. Single-HTML re-export preserves compressed image entries verbatim (no double-encoding)
    const inlineReExport = await exportReportArtifact({
      reportPath: srcHtmlPath,
      outputDir: join(tmpDir, 'inline-export'),
      reportFileName: 'as-inline',
      outputFormat: 'single-html',
    });
    const srcImages = new Map<string, { data: string; encoding?: string }>();
    for await (const img of streamInlineReportImagesAsync(srcHtmlPath)) {
      srcImages.set(img.id, { data: img.data, encoding: img.encoding });
    }
    const dstImages = new Map<string, { data: string; encoding?: string }>();
    for await (const img of streamInlineReportImagesAsync(inlineReExport)) {
      dstImages.set(img.id, { data: img.data, encoding: img.encoding });
    }
    expect(dstImages.size).toBe(srcImages.size);
    for (const [id, entry] of srcImages) {
      expect(dstImages.get(id)).toEqual(entry);
    }

    // 3. generateDumpScriptTag strips incoming data-encoding when below compression threshold
    const tinyTag = generateDumpScriptTag(
      '{"small":true}',
      {
        'data-group-id': 'g1',
        'data-encoding': DUMP_ENCODING_GZIP_BASE64,
      },
      { compress: true },
    );
    expect(tinyTag).not.toContain('data-encoding');

    // 4. mergeReportFilesAsync supports merging delta inline reports into directory format
    const mergedDir = await mergeReportFilesAsync({
      htmlPaths: [srcHtmlPath],
      outputDir: join(tmpDir, 'merged-dir'),
      outputName: 'merged-as-dir',
      outputFormat: 'html-and-external-assets',
    });
    expect(existsSync(mergedDir.mergedReportPath)).toBe(true);
    const mergedManifest = readReportArtifactManifest(
      mergedDir.mergedReportPath,
    );
    expect(
      mergedManifest!.groups[0].attributes['data-encoding'],
    ).toBeUndefined();

    // 5. splitReportFileAsync works on delta-compressed reports
    const splitRes = await splitReportFileAsync({
      htmlPath: srcHtmlPath,
      outputDir: join(tmpDir, 'split-out'),
    });
    expect(splitRes.executionJsonFiles.length).toBe(1);
    expect(splitRes.screenshotFiles.length).toBe(2);

    // 6. createInlineImageResolver resolves deduplicated refs via assetId
    const resolver = createInlineImageResolver({
      'canonical-img-1': 'data:image/webp;base64,AAAA',
    });
    const restored = restoreImageReferences(
      {
        screenshot: {
          type: 'midscene_screenshot_ref',
          id: 'obs-2',
          assetId: 'canonical-img-1',
          capturedAt: 2000,
          mimeType: 'image/webp',
          storage: 'inline',
        },
      },
      resolver,
    ) as { screenshot: { base64: string } };
    expect(restored.screenshot.base64).toBe('data:image/webp;base64,AAAA');

    // 7. ReportActionDump.serializeToFilesAsync recovers persisted delta screenshots
    const dumpObj = new ReportActionDump({
      sdkVersion: '1.0.0-test',
      groupName: 'serialize-async',
      modelBriefs: [],
      executions: [exec],
    });
    const dumpFilePath = join(tmpDir, 'async-dump.json');
    await dumpObj.serializeToFilesAsync(dumpFilePath);
    expect(existsSync(dumpFilePath)).toBe(true);
    expect(
      existsSync(join(`${dumpFilePath}.screenshots`, `${shot1.id}.jpeg`)),
    ).toBe(true);

    // 8. PreEncodedAssetStore gracefully returns null on corrupt sidecar JSON
    const corruptSessionDir = join(tmpDir, 'corrupt-sidecar');
    const screenshotsSubdir = join(corruptSessionDir, 'screenshots');
    const byFileDir = join(
      corruptSessionDir,
      ENCODED_ASSETS_DIR_NAME,
      'by-file',
    );
    mkdirSync(screenshotsSubdir, { recursive: true });
    mkdirSync(byFileDir, { recursive: true });
    const fakeShotPath = join(screenshotsSubdir, 'abc.jpeg');
    writeFileSync(fakeShotPath, Buffer.from([0xff, 0xd8, 0xff]));
    writeFileSync(join(byFileDir, 'abc.jpeg.json'), '{not-valid-json');
    expect(await loadPreEncodedAssetChain(fakeShotPath, new Set())).toBeNull();
  });
});
