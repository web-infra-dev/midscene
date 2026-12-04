import { parseArgs } from 'node:util';
import { connectToTab, loadChromium, startUrl } from './browser';
import { openDedicatedBrowser } from './dedicated-browser';
import { WebRecorder } from './recorder';

export async function main(args = process.argv.slice(2)) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      url: { type: 'string' },
      out: { type: 'string' },
      cdp: { type: 'string' },
      tab: { type: 'string' },
      port: { type: 'string' },
      help: { type: 'boolean' },
    },
  });
  if (values.help) {
    console.log(
      'midscene-record web --url <url> --out <new-directory> [--cdp <local-endpoint>] [--tab <target-id>]\nmidscene-record browser chrome|msedge [--port 9222] [--url <url>]',
    );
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
    'Recording saves unmasked screenshots, input values and URLs. Press Enter or Ctrl+C to finish.',
  );
  const connection = values.cdp
    ? await connectToTab(values.cdp, url, values.tab)
    : undefined;
  const browser =
    connection?.browser ??
    (await (
      await loadChromium()
    ).launch({ channel: 'chrome', headless: false }));
  const page = connection?.page ?? (await browser.newPage());
  const recorder = new WebRecorder(page);
  let finish: () => void = () => {};
  let fail: (error: Error) => void = () => {};
  const stopped = new Promise<void>((resolve, reject) => {
    finish = resolve;
    fail = reject;
  });
  // Register before start so interrupts during setup are finalized too.
  const onData = (chunk: Buffer) => {
    if (chunk.toString().includes('\n')) finish();
  };
  const onDisconnected = () =>
    fail(new Error('Browser disconnected during recording'));
  void stopped.catch(() => undefined);
  process.on('SIGINT', finish);
  process.stdin.on('data', onData);
  browser.on('disconnected', onDisconnected);
  try {
    if (!connection) await page.goto(url);
    await recorder.start(values.out);
    console.log('Recording started.');
    await stopped;
    console.log(`Saved: ${await recorder.stop()}`);
  } finally {
    process.off('SIGINT', finish);
    process.stdin.off('data', onData);
    process.stdin.pause();
    browser.off('disconnected', onDisconnected);
    await recorder.dispose();
    await browser.close();
  }
}
