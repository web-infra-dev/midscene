import { performance } from 'node:perf_hooks';
import {
  prepareRawScreenshot,
  prepareScreenshotForPersistence,
} from '@/agent/screenshot-preparation';
import { beforeAll, describe, expect, it } from '@rstest/core';
import sharp from 'sharp';

describe('screenshot preparation performance', () => {
  const width = 1920;
  const height = 1080;
  let jpegDataUrl: string;

  beforeAll(async () => {
    const raw = Buffer.alloc(width * height * 3);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = (y * width + x) * 3;
        raw[idx] = (x * 255) / width;
        raw[idx + 1] = (y * 255) / height;
        raw[idx + 2] = (x + y) & 255;
      }
    }
    const jpegBuf = await sharp(raw, { raw: { width, height, channels: 3 } })
      .jpeg({ quality: 90 })
      .toBuffer();
    jpegDataUrl = `data:image/jpeg;base64,${jpegBuf.toString('base64')}`;
  });

  it('prepares unscaled 1080p JPEG frames with minimal overhead', async () => {
    const iterations = 100;

    // Warm up
    await prepareRawScreenshot(jpegDataUrl);
    await prepareScreenshotForPersistence(jpegDataUrl);

    const tRaw = performance.now();
    for (let i = 0; i < iterations; i++) {
      const prepared = await prepareRawScreenshot(jpegDataUrl);
      expect(prepared.originalSize).toEqual({ width, height });
      expect(prepared.shotSize).toEqual({ width, height });
      expect(prepared.base64).toBe(jpegDataUrl);
    }
    const rawAvgMs = (performance.now() - tRaw) / iterations;

    const tPersist = performance.now();
    for (let i = 0; i < iterations; i++) {
      const persisted = await prepareScreenshotForPersistence(jpegDataUrl);
      expect(persisted).toBe(jpegDataUrl);
    }
    const persistAvgMs = (performance.now() - tPersist) / iterations;

    // Fast path runs in ~0.05-0.15ms locally; generous <5ms threshold guards against
    // reintroducing full base64 decoding + Sharp.metadata() on unscaled JPEGs.
    expect(rawAvgMs).toBeLessThan(5);
    expect(persistAvgMs).toBeLessThan(5);
  });
});
