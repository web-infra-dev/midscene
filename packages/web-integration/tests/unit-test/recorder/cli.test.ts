import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from '@rstest/core';
import { chromium } from 'playwright';
import { readTrace } from '../../../src/recorder/trace-io';

it.each(['newline', 'SIGINT', 'page-close', 'browser-close'])(
  'finalizes a CLI capture on %s and leaves the CDP browser open',
  async (method) => {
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
    const root = mkdtempSync(join(tmpdir(), 'midscene-record-cli-'));
    const directory = join(root, 'capture');
    const context = await browser.newContext();
    await context.route('http://recording.test/', (route) =>
      route.fulfill({
        body: '<button>Test</button>',
        contentType: 'text/html',
      }),
    );
    const page = await context.newPage();
    await page.goto('http://recording.test/');
    const args = [
      'web',
      '--url',
      page.url(),
      '--out',
      directory,
      '--cdp',
      `http://127.0.0.1:${port}`,
    ];
    const child = spawn(
      process.execPath,
      [
        '--require',
        'tsx/cjs',
        '-e',
        `const { main } = require('./src/recorder/cli.ts'); main(${JSON.stringify(args)}).catch(e => { console.error(e); process.exitCode = 1; });`,
      ],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    );
    let output = '';
    let sent = false;
    const timeout = setTimeout(() => child.kill('SIGKILL'), 15000);
    try {
      child.stderr.on('data', (data) => {
        output += data;
      });
      child.stdout.on('data', (data) => {
        output += data;
        if (!sent && output.includes('Recording started.')) {
          sent = true;
          if (method === 'newline') child.stdin.write('\n');
          else if (method === 'page-close') void page.close();
          else if (method === 'browser-close') void browser.close();
          else child.kill('SIGINT');
        }
      });
      const code = await new Promise((done, reject) => {
        child.once('error', reject);
        child.once('close', done);
      });
      expect({ code, saved: output.includes('Saved:') }, output).toEqual({
        code: 0,
        saved: true,
      });
      expect(readTrace(directory).meta.status).toBe('complete');
      expect(browser.isConnected()).toBe(method !== 'browser-close');
      expect(page.isClosed()).toBe(
        ['page-close', 'browser-close'].includes(method),
      );
      if (method.endsWith('close')) {
        expect(readTrace(directory).meta.end).toBeUndefined();
        expect(readTrace(directory).meta.limitations.join(' ')).toContain(
          'Buffered input',
        );
      }
    } finally {
      clearTimeout(timeout);
      if (child.exitCode === null) child.kill('SIGKILL');
      await browser.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
);
