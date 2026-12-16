import { describe, expect, it, rs } from '@rstest/core';
import { resolveDeviceScaleFactor } from '../../examples/catalog/test/web/display-scale.ts';

describe('Web Test starter display scale', () => {
  it.each([1, 1.5, 2])('preserves the headed pixel ratio %s', async (ratio) => {
    const page = {
      evaluate: rs.fn().mockResolvedValue(ratio),
      close: rs.fn(),
    };
    const browser = { newPage: rs.fn().mockResolvedValue(page) };

    await expect(resolveDeviceScaleFactor(browser, false)).resolves.toBe(ratio);
    expect(browser.newPage).toHaveBeenCalledWith({ viewport: null });
    expect(page.close).toHaveBeenCalledTimes(1);
  });

  it('keeps 1x screenshots in headless mode without opening a probe', async () => {
    const browser = { newPage: rs.fn() };

    await expect(resolveDeviceScaleFactor(browser, true)).resolves.toBe(1);
    expect(browser.newPage).not.toHaveBeenCalled();
  });

  it('closes the probe when reading the display scale fails', async () => {
    const page = {
      evaluate: rs.fn().mockRejectedValue(new Error('display probe failed')),
      close: rs.fn(),
    };
    const browser = { newPage: rs.fn().mockResolvedValue(page) };

    await expect(resolveDeviceScaleFactor(browser, false)).rejects.toThrow(
      'display probe failed',
    );
    expect(page.close).toHaveBeenCalledTimes(1);
  });
});
