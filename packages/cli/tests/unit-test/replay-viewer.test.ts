import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from '@rstest/core';
import {
  createReplayViewerApp,
  loadReplayViewerBundle,
  renderReplayViewerHtml,
} from '../../src/replay-viewer/server';

// Minimal valid 200x100 PNG (generated via standard PNG header + IDAT)
// Actually use a valid 1x1 PNG and verify exact math on 10x10 or 1x1 — wait, let's build a real 200x100 PNG in code using node:zlib!
import { deflateSync } from 'node:zlib';

function createSolidPng(width: number, height: number): Buffer {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf: Buffer): number => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) {
      c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer): Buffer => {
    const typeBuf = Buffer.from(type, 'ascii');
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(data.length, 0);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
  };

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const rowSize = 1 + width * 3;
  const raw = Buffer.alloc(rowSize * height);
  const idat = deflateSync(raw);

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const tempDirs: string[] = [];

async function createTempReplayDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'midscene-replay-viewer-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe('replay-viewer server', () => {
  it('loads ReplayBook with Echo query/references and computes percentage overlays', async () => {
    const dir = await createTempReplayDir();
    const framesDir = path.join(dir, 'frames');
    await import('node:fs/promises').then((fs) =>
      fs.mkdir(framesDir, { recursive: true }),
    );
    await writeFile(path.join(framesDir, 'f1.png'), createSolidPng(200, 100));
    await writeFile(path.join(framesDir, 'f2.png'), createSolidPng(200, 100));
    await writeFile(path.join(framesDir, 'f3.png'), createSolidPng(200, 100));

    const replayPath = path.join(dir, 'demo.replay.yaml');
    await writeFile(
      replayPath,
      `schemaVersion: 1
title: Search Flow <Demo>
instruction: Type query and click submit
steps:
  - action: Input
    param:
      value: '007890'
      locate: [100, 50]
    frames:
      before: ./frames/f1.png
      after: ./frames/f2.png
  - action: Tap
    desc: Click submit button
    param:
      locate: [160, 50]
    frames:
      before: ./frames/f2.png
      after: ./frames/f3.png
echo:
  ./frames/f1.png:
    points:
      "100,50":
        desc: Main search box
        query:
          bbox: { x: 50, y: 40, width: 100, height: 20 }
          control_type: search_bar
        references:
          - bbox: { x: 155, y: 40, width: 30, height: 20 }
            control_type: button
            target_is: [same_row, left_of]
`,
      'utf8',
    );

    const bundle = await loadReplayViewerBundle(replayPath, { cwd: dir });
    expect(bundle.data.title).toBe('Search Flow <Demo>');
    expect(bundle.data.fileName).toBe('demo.replay.yaml');
    expect(bundle.data.serveCommand).toBe(
      'midscene replay serve demo.replay.yaml',
    );
    expect(bundle.data.steps).toHaveLength(2);

    const [step1, step2] = bundle.data.steps;
    expect(step1.verbLabel).toBe('Input');
    expect(step1.actionDetail).toBe('"007890"');
    expect(step1.targetLabel).toBe('Main search box');
    expect(step1.title).toBe('Input "007890" · Main search box');
    expect(step1.beforeFrame.width).toBe(200);
    expect(step1.beforeFrame.height).toBe(100);
    expect(step1.locatePoint).toMatchObject({
      x: 100,
      y: 50,
      left: 50,
      top: 50,
    });
    expect(step1.echo?.controlType).toBe('search_bar');
    expect(step1.echo?.queryBox).toMatchObject({
      left: 25,
      top: 40,
      width: 50,
      height: 20,
      label: 'query · search_bar',
    });
    expect(step1.echo?.references).toHaveLength(1);
    expect(step1.echo?.references[0].box.label).toBe(
      'reference · same_row, left_of',
    );
    expect(step1.yamlLines.join('\n')).toContain("value: '007890'");
    expect(step1.yamlLines.join('\n')).toContain('# echo["./frames/f1.png"]');

    expect(step2.verbLabel).toBe('Tap');
    expect(step2.targetLabel).toBe('Click submit button');
    expect(step2.title).toBe('Tap Click submit button');
    expect(step2.echo).toBeUndefined();
    expect(step2.locatePoint).toMatchObject({
      x: 160,
      y: 50,
      left: 80,
      top: 50,
    });
  });

  it('serves HTML, JSON API, validated frames, and reloads on YAML edits', async () => {
    const dir = await createTempReplayDir();
    const png = createSolidPng(100, 50);
    await writeFile(path.join(dir, 'before.png'), png);
    await writeFile(path.join(dir, 'after.png'), png);

    const templatePath = path.join(dir, 'template.html');
    await writeFile(
      templatePath,
      '<!doctype html><script id="replay-viewer-data" type="application/json">"__MIDSCENE_REPLAY_DATA__"</script>',
      'utf8',
    );

    const replayPath = path.join(dir, 'flow.replay.yaml');
    const makeYaml = (title: string) => `schemaVersion: 1
title: ${title}
instruction: Run flow
steps:
  - action: Tap
    param:
      locate: [50, 25]
    frames:
      before: ./before.png
      after: ./after.png
`;
    await writeFile(replayPath, makeYaml('Initial <Title>'), 'utf8');

    const app = createReplayViewerApp(replayPath, {
      cwd: dir,
      templatePath: pathToFileURL(templatePath),
    });

    const htmlRes = await app.request('/');
    expect(htmlRes.status).toBe(200);
    const html = await htmlRes.text();
    expect(html).toContain('Initial \\u003cTitle\\u003e');

    const apiRes = await app.request('/api/replay-book');
    expect(apiRes.status).toBe(200);
    const json = (await apiRes.json()) as {
      title: string;
      steps: Array<{ beforeFrame: { url: string } }>;
    };
    expect(json.title).toBe('Initial <Title>');

    const frameRes = await app.request(json.steps[0].beforeFrame.url);
    expect(frameRes.status).toBe(200);
    expect(frameRes.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await frameRes.arrayBuffer()).equals(png)).toBe(true);

    const missingFrameRes = await app.request('/frames/does-not-exist.png');
    expect(missingFrameRes.status).toBe(404);

    // Edit YAML on disk and verify next request reloads without restarting server
    await writeFile(replayPath, makeYaml('Updated Title'), 'utf8');
    const reloadedRes = await app.request('/api/replay-book');
    const reloaded = (await reloadedRes.json()) as { title: string };
    expect(reloaded.title).toBe('Updated Title');

    // Also verify renderReplayViewerHtml directly
    const bundle = await loadReplayViewerBundle(replayPath, { cwd: dir });
    const rendered = await renderReplayViewerHtml(
      bundle.data,
      pathToFileURL(templatePath),
    );
    expect(rendered).toContain('Updated Title');
  });
});
