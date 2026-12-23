import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from '@rstest/core';
import { type Browser, chromium } from 'playwright';
import { connectToTab } from '../../../src/recorder/browser';
import { WebRecorder } from '../../../src/recorder/recorder';
import { readTrace } from '../../../src/recorder/trace-io';

const roots: string[] = [];
const browsers: Browser[] = [];
function directory() {
  const root = mkdtempSync(join(tmpdir(), 'midscene-recording-'));
  roots.push(root);
  return join(root, 'capture');
}
async function launch() {
  const browser = await chromium.launch();
  browsers.push(browser);
  return browser;
}
afterEach(async () => {
  await Promise.all(browsers.splice(0).map((browser) => browser.close()));
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

describe('recording lifecycle', () => {
  it.each(['exposeBinding', 'addInitScript'] as const)(
    'rejects non-removable %s before touching the caller page',
    async (method) => {
      const browser = await launch();
      const page = await browser.newPage();
      const context = page.context();
      const newPage = browser.newPage.bind(browser);
      let scratch: typeof page | undefined;
      browser.newPage = async () => {
        scratch = await newPage();
        Object.assign(scratch, { [method]: async () => undefined });
        return scratch;
      };
      const dir = directory();
      await expect(new WebRecorder(page).start(dir)).rejects.toThrow(
        'Playwright >= 1.65',
      );
      expect(existsSync(dir)).toBe(false);
      expect(scratch?.isClosed()).toBe(true);
      expect(context.pages()).toEqual([page]);
      expect(browser.isConnected()).toBe(true);
    },
  );

  it('writes disconnect evidence without completing the trace', async () => {
    const browser = await launch();
    const page = await browser.newPage();
    const dir = directory();
    const recorder = new WebRecorder(page);
    await recorder.start(dir);
    await browser.close();
    await recorder.abort(new Error('Browser disconnected during recording'));
    expect(readFileSync(join(dir, 'failure.json'), 'utf8')).toContain(
      'Browser disconnected',
    );
    expect(() => readTrace(dir)).toThrow('incomplete');
  });

  it('protects existing output and rejects incomplete recordings', async () => {
    const browser = await launch();
    const page = await browser.newPage();
    const dir = directory();
    const recorder = new WebRecorder(page);
    await recorder.start(dir);
    expect(() => readTrace(dir)).toThrow('incomplete');
    const original = readFileSync(join(dir, 'trace.json'), 'utf8');
    await expect(new WebRecorder(page).start(dir)).rejects.toThrow();
    expect(readFileSync(join(dir, 'trace.json'), 'utf8')).toBe(original);
    await recorder.stop();
    expect(readTrace(dir).meta.status).toBe('complete');
    const brief = readFileSync(join(dir, 'brief.md'), 'utf8');
    expect(brief).toContain('End URL: "about:blank"');
    expect(brief).not.toContain('Final image: unavailable');
    expect(browser.isConnected()).toBe(true);
  });

  it('preserves evidence and marks a failed final screenshot incomplete', async () => {
    const browser = await launch();
    const page = await browser.newPage();
    await page.setContent('<button>Record me</button>');
    const dir = directory();
    const recorder = new WebRecorder(page);
    await recorder.start(dir);
    await page.getByRole('button').click();
    const error = new Error('Screenshot failed');
    page.screenshot = async () => {
      throw error;
    };
    await expect(recorder.stop()).rejects.toBe(error);
    expect(() => readTrace(dir)).toThrow('incomplete');
    expect(readFileSync(join(dir, 'events.jsonl'), 'utf8')).toContain(
      'pointer',
    );
    expect(readFileSync(join(dir, 'failure.json'), 'utf8')).toContain(
      'Screenshot failed',
    );
    expect(browser.isConnected()).toBe(true);
  });

  it.each([1, 2])(
    'records physical dimensions without inventing a viewport mapping at DPR %s',
    async (dpr) => {
      const browser = await launch();
      const context = await browser.newContext({
        viewport: { width: 800, height: 600 },
        deviceScaleFactor: dpr,
      });
      const page = await context.newPage();
      const dir = directory();
      const recorder = new WebRecorder(page);
      await recorder.start(dir);
      await page.setViewportSize({ width: 500, height: 400 });
      await recorder.stop();
      const trace = readTrace(dir);
      const final = trace.meta.frameMeta![trace.meta.end!.frame];
      expect(final.width).toBe(500 * dpr);
      expect(final.height).toBe(400 * dpr);
      expect(final.coordinateMapping).toBe('unknown');
      expect(final.pageId).toBeTruthy();
    },
  );

  it('selects CDP tabs explicitly and disconnects without closing the browser', async () => {
    const server = createServer();
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const address = server.address();
    if (!address || typeof address === 'string')
      throw new Error('Missing port');
    const port = address.port;
    await new Promise<void>((done) => server.close(() => done()));
    const browser = await chromium.launch({
      args: [`--remote-debugging-port=${port}`],
    });
    browsers.push(browser);
    const context = await browser.newContext();
    const first = await context.newPage();
    await context.newPage();
    const endpoint = `http://127.0.0.1:${port}`;
    await expect(connectToTab(endpoint, 'about:blank')).rejects.toThrow(
      'Expected one matching tab',
    );
    expect(browser.isConnected()).toBe(true);
    const session = await context.newCDPSession(first);
    const { targetInfo } = await session.send('Target.getTargetInfo');
    await session.detach();
    const connection = await connectToTab(
      endpoint,
      'about:blank',
      targetInfo.targetId,
    );
    const recorder = new WebRecorder(connection.page);
    const dir = directory();
    await recorder.start(dir);
    await connection.browser.close();
    await recorder.stop();
    expect(readTrace(dir).meta.termination).toBe('disconnected');
    expect(readTrace(dir).meta.end).toBeUndefined();
    expect(browser.isConnected()).toBe(true);
    expect(context.pages()).toHaveLength(2);
  });
});

it('finalizes delivered evidence after disconnect without inventing a final screenshot', async () => {
  const browser = await launch();
  const page = await browser.newPage();
  await page.setContent('<button>Save</button>');
  const dir = directory();
  const recorder = new WebRecorder(page);
  await recorder.start(dir);
  await page.getByRole('button').click();
  await page.waitForTimeout(100);
  await browser.close();
  await Promise.all([recorder.stop(), recorder.stop()]);
  const trace = readTrace(dir);
  expect(trace.meta.termination).toBe('disconnected');
  expect(trace.meta.end).toBeUndefined();
  expect(trace.meta.lastObserved?.pageId).toBe('p1');
  expect(trace.frames[trace.meta.lastObserved!.frame]).toBeTruthy();
  expect(trace.events.some((event) => event.type === 'pointer')).toBe(true);
  const brief = readFileSync(join(dir, 'brief.md'), 'utf8');
  expect(brief).toContain('End URL: unavailable');
  expect(brief).toContain('Final image: unavailable');
  expect(brief).not.toContain('undefined');
  expect(existsSync(join(dir, 'failure.json'))).toBe(false);
});

it('does not replace a failed write with graceful completion', async () => {
  const browser = await launch();
  const page = await browser.newPage();
  const dir = directory();
  const recorder = new WebRecorder(page);
  await recorder.start(dir);
  rmSync(join(dir, 'events.jsonl'));
  mkdirSync(join(dir, 'events.jsonl'));
  await browser.close(); // The close event cannot be written.
  await expect(recorder.stop()).rejects.toThrow();
  expect(() => readTrace(dir)).toThrow('incomplete');
  expect(existsSync(join(dir, 'failure.json'))).toBe(true);
});

it('retains crash failure even after browser disconnect', async () => {
  const browser = await launch();
  const page = await browser.newPage();
  const dir = directory();
  const recorder = new WebRecorder(page);
  await recorder.start(dir);
  (page as unknown as import('node:events').EventEmitter).emit('crash', page);
  await browser.close();
  await expect(recorder.stop()).rejects.toThrow('crashed');
  expect(() => readTrace(dir)).toThrow('incomplete');
});

it('waits for all recorded pages, ignores unrelated tabs, and retains page identity', async () => {
  const browser = await launch();
  const context = await browser.newContext();
  const page = await context.newPage();
  const unrelated = await context.newPage();
  await page.setContent(
    '<button onclick="window.open(\'about:blank\')">Open</button>',
  );
  let closed = 0;
  const dir = directory();
  const recorder = new WebRecorder(page, {
    onPagesClosed: () => {
      closed++;
    },
  });
  await recorder.start(dir);
  const popupReady = page.waitForEvent('popup');
  await page.getByRole('button').click();
  const popup = await popupReady;
  await popup.waitForTimeout(600);
  await page.close();
  expect(closed).toBe(0);
  await popup.close();
  expect(closed).toBe(1);
  await recorder.stop();
  const trace = readTrace(dir);
  expect(trace.meta.termination).toBe('pages-closed');
  expect(trace.meta.lastObserved?.pageId).toBe('p2');
  expect(unrelated.isClosed()).toBe(false);
});

it('handles a page closing during the final capture without fabricating an end frame', async () => {
  const browser = await launch();
  const page = await browser.newPage();
  const dir = directory();
  const recorder = new WebRecorder(page);
  await recorder.start(dir);
  page.screenshot = async () => {
    await page.close();
    throw new Error('Target closed');
  };
  await recorder.stop();
  const trace = readTrace(dir);
  expect(trace.meta.end).toBeUndefined();
  expect(trace.meta.termination).toBe('pages-closed');
  expect(trace.meta.lastObserved?.pageId).toBe('p1');
});
