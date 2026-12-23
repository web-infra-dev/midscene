import { parseArgs } from 'node:util';
import type { Browser } from 'playwright';
import { connectToTab, loadChromium, startUrl } from './browser';
import { openDedicatedBrowser } from './dedicated-browser';
import { WebRecorder } from './recorder';
import { recoverTrace } from './recover';

export async function main(args = process.argv.slice(2)) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      url: { type: 'string' },
      source: { type: 'string' },
      out: { type: 'string' },
      cdp: { type: 'string' },
      tab: { type: 'string' },
      port: { type: 'string' },
      browser: { type: 'string' },
      help: { type: 'boolean' },
    },
  });
  if (values.help) {
    console.log(
      'midscene-record web --url <url> --out <new-directory> [--cdp <local-endpoint>] [--tab <target-id>] [--browser chrome|msedge|chromium]\nmidscene-record recover --source <recording> --out <new-directory>\nmidscene-record browser chrome|msedge [--port 9222] [--url <url>]',
    );
    return;
  }
  if (positionals[0] === 'recover') {
    if (!values.source || !values.out)
      throw new Error(
        'Expected recover --source <recording> --out <new-directory>',
      );
    console.log(`Recovered: ${recoverTrace(values.source, values.out)}`);
    return;
  }
  if (positionals[0] === 'browser') {
    console.log(await openDedicatedBrowser(positionals[1], values));
    return;
  }
  if (positionals[0] !== 'web' || !values.url || !values.out)
    throw new Error(
      'Expected web --url <url> --out <new-directory>; use --help',
    );
  const url = startUrl(values.url);
  console.log(
    'Recording saves unmasked screenshots, input values and URLs. Press Enter / Ctrl+C or close the recorded windows to finish.',
  );
  const engine = values.browser ?? 'chromium';
  if (!['chrome', 'msedge', 'chromium'].includes(engine))
    throw new Error('--browser expects chrome, msedge or chromium');
  if (values.cdp && values.browser)
    throw new Error(
      '--browser selects a new browser; omit it when using --cdp',
    );
  let browser: Browser | undefined;
  let recorder: WebRecorder | undefined;
  let stopRequested = false;
  let recording = false;
  let startupFailure: Error | undefined;
  let finish: () => void = () => {};
  let fail: (error: Error) => void = () => {};
  const stopped = new Promise<void>((resolve, reject) => {
    finish = () => {
      stopRequested = true;
      resolve();
    };
    fail = reject;
  });
  // Listen before launching; a stop requested during setup must not publish a complete recording.
  const onData = (chunk: Buffer) => {
    if (chunk.toString().includes('\n')) finish();
  };
  const onDisconnected = () => {
    if (recording) finish();
    else {
      startupFailure = new Error(
        'Browser disconnected during recording startup',
      );
      fail(startupFailure);
    }
  };
  void stopped.catch(() => undefined);
  process.on('SIGINT', finish);
  process.stdin.on('data', onData);
  try {
    const connection = values.cdp
      ? await connectToTab(values.cdp, url, values.tab)
      : undefined;
    browser =
      connection?.browser ??
      (await (
        await loadChromium()
      ).launch({
        ...(engine === 'chromium' ? {} : { channel: engine }),
        headless: false,
      }));
    browser.on('disconnected', onDisconnected);
    if (stopRequested) return;
    const page = connection?.page ?? (await browser.newPage());
    recorder = new WebRecorder(page, {
      captureAncestors: true,
      onPagesClosed: finish,
    });
    if (!connection) await Promise.race([page.goto(url), stopped]);
    if (stopRequested) return;
    await recorder.start(values.out);
    if (stopRequested) {
      await recorder.abort(new Error('Recording cancelled during startup'));
      return;
    }
    if (startupFailure) throw startupFailure;
    recording = true;
    console.log('Recording started. Please operate the browser yourself.');
    await stopped;
    console.log(`Saved: ${await recorder.stop()}`);
  } catch (error) {
    await recorder?.abort(error);
    throw error;
  } finally {
    process.off('SIGINT', finish);
    process.stdin.off('data', onData);
    process.stdin.pause();
    browser?.off('disconnected', onDisconnected);
    await recorder?.dispose().catch(() => undefined);
    await browser?.close().catch(() => undefined);
  }
}
