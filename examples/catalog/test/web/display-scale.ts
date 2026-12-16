import type { Browser } from 'playwright';

function readPositiveScale(value: string | undefined, name: string) {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;

  const scale = Number(trimmed);
  if (!Number.isFinite(scale) || scale <= 0) {
    throw new Error(`${name} must be a finite number greater than 0.`);
  }
  return scale;
}

async function detectDeviceScaleFactor(browser: Browser): Promise<number> {
  // A page without viewport emulation exposes the display's native pixel ratio.
  const page = await browser.newPage({ viewport: null });
  try {
    return await page.evaluate(() => window.devicePixelRatio);
  } finally {
    await page.close();
  }
}

export async function resolveDisplayScale(
  browser: Browser,
  headless: boolean,
  env: Readonly<Record<string, string | undefined>>,
) {
  const deviceScaleOverride = readPositiveScale(
    env.MIDSCENE_WEB_DEVICE_SCALE_FACTOR,
    'MIDSCENE_WEB_DEVICE_SCALE_FACTOR',
  );
  const screenshotShrinkOverride = readPositiveScale(
    env.MIDSCENE_WEB_SCREENSHOT_SHRINK_FACTOR,
    'MIDSCENE_WEB_SCREENSHOT_SHRINK_FACTOR',
  );
  if (screenshotShrinkOverride !== undefined && screenshotShrinkOverride < 1) {
    throw new Error(
      'MIDSCENE_WEB_SCREENSHOT_SHRINK_FACTOR must be at least 1.',
    );
  }

  const deviceScaleFactor =
    deviceScaleOverride ??
    (headless ? 1 : await detectDeviceScaleFactor(browser));
  return {
    deviceScaleFactor,
    screenshotShrinkFactor:
      screenshotShrinkOverride ?? Math.max(1, deviceScaleFactor),
  };
}
