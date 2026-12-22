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
  decodeDumpTagContent,
  decodeInlineImageEntryAsync,
  extractImageByIdAsync,
  extractImageByIdSync,
  generateDumpScriptTag,
  generateImageScriptTag,
  resolveReportImageCompressionConfig,
  streamInlineReportImagesAsync,
} from '../../src/dump';
import {
  readReportActionDump,
  readReportDumpScripts,
} from '../../src/dump/report-artifact-reader';
import { ReportArtifactWriter } from '../../src/dump/report-artifact-writer';
import { compactReportDumps } from '../../src/dump/report-dump-compactor';
import { ReportSession } from '../../src/dump/report-session';
import {
  exportReportArtifact,
  splitReportHtmlByExecutionAsync,
} from '../../src/report';
import { reportFileToMarkdown } from '../../src/report-cli';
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
      maxEdge: 0,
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
  });
});
