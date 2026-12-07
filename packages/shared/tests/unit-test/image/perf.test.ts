import { Buffer } from 'node:buffer';
import { performance } from 'node:perf_hooks';
import { beforeAll, describe, expect, it, rs } from '@rstest/core';
import sharp from 'sharp';
import {
  constrainBase64ImageToMaxSize,
  convertBase64ImageToJpeg,
  imageInfoOfBase64,
  parseBase64,
  resizeBase64ImageToJpeg,
} from '../../../src/img';

describe('screenshot image pipeline performance & edge cases', () => {
  const width = 1920;
  const height = 1080;
  let jpegBuf: Buffer;
  let pngBuf: Buffer;
  let jpegDataUrl: string;
  let pngDataUrl: string;

  beforeAll(async () => {
    const raw = Buffer.alloc(width * height * 3);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = (y * width + x) * 3;
        const block = ((x >> 6) + (y >> 6)) & 1;
        raw[idx] = ((x * 255) / width) ^ (block ? 40 : 0);
        raw[idx + 1] = ((y * 255) / height) ^ (block ? 20 : 0);
        raw[idx + 2] = (x + y) & 255;
      }
    }
    jpegBuf = await sharp(raw, { raw: { width, height, channels: 3 } })
      .jpeg({ quality: 90 })
      .toBuffer();
    pngBuf = await sharp(raw, { raw: { width, height, channels: 3 } })
      .png({ compressionLevel: 6 })
      .toBuffer();
    jpegDataUrl = `data:image/jpeg;base64,${jpegBuf.toString('base64')}`;
    pngDataUrl = `data:image/png;base64,${pngBuf.toString('base64')}`;
  });

  it('handles wrapped base64 and truncated PNG edge cases accurately', async () => {
    const wrappedJpeg = `data:image/jpeg;base64,${jpegBuf
      .toString('base64')
      .replace(/(.{76})/g, '$1\r\n')}`;
    await expect(imageInfoOfBase64(wrappedJpeg)).resolves.toEqual({
      width,
      height,
    });

    const truncatedPng = `data:image/png;base64,${pngBuf
      .subarray(0, pngBuf.length - 12)
      .toString('base64')}`;
    await expect(imageInfoOfBase64(truncatedPng)).rejects.toThrow(
      'Invalid image: unsupported format',
    );
  });

  it('rejects malformed base64 characters in the middle of valid PNG/JPEG payloads', async () => {
    const jpegBody = jpegBuf.toString('base64');
    const midJpeg = Math.floor(jpegBody.length / 2);
    const corruptedJpeg = `data:image/jpeg;base64,${jpegBody.slice(0, midJpeg)}!${jpegBody.slice(midJpeg + 1)}`;
    await expect(imageInfoOfBase64(corruptedJpeg)).rejects.toThrow(
      'Invalid image: malformed base64 data',
    );

    const pngBody = pngBuf.toString('base64');
    const midPng = Math.floor(pngBody.length / 2);
    const corruptedPng = `data:image/png;base64,${pngBody.slice(0, midPng)}_${pngBody.slice(midPng + 1)}`;
    await expect(imageInfoOfBase64(corruptedPng)).rejects.toThrow(
      'Invalid image: malformed base64 data',
    );
  });

  it('strips non-ASCII and form-feed whitespace when parsing base64', () => {
    expect(
      parseBase64('data:image/jpeg;base64,\ufeffQUJD\u00a0REVG\f\v'),
    ).toEqual({
      mimeType: 'image/jpeg',
      body: 'QUJDREVG',
    });
    expect(parseBase64('data:image/jpeg;base64,QUJDREVG')).toEqual({
      mimeType: 'image/jpeg',
      body: 'QUJDREVG',
    });
  });

  it('never decodes full image buffers on unscaled fast paths', async () => {
    const bufferFromSpy = rs.spyOn(Buffer, 'from');
    try {
      await expect(imageInfoOfBase64(jpegDataUrl)).resolves.toEqual({
        width,
        height,
      });
      await expect(imageInfoOfBase64(pngDataUrl)).resolves.toEqual({
        width,
        height,
      });
      await expect(convertBase64ImageToJpeg(jpegDataUrl, 90)).resolves.toBe(
        jpegDataUrl,
      );
      await expect(
        resizeBase64ImageToJpeg(jpegDataUrl, {
          sourceSize: { width, height },
          targetSize: { width, height },
          jpegQuality: 90,
        }),
      ).resolves.toBe(jpegDataUrl);
      await expect(
        constrainBase64ImageToMaxSize(pngDataUrl, { maxSize: 1920 }),
      ).resolves.toBe(pngDataUrl);

      for (const call of bufferFromSpy.mock.calls) {
        const firstArg = call[0];
        if (typeof firstArg === 'string') {
          expect(firstArg.length).toBeLessThan(8192);
        }
      }
    } finally {
      bufferFromSpy.mockRestore();
    }
  });

  it('falls back cleanly when a JPEG has an APP segment larger than 48KB before SOF', async () => {
    // Inject a 60KB COM (0xFF 0xFE) segment right after SOI (0xFF 0xD8) so SOF
    // sits beyond the 48KB header fast-path slice.
    const payloadLen = 60_000;
    const comSegment = Buffer.alloc(4 + payloadLen);
    comSegment[0] = 0xff;
    comSegment[1] = 0xfe;
    comSegment.writeUInt16BE(payloadLen + 2, 2);
    const largeHeaderJpeg = Buffer.concat([
      jpegBuf.subarray(0, 2),
      comSegment,
      jpegBuf.subarray(2),
    ]);
    const dataUrl = `data:image/jpeg;base64,${largeHeaderJpeg.toString('base64')}`;

    await expect(imageInfoOfBase64(dataUrl)).resolves.toEqual({
      width,
      height,
    });
    const unchanged = await resizeBase64ImageToJpeg(dataUrl, {
      sourceSize: { width, height },
      targetSize: { width, height },
    });
    expect(unchanged).toBe(dataUrl);
  });

  it('reads 1080p JPEG and PNG dimensions via header fast-path without full decode', async () => {
    const iterations = 100;

    // Warm up
    await imageInfoOfBase64(jpegDataUrl);
    await imageInfoOfBase64(pngDataUrl);

    const tJpeg = performance.now();
    for (let i = 0; i < iterations; i++) {
      const info = await imageInfoOfBase64(jpegDataUrl);
      expect(info).toEqual({ width, height });
    }
    const jpegAvgMs = (performance.now() - tJpeg) / iterations;

    const tPng = performance.now();
    for (let i = 0; i < iterations; i++) {
      const info = await imageInfoOfBase64(pngDataUrl);
      expect(info).toEqual({ width, height });
    }
    const pngAvgMs = (performance.now() - tPng) / iterations;

    // Header fast-path + full-body base64 validation runs in ~0.1ms (JPEG) and
    // ~1.3ms (2.1MB PNG) locally; keep generous CI budgets under --coverage
    // while structural tests above enforce zero full-buffer decoding.
    expect(jpegAvgMs).toBeLessThan(20);
    expect(pngAvgMs).toBeLessThan(50);
  });

  it('preserves unscaled 1080p JPEG in resize/convert/constrain without full re-encode', async () => {
    const iterations = 100;

    const tConvert = performance.now();
    for (let i = 0; i < iterations; i++) {
      const out = await convertBase64ImageToJpeg(jpegDataUrl, 90);
      expect(out).toBe(jpegDataUrl);
    }
    const convertAvgMs = (performance.now() - tConvert) / iterations;

    const tResize = performance.now();
    for (let i = 0; i < iterations; i++) {
      const out = await resizeBase64ImageToJpeg(jpegDataUrl, {
        sourceSize: { width, height },
        targetSize: { width, height },
        jpegQuality: 90,
      });
      expect(out).toBe(jpegDataUrl);
    }
    const resizeAvgMs = (performance.now() - tResize) / iterations;

    const tConstrain = performance.now();
    for (let i = 0; i < iterations; i++) {
      const out = await constrainBase64ImageToMaxSize(pngDataUrl, {
        maxSize: 1920,
      });
      expect(out).toBe(pngDataUrl);
    }
    const constrainAvgMs = (performance.now() - tConstrain) / iterations;

    expect(convertAvgMs).toBeLessThan(20);
    expect(resizeAvgMs).toBeLessThan(20);
    expect(constrainAvgMs).toBeLessThan(20);
  });
});
