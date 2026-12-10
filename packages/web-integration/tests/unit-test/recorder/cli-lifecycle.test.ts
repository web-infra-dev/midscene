import { EventEmitter } from 'node:events';
import { afterEach, expect, it, rs } from '@rstest/core';
import { loadChromium } from '../../../src/recorder/browser';
import { main } from '../../../src/recorder/cli';
import { WebRecorder } from '../../../src/recorder/recorder';

rs.mock('../../../src/recorder/browser', () => ({
  loadChromium: rs.fn(),
  startUrl: (url: string) => url,
  connectToTab: rs.fn(),
}));
rs.mock('../../../src/recorder/recorder', () => ({ WebRecorder: rs.fn() }));
afterEach(() => {
  rs.restoreAllMocks();
});

function setup() {
  const page = { goto: rs.fn(async () => undefined) };
  const browser = Object.assign(new EventEmitter(), {
    newPage: rs.fn(async () => page),
    close: rs.fn(async () => undefined),
  });
  const launch = rs.fn(async () => browser);
  rs.mocked(loadChromium).mockResolvedValue({ launch } as never);
  const recorder = {
    start: rs.fn(async () => {
      process.emit('SIGINT');
    }),
    stop: rs.fn(async () => 'capture'),
    abort: rs.fn(async () => undefined),
    dispose: rs.fn(async () => undefined),
  };
  rs.mocked(WebRecorder).mockImplementation((() => recorder) as never);
  return { page, browser, launch, recorder };
}
const args = [
  'web',
  '--url',
  'https://example.com',
  '--out',
  '/tmp/unused-capture',
];

it.each(['chromium', 'chrome', 'msedge'])(
  'selects %s and captures ancestors',
  async (engine) => {
    const { launch, recorder } = setup();
    await main(engine === 'chromium' ? args : [...args, '--browser', engine]);
    expect(launch).toHaveBeenCalledWith({
      headless: false,
      ...(engine === 'chromium' ? {} : { channel: engine }),
    });
    expect(WebRecorder).toHaveBeenLastCalledWith(expect.anything(), {
      captureAncestors: true,
      onPagesClosed: expect.any(Function),
    });
    expect(recorder.abort).toHaveBeenCalled();
    expect(recorder.stop).not.toHaveBeenCalled();
  },
);

it('cancels pending navigation without starting a recording', async () => {
  const { page, recorder, browser } = setup();
  page.goto.mockImplementation(() => {
    process.emit('SIGINT');
    return new Promise(() => {});
  });
  await main(args);
  expect(recorder.start).not.toHaveBeenCalled();
  expect(recorder.stop).not.toHaveBeenCalled();
  expect(browser.close).toHaveBeenCalled();
});

it('records disconnect failure and preserves it when cleanup fails', async () => {
  const { recorder, browser } = setup();
  recorder.start.mockImplementation(async () => {
    browser.emit('disconnected');
  });
  browser.close.mockRejectedValue(new Error('close failed'));
  recorder.dispose.mockRejectedValue(new Error('dispose failed'));
  await expect(main(args)).rejects.toThrow(
    'Browser disconnected during recording',
  );
  expect(recorder.abort).toHaveBeenCalledWith(
    expect.objectContaining({
      message: 'Browser disconnected during recording startup',
    }),
  );
  expect(recorder.stop).not.toHaveBeenCalled();
});

it('finalizes a disconnect after startup instead of aborting evidence', async () => {
  const { recorder, browser } = setup();
  recorder.start.mockImplementation(async () => {
    setTimeout(() => browser.emit('disconnected'), 0);
  });
  await main(args);
  expect(recorder.stop).toHaveBeenCalledTimes(1);
  expect(recorder.abort).not.toHaveBeenCalled();
});
