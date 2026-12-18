import { describe, expect, it, rs } from '@rstest/core';
import { resolveDisplayScale } from '../../examples/catalog/test/web/display-scale.ts';

function mockDisplay(ratio) {
  const page = {
    evaluate: rs.fn().mockResolvedValue(ratio),
    close: rs.fn(),
  };
  return { browser: { newPage: rs.fn().mockResolvedValue(page) }, page };
}

describe('Web Test starter display scale', () => {
  it.each([1, 1.5, 2])('preserves the headed pixel ratio %s', async (ratio) => {
    const { browser, page } = mockDisplay(ratio);

    await expect(resolveDisplayScale(browser, false, {})).resolves.toEqual({
      deviceScaleFactor: ratio,
      screenshotShrinkFactor: ratio,
    });
    expect(browser.newPage).toHaveBeenCalledWith({ viewport: null });
    expect(page.close).toHaveBeenCalledTimes(1);
  });

  it('keeps 1x screenshots in headless mode without opening a probe', async () => {
    const browser = { newPage: rs.fn() };
    const env = {
      MIDSCENE_WEB_DEVICE_SCALE_FACTOR: '  ',
      MIDSCENE_WEB_SCREENSHOT_SHRINK_FACTOR: '',
    };

    await expect(resolveDisplayScale(browser, true, env)).resolves.toEqual({
      deviceScaleFactor: 1,
      screenshotShrinkFactor: 1,
    });
    expect(browser.newPage).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    'uses an explicit pixel ratio with headless=%s',
    async (headless) => {
      const browser = { newPage: rs.fn() };
      const env = { MIDSCENE_WEB_DEVICE_SCALE_FACTOR: ' 1.5 ' };

      await expect(
        resolveDisplayScale(browser, headless, env),
      ).resolves.toEqual({
        deviceScaleFactor: 1.5,
        screenshotShrinkFactor: 1.5,
      });
      expect(browser.newPage).not.toHaveBeenCalled();
    },
  );

  it('keeps the detected ratio when only the shrink factor is overridden', async () => {
    const { browser } = mockDisplay(2);
    const env = { MIDSCENE_WEB_SCREENSHOT_SHRINK_FACTOR: '1' };

    await expect(resolveDisplayScale(browser, false, env)).resolves.toEqual({
      deviceScaleFactor: 2,
      screenshotShrinkFactor: 1,
    });
    expect(browser.newPage).toHaveBeenCalledTimes(1);
  });

  it('uses both overrides independently', async () => {
    const browser = { newPage: rs.fn() };
    const env = {
      MIDSCENE_WEB_DEVICE_SCALE_FACTOR: '2',
      MIDSCENE_WEB_SCREENSHOT_SHRINK_FACTOR: '1.5',
    };

    await expect(resolveDisplayScale(browser, false, env)).resolves.toEqual({
      deviceScaleFactor: 2,
      screenshotShrinkFactor: 1.5,
    });
    expect(browser.newPage).not.toHaveBeenCalled();
  });

  it.each([
    ['MIDSCENE_WEB_DEVICE_SCALE_FACTOR', '0'],
    ['MIDSCENE_WEB_DEVICE_SCALE_FACTOR', 'Infinity'],
    ['MIDSCENE_WEB_DEVICE_SCALE_FACTOR', 'large'],
    ['MIDSCENE_WEB_SCREENSHOT_SHRINK_FACTOR', '-1'],
    ['MIDSCENE_WEB_SCREENSHOT_SHRINK_FACTOR', '0.5'],
  ])('rejects invalid %s=%s before opening a probe', async (name, value) => {
    const browser = { newPage: rs.fn() };

    await expect(
      resolveDisplayScale(browser, false, { [name]: value }),
    ).rejects.toThrow(name);
    expect(browser.newPage).not.toHaveBeenCalled();
  });

  it('closes the probe when reading the display scale fails', async () => {
    const page = {
      evaluate: rs.fn().mockRejectedValue(new Error('display probe failed')),
      close: rs.fn(),
    };
    const browser = { newPage: rs.fn().mockResolvedValue(page) };

    await expect(resolveDisplayScale(browser, false, {})).rejects.toThrow(
      'display probe failed',
    );
    expect(page.close).toHaveBeenCalledTimes(1);
  });
});
