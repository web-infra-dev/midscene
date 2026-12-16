import type { Browser } from 'playwright';

export async function resolveDeviceScaleFactor(
  browser: Browser,
  headless: boolean,
): Promise<number> {
  if (headless) return 1;

  // A page without viewport emulation exposes the display's native pixel ratio.
  const page = await browser.newPage({ viewport: null });
  try {
    return await page.evaluate(() => window.devicePixelRatio);
  } finally {
    await page.close();
  }
}
