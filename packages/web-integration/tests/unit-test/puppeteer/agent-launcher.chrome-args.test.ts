import { buildChromeArgs } from '@/puppeteer/agent-launcher';
import { afterEach, expect, rs, test } from '@rstest/core';

afterEach(() => {
  rs.restoreAllMocks();
});

test.each(
  [
    ['--disable-web-security'],
    ['--ignore-certificate-errors', '--disable-web-security'],
    ['--allow-running-insecure-content=true'],
  ].map((chromeArgs) => ({ chromeArgs })),
)('warns once for $chromeArgs', ({ chromeArgs }) => {
  const warn = rs.spyOn(console, 'warn').mockImplementation(() => {});
  buildChromeArgs({ chromeArgs });
  expect(warn).toHaveBeenCalledTimes(1);
  const message = warn.mock.calls[0][0];
  expect(message).toContain(chromeArgs.join(', '));
  expect(message).toContain('may reduce browser security');
  expect(message).toContain('Use only in controlled testing environments');
});

test.each(
  [[], ['--headless'], buildChromeArgs()].map((chromeArgs) => ({ chromeArgs })),
)('does not warn for safe or default flags $chromeArgs', ({ chromeArgs }) => {
  const warn = rs.spyOn(console, 'warn').mockImplementation(() => {});
  buildChromeArgs({ chromeArgs });
  expect(warn).not.toHaveBeenCalled();
});

test('only lists the additional risky flags in a mixed set', () => {
  const warn = rs.spyOn(console, 'warn').mockImplementation(() => {});
  buildChromeArgs({
    chromeArgs: [...buildChromeArgs(), '--headless', '--disable-web-security'],
  });
  expect(warn).toHaveBeenCalledTimes(1);
  expect(warn.mock.calls[0][0]).toContain('detected: --disable-web-security.');
});
