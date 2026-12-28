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
import { afterEach, beforeEach, describe, expect, it, rs } from '@rstest/core';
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
  readReportActionDump,
  readReportArtifactManifest,
  readReportDumpScripts,
} from '../../src/dump/report-artifact-reader';
import { ReportArtifactWriter } from '../../src/dump/report-artifact-writer';
import { compactReportDumps } from '../../src/dump/report-dump-compactor';
import { ReportSession } from '../../src/dump/report-session';
import {
  applyDeltaToRgb,
  estimateScrollDy,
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

  it('deduplicates identical frames, encodes tile deltas, and decodes the stored report', async () => {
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

    const options = { isRefAvailable: (id: string) => written.has(id) };
    const key = await encoder.encodeDataUri('key', frame0, options);
    expect(key.mimeType).toBe('image/webp');
    written.add(key.id);
    stored.set(key.id, key);
    expect(await encoder.encodeDataUri('copy', frame0, options)).toMatchObject({
      id: key.id,
      reused: true,
    });
    const delta = await encoder.encodeDataUri('delta', frame1, options);
    expect(delta).toMatchObject({
      encoding: IMAGE_ENCODING_DELTA,
      baseId: key.id,
    });
    stored.set(delta.id, delta);
    const decoded = await decodeInlineImageEntryAsync(delta.id, stored);
    expect(decoded).toMatch(/^data:image\/jpeg/);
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

    const prep0 = await prepareRawScreenshot(frame0);
    const shot0 = ScreenshotItem.create(prep0.base64, 1000);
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

    const prep1 = await prepareRawScreenshot(frame1);
    const shot1 = ScreenshotItem.create(prep1.base64, 2000);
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

    const extracted = await extractImageByIdAsync(reportPath, shot1.id);
    expect(extracted).toBe(await ScreenshotItem.loadBase64Async(shot1));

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

  it('keeps session sources intact and encodes only selected frames at publication', async () => {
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

    let assetId0 = '';
    let assetId1 = '';
    let snapshotDumpPath = '';

    await session.run(async () => {
      const recorder = session.createRecorder(() => false);

      const prep0 = await prepareRawScreenshot(frame0);
      const shot0 = ScreenshotItem.create(prep0.base64, 1000);
      assetId0 = shot0.id;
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
      expect(await ScreenshotItem.loadBase64Async(shot0)).toBe(prep0.base64);
      const prep1 = await prepareRawScreenshot(frame1);
      const shot1 = ScreenshotItem.create(prep1.base64, 2000);
      assetId1 = shot1.id;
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

      expect(await ScreenshotItem.loadBase64Async(shot1)).toBe(prep1.base64);
      // Publishing a selection must not require earlier frames.
      const snapshot = await recorder.createSourceSnapshot('scope-1', [
        'session-exec-1',
      ]);
      snapshotDumpPath = snapshot.dumpPath!;
    });

    await session.finish();
    expect(existsSync(join(sessionDir, 'encoded-assets'))).toBe(false);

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
    expect(html).not.toContain(`data-id="${assetId0}"`);
    expect(await extractImageByIdAsync(publishedHtml, assetId1)).toMatch(
      /^data:image\/webp/,
    );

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

    // Frame 0 (keyframe)
    const prep0 = await prepareRawScreenshot(frame0);
    const shot0 = ScreenshotItem.create(prep0.base64, 1000);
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
    const prep1 = await prepareRawScreenshot(frame1);
    const shot1 = ScreenshotItem.create(prep1.base64, 2000);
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
    const prep2 = await prepareRawScreenshot(frame1);
    const shot2 = ScreenshotItem.create(prep2.base64, 3000);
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

    expect(shot2.toSerializable().assetId).toBe(shot1.id);
    const decoded = await ScreenshotItem.loadBase64Async(shot1);
    expect(decoded).toMatch(/^data:image\/jpeg/);
    expect(await ScreenshotItem.loadBase64Async(shot2)).toBe(decoded);

    // Source snapshots enabled mid-run must also recover inline delta frames asynchronously.
    const snapshot = await generator.createSourceSnapshot('scope-mid-run');
    expect(existsSync(snapshot.dumpPath)).toBe(true);

    await generator.finalize();
    // Even after finalize() clears the encoder window, async recovery reconstructs delta frames.
    expect(await ScreenshotItem.loadBase64Async(shot1)).toBe(decoded);
    expect(await extractImageByIdAsync(reportPath, shot1.id)).toBe(decoded);

    const recoveredKeyframe = await ScreenshotItem.loadBase64Async(shot0);
    expect(recoveredKeyframe.startsWith('data:image/jpeg;base64,')).toBe(true);
  });

  it.each(['delta', 'single'] as const)(
    'only reuses %s assets that still exist in this report',
    async (mode) => {
      const encoder = new TileDeltaImageEncoder({ mode });
      const frame = await createSyntheticPngDataUri(160, 160, () => [1, 2, 3]);
      await encoder.encodeDataUri('original', frame);
      const copy = await encoder.encodeDataUri('copy', frame, {
        isRefAvailable: () => false,
      });
      expect(copy).toMatchObject({ id: 'copy', reused: false });
      expect(copy.content).toMatch(/^data:image/);
    },
  );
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
    const prep0 = await prepareRawScreenshot(frame0);
    const shot0 = ScreenshotItem.create(prep0.base64, 1000);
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

    const prep1 = await prepareRawScreenshot(frame1);
    const shot1 = ScreenshotItem.create(prep1.base64, 2000);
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
  });

  it('estimates vertical scroll dy and reconstructs scrolled frames accurately at a fraction of keyframe size', async () => {
    const sharp = await getSharp();
    const w = 960;
    const h = 720;

    // Render a scrollable list UI with distinct banded cards and pseudo-text bars
    // so vertical luminance profiles are rich and realistic.
    const renderScrollableUiRgb = (scrollY: number): Buffer => {
      const rgb = Buffer.alloc(w * h * 3, 245);
      for (let y = 0; y < h; y++) {
        const docY = y + scrollY;
        const cardIdx = Math.floor(docY / 84);
        const cardLocalY = ((docY % 84) + 84) % 84;
        const isGap = cardLocalY < 10 || cardLocalY >= 78;
        const baseR = (cardIdx * 47 + 80) % 210;
        const baseG = (cardIdx * 71 + 60) % 210;
        const baseB = (cardIdx * 103 + 90) % 210;

        for (let x = 0; x < w; x++) {
          const idx = (y * w + x) * 3;
          if (x < 40 || x >= w - 40 || isGap) continue;
          // Left colored icon block inside each card
          if (x >= 60 && x < 120 && cardLocalY >= 20 && cardLocalY < 64) {
            rgb[idx] = baseR;
            rgb[idx + 1] = baseG;
            rgb[idx + 2] = baseB;
          } else if (
            // Two pseudo-text bars whose lengths vary per card
            x >= 145 &&
            x < 145 + ((cardIdx * 97 + 220) % 580) &&
            ((cardLocalY >= 24 && cardLocalY < 34) ||
              (cardLocalY >= 46 && cardLocalY < 54))
          ) {
            rgb[idx] = 45;
            rgb[idx + 1] = 52;
            rgb[idx + 2] = 64;
          } else {
            // Card surface with subtle border
            const border =
              cardLocalY === 10 ||
              cardLocalY === 77 ||
              x === 40 ||
              x === w - 41;
            const c = border ? 205 : 255;
            rgb[idx] = c;
            rgb[idx + 1] = c;
            rgb[idx + 2] = c;
          }
        }
      }
      return rgb;
    };

    const rgbToPngUri = async (rgb: Buffer): Promise<string> => {
      const png = await sharp(rgb, {
        raw: { width: w, height: h, channels: 3 },
      })
        .png()
        .toBuffer();
      return `data:image/png;base64,${png.toString('base64')}`;
    };

    const computePsnr = (a: Buffer, b: Buffer): number => {
      let mse = 0;
      for (let i = 0; i < a.length; i++) {
        const d = a[i] - b[i];
        mse += d * d;
      }
      mse /= a.length;
      return mse === 0 ? 99 : 10 * Math.log10((255 * 255) / mse);
    };

    const rgb0 = renderScrollableUiRgb(0);
    const rgb1 = renderScrollableUiRgb(128); // scrolled down 128px => pixels move UP (dy = -128)
    const rgb2 = renderScrollableUiRgb(32); // scrolled back up 96px => pixels move DOWN (dy = +96)

    expect(estimateScrollDy(rgb0, rgb1, w, h)).toBe(-128);
    expect(estimateScrollDy(rgb1, rgb2, w, h)).toBe(96);

    const encoder = new TileDeltaImageEncoder({
      mode: 'delta',
      format: 'webp',
      quality: 75,
    });
    const entries = new Map<string, { content: string; encoding?: string }>();

    const enc0 = await encoder.encodeDataUri('s0', await rgbToPngUri(rgb0));
    expect(enc0.encoding).toBeUndefined();
    entries.set(enc0.id, { content: enc0.content, encoding: enc0.encoding });

    const enc1 = await encoder.encodeDataUri('s1', await rgbToPngUri(rgb1));
    expect(enc1.encoding).toBe(IMAGE_ENCODING_DELTA);
    const payload1 = JSON.parse(enc1.content) as { dy?: number };
    expect(payload1.dy).toBe(-128);
    expect(enc1.content.length).toBeLessThan(enc0.content.length * 0.45);
    entries.set(enc1.id, { content: enc1.content, encoding: enc1.encoding });

    const enc2 = await encoder.encodeDataUri('s2', await rgbToPngUri(rgb2));
    expect(enc2.encoding).toBe(IMAGE_ENCODING_DELTA);
    const payload2 = JSON.parse(enc2.content) as { dy?: number };
    expect(payload2.dy).toBe(96);
    expect(enc2.content.length).toBeLessThan(enc0.content.length * 0.45);
    entries.set(enc2.id, { content: enc2.content, encoding: enc2.encoding });

    // Reconstruct both scrolled frames and verify high visual fidelity (PSNR >= 35 dB)
    for (const [id, expectedRgb] of [
      [enc1.id, rgb1],
      [enc2.id, rgb2],
    ] as const) {
      const decodedUri = await decodeInlineImageEntryAsync(id, entries);
      const rawB64 = decodedUri.replace(/^data:image\/[^;]+;base64,/, '');
      const decodedRgb = await sharp(Buffer.from(rawB64, 'base64'))
        .removeAlpha()
        .raw()
        .toBuffer();
      expect(computePsnr(expectedRgb, decodedRgb)).toBeGreaterThanOrEqual(35);
    }
  });

  it('achieves >=10x image payload reduction vs off and >=2x vs single on a 16-frame 1280x720 UI flow while preserving >=35 dB PSNR', async () => {
    const sharp = await getSharp();
    const w = 1280;
    const h = 720;

    // Generate a 16-frame realistic UI interaction sequence:
    // header + sidebar + card grid + repeated static frames + small button/toast edits + vertical scrolls
    const renderUiFrameRgb = (opts: {
      scrollY: number;
      activeRow: number;
      toastTextWidth: number;
    }): Buffer => {
      const rgb = Buffer.alloc(w * h * 3, 244);
      // Paint textured dashboard background once per row
      for (let y = 0; y < h; y++) {
        const isHeader = y < 56;
        const docY = y - 56 + opts.scrollY;
        const rowIdx = Math.floor(docY / 72);
        const rowLocalY = ((docY % 72) + 72) % 72;

        for (let x = 0; x < w; x++) {
          const idx = (y * w + x) * 3;
          if (isHeader) {
            rgb[idx] = 28;
            rgb[idx + 1] = 37;
            rgb[idx + 2] = 54;
            continue;
          }
          if (x < 220) {
            // Fixed left navigation rail
            rgb[idx] = 36;
            rgb[idx + 1] = 45;
            rgb[idx + 2] = 62;
            continue;
          }
          // Scrollable content cards with unique per-row color stripes & text-like bars
          if (x >= 250 && x < w - 40 && rowLocalY >= 8 && rowLocalY < 64) {
            const isHighlighted = rowIdx === opts.activeRow;
            if (x < 262) {
              rgb[idx] = (rowIdx * 53 + 60) % 220;
              rgb[idx + 1] = (rowIdx * 89 + 70) % 220;
              rgb[idx + 2] = (rowIdx * 131 + 90) % 220;
            } else if (
              x >= 285 &&
              x < 285 + ((rowIdx * 113 + 300) % 620) &&
              rowLocalY >= 24 &&
              rowLocalY < 34
            ) {
              rgb[idx] = 40;
              rgb[idx + 1] = 46;
              rgb[idx + 2] = 58;
            } else {
              rgb[idx] = isHighlighted ? 232 : 255;
              rgb[idx + 1] = isHighlighted ? 242 : 255;
              rgb[idx + 2] = isHighlighted ? 255 : 255;
            }
          }
        }
      }

      // Small localized toast notification in top-right (changes only a few tiles)
      if (opts.toastTextWidth > 0) {
        for (let y = 72; y < 104; y++) {
          for (let x = w - 260; x < w - 260 + opts.toastTextWidth; x++) {
            const idx = (y * w + x) * 3;
            rgb[idx] = 22;
            rgb[idx + 1] = 163;
            rgb[idx + 2] = 74;
          }
        }
      }
      return rgb;
    };

    const specs = [
      { scrollY: 0, activeRow: 0, toastTextWidth: 0 }, // 0: keyframe
      { scrollY: 0, activeRow: 0, toastTextWidth: 0 }, // 1: exact duplicate
      { scrollY: 0, activeRow: 0, toastTextWidth: 0 }, // 2: exact duplicate
      { scrollY: 0, activeRow: 1, toastTextWidth: 0 }, // 3: small row highlight delta
      { scrollY: 0, activeRow: 1, toastTextWidth: 96 }, // 4: toast appears
      { scrollY: 0, activeRow: 2, toastTextWidth: 96 }, // 5: next row highlight
      { scrollY: 0, activeRow: 2, toastTextWidth: 140 }, // 6: toast grows
      { scrollY: 0, activeRow: 2, toastTextWidth: 140 }, // 7: exact duplicate
      { scrollY: 0, activeRow: 3, toastTextWidth: 0 }, // 8: toast disappears
      { scrollY: 96, activeRow: 3, toastTextWidth: 0 }, // 9: vertical scroll 96px
      { scrollY: 192, activeRow: 3, toastTextWidth: 0 }, // 10: vertical scroll +96px
      { scrollY: 192, activeRow: 4, toastTextWidth: 0 }, // 11: highlight after scroll
      { scrollY: 192, activeRow: 4, toastTextWidth: 112 }, // 12: toast
      { scrollY: 192, activeRow: 5, toastTextWidth: 112 }, // 13: highlight
      { scrollY: 192, activeRow: 5, toastTextWidth: 0 }, // 14: toast gone
      { scrollY: 192, activeRow: 5, toastTextWidth: 0 }, // 15: exact duplicate
    ];

    // Prepare realistic JPEG Q90 inputs (matching Agent's pre-compression format)
    const rawRgbs: Buffer[] = [];
    const inputJpegs: string[] = [];
    for (const spec of specs) {
      const rgb = renderUiFrameRgb(spec);
      rawRgbs.push(rgb);
      const jpg = await sharp(rgb, {
        raw: { width: w, height: h, channels: 3 },
      })
        .jpeg({ quality: 90 })
        .toBuffer();
      inputJpegs.push(`data:image/jpeg;base64,${jpg.toString('base64')}`);
    }

    const measureMode = async (mode: 'off' | 'single' | 'delta') => {
      const encoder = new TileDeltaImageEncoder({
        mode,
        format: 'webp',
        quality: 75,
      });
      let totalBytes = 0;
      const entries = new Map<string, { content: string; encoding?: string }>();
      const ids: string[] = [];
      for (let i = 0; i < inputJpegs.length; i++) {
        const res = await encoder.encodeDataUri(`frame-${i}`, inputJpegs[i]);
        ids.push(res.id);
        if (!res.reused) {
          totalBytes += Buffer.byteLength(res.content, 'utf8');
          entries.set(res.id, { content: res.content, encoding: res.encoding });
        }
      }
      return { totalBytes, entries, ids };
    };

    const offRes = await measureMode('off');
    const singleRes = await measureMode('single');
    const deltaRes = await measureMode('delta');

    // Enforce hard size-reduction floors to catch future compression regressions:
    // - delta must cut payload by >= 10x vs uncompressed off
    // - delta must also cut payload by >= 2x vs single-frame WebP (even on flat synthetic UI)
    expect(deltaRes.totalBytes).toBeLessThan(offRes.totalBytes / 10);
    expect(deltaRes.totalBytes).toBeLessThan(singleRes.totalBytes / 2);

    // Verify visual quality across all reconstructed frames (PSNR >= 35 dB)
    const rgbCache = new Map<string, { rgb: Buffer; w: number; h: number }>();
    for (let i = 0; i < specs.length; i++) {
      const decodedUri = await decodeInlineImageEntryAsync(
        deltaRes.ids[i],
        deltaRes.entries,
        rgbCache,
      );
      const rawB64 = decodedUri.replace(/^data:image\/[^;]+;base64,/, '');
      const decodedRgb = await sharp(Buffer.from(rawB64, 'base64'))
        .removeAlpha()
        .raw()
        .toBuffer();
      let mse = 0;
      const expected = rawRgbs[i];
      for (let p = 0; p < expected.length; p++) {
        const d = expected[p] - decodedRgb[p];
        mse += d * d;
      }
      mse /= expected.length;
      const psnr = mse === 0 ? 99 : 10 * Math.log10((255 * 255) / mse);
      expect(psnr).toBeGreaterThanOrEqual(35);
    }
  }, 30_000);

  it('defaults to delta compression and ignores legacy MIDSCENE_REPORT_IMAGE_COMPRESSION env var', () => {
    rs.stubEnv('MIDSCENE_REPORT_IMAGE_COMPRESSION', 'off');
    try {
      const cfg = resolveReportImageCompressionConfig();
      expect(cfg.mode).toBe('delta');
      expect(cfg.format).toBe('webp');
      expect(cfg.quality).toBe(75);
    } finally {
      rs.unstubAllEnvs();
    }
  });

  it('records cumulative sub-threshold brightness drift across multi-frame JPEG delta chains', async () => {
    const sharp = await getSharp();
    const w = 160;
    const h = 160;
    const encoder = new TileDeltaImageEncoder();
    const entries = new Map<string, { content: string; encoding?: string }>();
    const ids: string[] = [];
    let deltaCount = 0;

    for (let step = 0; step <= 16; step++) {
      const rgb = Buffer.alloc(w * h * 3, 40);
      // Tile (0,0) [0..32, 0..32]: slow +2 brightness increment per frame (100 -> 132)
      const slowVal = 100 + step * 2;
      for (let y = 0; y < 32; y++) {
        for (let x = 0; x < 32; x++) {
          const i = (y * w + x) * 3;
          rgb[i] = slowVal;
          rgb[i + 1] = slowVal;
          rgb[i + 2] = slowVal;
        }
      }
      // Tile (4,4) [128..160, 128..160]: obvious change every frame so every frame emits a delta
      const fastVal = step % 2 === 0 ? 20 : 230;
      for (let y = 128; y < 160; y++) {
        for (let x = 128; x < 160; x++) {
          const i = (y * w + x) * 3;
          rgb[i] = fastVal;
          rgb[i + 1] = (step * 15) % 256;
          rgb[i + 2] = 255 - fastVal;
        }
      }

      const jpgBuf = await sharp(rgb, {
        raw: { width: w, height: h, channels: 3 },
      })
        .jpeg({ quality: 90 })
        .toBuffer();
      const dataUri = `data:image/jpeg;base64,${jpgBuf.toString('base64')}`;
      const res = await encoder.encodeDataUri(`drift-${step}`, dataUri);
      ids.push(res.id);
      if (!res.reused) {
        entries.set(res.id, { content: res.content, encoding: res.encoding });
        if (res.encoding === IMAGE_ENCODING_DELTA) deltaCount++;
      }
    }
    encoder.clear();

    // Must actually exercise multi-layer delta encoding
    expect(deltaCount).toBeGreaterThanOrEqual(14);

    // Decode final frame (step 16, true tile brightness = 132)
    const decodedUri = await decodeInlineImageEntryAsync(
      ids[ids.length - 1],
      entries,
    );
    const decodedBuf = Buffer.from(
      decodedUri.replace(/^data:image\/[^;]+;base64,/, ''),
      'base64',
    );
    const decodedRgb = await sharp(decodedBuf).removeAlpha().raw().toBuffer();

    // Sample interior of slow-drifting tile (0,0)
    let sum = 0;
    let count = 0;
    for (let y = 8; y < 24; y++) {
      for (let x = 8; x < 24; x++) {
        const i = (y * w + x) * 3;
        sum += decodedRgb[i];
        count++;
      }
    }
    const avgBrightness = sum / count;
    // Without the reference-frame fix, avgBrightness remained stuck near 100.
    expect(avgBrightness).toBeGreaterThanOrEqual(125);
    expect(avgBrightness).toBeLessThanOrEqual(138);
  }, 30_000);

  it('keeps source snapshot and external-assets export MIME, extensions, actual bytes, and observation metadata aligned', async () => {
    const tmpDir = join(tmpdir(), `midscene-snapshot-mime-${Date.now()}`);
    mkdirSync(tmpDir, { recursive: true });
    try {
      const frame0 = await createSyntheticPngDataUri(160, 120, (x, y) => [
        (x * 2) % 256,
        (y * 2) % 256,
        120,
      ]);
      const frame1 = await createSyntheticPngDataUri(160, 120, (x, y) =>
        x >= 64 && x < 88 && y >= 48 && y < 72
          ? [230, 40, 40]
          : [(x * 2) % 256, (y * 2) % 256, 120],
      );

      const prep0 = await prepareRawScreenshot(frame0);
      const prep1 = await prepareRawScreenshot(frame1);
      const prep2 = await prepareRawScreenshot(frame0); // duplicate pixels of frame0

      const shot0 = ScreenshotItem.create(prep0.base64, 1001);
      const shot1 = ScreenshotItem.create(prep1.base64, 2002);
      const shot2 = ScreenshotItem.create(prep2.base64, 3003);

      const reportPath = join(tmpDir, 'snapshot-mime.html');
      const generator = new ReportGenerator({
        reportPath,
        screenshotMode: 'inline',
        autoPrint: false,
      });
      const exec = new ExecutionDump({
        id: 'exec-mime',
        name: 'mime-check',
        logTime: 1000,
        tasks: [
          {
            taskId: 't0',
            type: 'Insight',
            subType: 'Locate',
            status: 'finished',
            param: { prompt: 'keyframe' },
            uiContext: {
              screenshot: shot0,
              shotSize: prep0.shotSize,
              shrunkShotToLogicalRatio: 1,
            },
            recorder: [],
            executor: async () => undefined,
          },
          {
            taskId: 't1',
            type: 'Insight',
            subType: 'Locate',
            status: 'finished',
            param: { prompt: 'delta' },
            uiContext: {
              screenshot: shot1,
              shotSize: prep1.shotSize,
              shrunkShotToLogicalRatio: 1,
            },
            recorder: [],
            executor: async () => undefined,
          },
          {
            taskId: 't2',
            type: 'Insight',
            subType: 'Locate',
            status: 'finished',
            param: { prompt: 'dedup' },
            uiContext: {
              screenshot: shot2,
              shotSize: prep2.shotSize,
              shrunkShotToLogicalRatio: 1,
            },
            recorder: [],
            executor: async () => undefined,
          },
        ],
      });
      generator.onExecutionUpdate(exec, {
        sdkVersion: '1.0.0-test',
        groupName: 'snapshot-mime-check',
        modelBriefs: [],
      });
      await generator.flush();

      // Confirm inline HTML actually persisted keyframe WebP + delta + deduped ref
      const inlineEntries = new Map<
        string,
        { data: string; encoding?: string }
      >();
      for await (const entry of streamInlineReportImagesAsync(
        generator.getReportPath()!,
      )) {
        inlineEntries.set(entry.id, {
          data: entry.data,
          encoding: entry.encoding,
        });
      }
      expect(inlineEntries.size).toBe(2);
      const hasWebpKeyframe = [...inlineEntries.values()].some(
        (e) => !e.encoding && e.data.startsWith('data:image/webp;'),
      );
      const hasDelta = [...inlineEntries.values()].some(
        (e) => e.encoding === IMAGE_ENCODING_DELTA,
      );
      expect(hasWebpKeyframe).toBe(true);
      expect(hasDelta).toBe(true);

      // Create source snapshot from the inline report generator
      const snapshot = await generator.createSourceSnapshot('case-1');
      await generator.finalize();

      const snapshotJson = JSON.parse(readFileSync(snapshot.dumpPath, 'utf-8'));
      const snapshotRefs = snapshotJson.executions[0].tasks.map(
        (t: any) => t.uiContext.screenshot,
      );
      expect(snapshotRefs).toHaveLength(3);

      // Preserve distinct observation IDs and capturedAt timestamps
      expect(snapshotRefs.map((r: any) => r.id)).toEqual([
        shot0.id,
        shot1.id,
        shot2.id,
      ]);
      expect(snapshotRefs.map((r: any) => r.capturedAt)).toEqual([
        1001, 2002, 3003,
      ]);

      const snapshotDir = join(snapshot.dumpPath, '..');
      for (const ref of snapshotRefs) {
        expect(ref.storage).toBe('file');
        expect(ref.assetId).toBeUndefined();
        expect(ref.mimeType).toBe('image/jpeg');
        expect(ref.path).toMatch(/\.jpeg$/);
        const bytes = readFileSync(join(snapshotDir, ref.path));
        // JPEG magic bytes: FF D8 FF
        expect(bytes[0]).toBe(0xff);
        expect(bytes[1]).toBe(0xd8);
        expect(bytes[2]).toBe(0xff);
      }

      // Publish snapshot to html-and-external-assets and verify exported files & metadata match
      const exportedDir = join(tmpDir, 'exported-from-snapshot');
      const publishedIndex = join(exportedDir, 'index.html');
      const writer = new ReportArtifactWriter(
        publishedIndex,
        true,
        'test',
        'run-snapshot-mime',
      );
      await writer.initialize();
      await writer.addGroup(
        'g-snap',
        readFileSync(snapshot.dumpPath, 'utf-8'),
        snapshot.dumpPath,
        { 'data-group-id': 'g-snap' },
      );
      await writer.finish();
      const exportedManifest = readReportArtifactManifest(publishedIndex);
      expect(exportedManifest).toBeDefined();
      const exportedDump = JSON.parse(
        readFileSync(
          join(exportedDir, exportedManifest!.groups[0].dumps[0]),
          'utf-8',
        ),
      );
      const exportedRefs = exportedDump.executions[0].tasks.map(
        (t: any) => t.uiContext.screenshot,
      );
      expect(exportedRefs).toHaveLength(3);
      for (const ref of exportedRefs) {
        expect(ref.storage).toBe('file');
        expect(ref.assetId).toBeUndefined();
        expect(ref.mimeType).toBe('image/jpeg');
        expect(ref.path).toMatch(/\.jpeg$/);
        const bytes = readFileSync(join(exportedDir, ref.path));
        expect(bytes[0]).toBe(0xff);
        expect(bytes[1]).toBe(0xd8);
        expect(bytes[2]).toBe(0xff);
      }
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
