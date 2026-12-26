import { describe, expect, it, rs } from '@rstest/core';
import { IOSDevice } from '../../src/device';
import {
  MjpegFrameSource,
  extractJpegFrames,
} from '../../src/mjpeg-frame-source';

// A minimal "JPEG": SOI (FF D8) + a tag byte + EOI (FF D9).
const jpeg = (tag: number): Buffer =>
  Buffer.from([0xff, 0xd8, tag, 0xff, 0xd9]);

describe('extractJpegFrames', () => {
  it('extracts a single complete frame and leaves no remainder', () => {
    const { frames, rest } = extractJpegFrames(jpeg(0x01));
    expect(frames).toHaveLength(1);
    expect([...frames[0]]).toEqual([0xff, 0xd8, 0x01, 0xff, 0xd9]);
    expect(rest).toHaveLength(0);
  });

  it('extracts multiple frames in order', () => {
    const buf = Buffer.concat([jpeg(0x01), jpeg(0x02), jpeg(0x03)]);
    const { frames, rest } = extractJpegFrames(buf);
    expect(frames).toHaveLength(3);
    expect(frames.map((f) => f[2])).toEqual([0x01, 0x02, 0x03]);
    expect(rest).toHaveLength(0);
  });

  it('ignores boundary/header bytes before the SOI', () => {
    const boundary = Buffer.from(
      '--BoundaryString\r\nContent-Type: image/jpeg\r\n\r\n',
    );
    const { frames, rest } = extractJpegFrames(
      Buffer.concat([boundary, jpeg(0x07)]),
    );
    expect(frames).toHaveLength(1);
    expect(frames[0][2]).toBe(0x07);
    expect(rest).toHaveLength(0);
  });

  it('carries an incomplete frame (SOI without EOI) into rest', () => {
    const partial = Buffer.from([0xff, 0xd8, 0xaa, 0xbb]); // no EOI yet
    const { frames, rest } = extractJpegFrames(partial);
    expect(frames).toHaveLength(0);
    expect([...rest]).toEqual([0xff, 0xd8, 0xaa, 0xbb]);
  });

  it('reassembles a frame split across two chunks', () => {
    const full = jpeg(0x42);
    const chunkA = full.subarray(0, 3); // FF D8 42
    const chunkB = full.subarray(3); // FF D9

    const first = extractJpegFrames(chunkA);
    expect(first.frames).toHaveLength(0);

    const second = extractJpegFrames(Buffer.concat([first.rest, chunkB]));
    expect(second.frames).toHaveLength(1);
    expect(second.frames[0][2]).toBe(0x42);
    expect(second.rest).toHaveLength(0);
  });

  it('keeps a trailing 0xFF that may begin a split SOI marker', () => {
    const { frames, rest } = extractJpegFrames(
      Buffer.concat([jpeg(0x01), Buffer.from([0xff])]),
    );
    expect(frames).toHaveLength(1);
    expect([...rest]).toEqual([0xff]);
  });
});

describe('IOSDevice MJPEG frame source opt-in', () => {
  it('does not expose openFrameSource by default', () => {
    const device = new IOSDevice({ wdaMjpegPort: 9123 });
    expect(device.openFrameSource).toBeUndefined();
  });

  it('exposes openFrameSource when explicitly enabled', () => {
    const device = new IOSDevice({
      wdaMjpegPort: 9123,
      wdaMjpegFrameSource: { enabled: true },
    });
    expect(typeof device.openFrameSource).toBe('function');
  });

  it('builds the stream URL from the per-device wdaMjpegPort (multi-device)', () => {
    const a = new IOSDevice({ wdaHost: '127.0.0.1', wdaMjpegPort: 9101 });
    const b = new IOSDevice({ wdaHost: '127.0.0.1', wdaMjpegPort: 9102 });
    expect(a.mjpegStreamUrl).toBe('http://127.0.0.1:9101');
    expect(b.mjpegStreamUrl).toBe('http://127.0.0.1:9102');
  });

  it('keeps a gateway API URL separate from the default local MJPEG stream', () => {
    const device = new IOSDevice({
      wdaBaseUrl: 'https://gateway.example/code/wda',
    });
    expect(device.mjpegStreamUrl).toBe('http://localhost:9100');
  });

  it('uses an independent HTTPS MJPEG stream URL with a path and query', () => {
    const device = new IOSDevice({
      wdaBaseUrl: 'https://gateway.example/code/wda',
      wdaMjpegUrl: 'https://stream.example:8443/code/mjpeg?token=secret',
      wdaMjpegFrameSource: { enabled: true },
    });
    expect(device.mjpegStreamUrl).toBe(
      'https://stream.example:8443/code/mjpeg?token=secret',
    );
    expect(device.openFrameSource).toBeTypeOf('function');
  });

  it('rejects conflicting or invalid MJPEG stream options without revealing the URL', () => {
    const secretUrl = 'https://stream.example/private/mjpeg?token=secret';
    expect(
      () => new IOSDevice({ wdaMjpegUrl: secretUrl, wdaMjpegPort: 9100 }),
    ).toThrow(/wdaMjpegUrl cannot be used with wdaMjpegPort/);
    for (const wdaMjpegUrl of [
      'ftp://stream.example/mjpeg',
      'https://user:password@stream.example/mjpeg',
      'https://stream.example/mjpeg#',
      'not-a-url',
    ]) {
      expect(() => new IOSDevice({ wdaMjpegUrl })).toThrow();
    }
    try {
      new IOSDevice({ wdaMjpegUrl: secretUrl, wdaMjpegPort: 9100 });
    } catch (error) {
      expect(String(error)).not.toContain('secret');
    }
  });

  it('wraps the MJPEG stream as a frame source (identity decode, stop tears down)', async () => {
    const device = new IOSDevice({
      wdaMjpegPort: 9123,
      wdaMjpegFrameSource: { enabled: true },
    });
    const stop = rs.fn();
    const fakeMjpeg = {
      getLatest: () => ({
        base64: 'data:image/jpeg;base64,FRAME',
        capturedAt: 42,
      }),
      stop,
    };
    (device as any).ensureMjpegFrameSource = rs
      .fn()
      .mockImplementation(async () => {
        (device as any).mjpegFrameSource = fakeMjpeg;
        return fakeMjpeg;
      });

    const source = await device.openFrameSource!();
    const latest = source!.latest();
    expect(latest?.ref).toBe('data:image/jpeg;base64,FRAME');
    expect(latest?.capturedAt).toBe(42);

    // frames are already data URLs — decode is a pass-through
    const images = await source!.decode([latest!]);
    expect(images).toEqual(['data:image/jpeg;base64,FRAME']);

    // stop() tears down the stream so device-side encoding stops
    await source!.stop();
    expect(stop).toHaveBeenCalledTimes(1);
    expect((device as any).mjpegFrameSource).toBeNull();
  });
});

describe('MjpegFrameSource', () => {
  it('decodes frames from a streamed MJPEG response and exposes the latest', async () => {
    const full = Buffer.concat([jpeg(0x01), jpeg(0x02)]);
    const body = {
      async *[Symbol.asyncIterator]() {
        yield new Uint8Array(full.subarray(0, 4));
        yield new Uint8Array(full.subarray(4));
      },
    };
    const fetchMock = async () =>
      ({ ok: true, status: 200, body }) as unknown as Response;
    const originalFetch = globalThis.fetch;
    (globalThis as any).fetch = fetchMock;

    try {
      let t = 1000;
      const source = new MjpegFrameSource('http://localhost:9100', () => t++);
      await source.ensureStarted(2000);
      const latest = source.getLatest();
      expect(latest).not.toBeNull();
      expect(latest?.base64.startsWith('data:image/jpeg;base64,')).toBe(true);
      // last frame in the stream is jpeg(0x02)
      const decoded = Buffer.from(
        latest!.base64.replace('data:image/jpeg;base64,', ''),
        'base64',
      );
      expect(decoded[2]).toBe(0x02);
      source.stop();
    } finally {
      (globalThis as any).fetch = originalFetch;
    }
  });

  it('keeps split markers and partial frames across buffer growth and reuse', async () => {
    const large = Buffer.concat([
      Buffer.from([0xff, 0xd8]),
      Buffer.alloc(64 * 1024, 0x42),
      Buffer.from([0xff, 0xd9]),
    ]);
    const body = {
      async *[Symbol.asyncIterator]() {
        // A complete frame, boundary and split SOI in the same chunk.
        yield Buffer.concat([
          jpeg(1),
          Buffer.from('\r\n--part'),
          large.subarray(0, 1),
        ]);
        for (let i = 1; i < large.length - 1; i += 257) {
          yield large.subarray(i, Math.min(i + 257, large.length - 1));
        }
        // Complete the split EOI, then leave a new partial frame. The partial
        // frame must not overwrite the bytes just published.
        yield Buffer.concat([large.subarray(-1), jpeg(3).subarray(0, 3)]);
      },
    };
    const fetchMock = rs.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      body,
    } as unknown as Response);
    const source = new MjpegFrameSource('http://localhost:9100');
    try {
      await source.ensureStarted();
      expect(source.getLatest()?.base64).toBe(
        `data:image/jpeg;base64,${large.toString('base64')}`,
      );
    } finally {
      source.stop();
      fetchMock.mockRestore();
    }
  });

  it('ignores stale bytes and compacts overlapping partial frames on a real response body', async () => {
    rs.useFakeTimers();
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const response = new Response(
      new ReadableStream<Uint8Array>({
        start(stream) {
          controller = stream;
        },
      }),
    );
    const fetchMock = rs.spyOn(globalThis, 'fetch').mockResolvedValue(response);
    const source = new MjpegFrameSource('http://localhost:9100');
    try {
      const started = source.ensureStarted();
      controller.enqueue(Buffer.concat([jpeg(1), jpeg(2), jpeg(3)]));
      await rs.advanceTimersByTimeAsync(30);
      await started;
      const previous = source.getLatest();
      expect(previous?.base64).toBe(
        `data:image/jpeg;base64,${jpeg(3).toString('base64')}`,
      );

      // A stale EOI still sits just beyond this chunk in the reused buffer.
      controller.enqueue(jpeg(4).subarray(0, 3));
      controller.enqueue(new Uint8Array());
      await rs.advanceTimersByTimeAsync(10);
      expect(source.getLatest()).toEqual(previous);

      const next = Buffer.from([
        0xff,
        0xd8,
        ...Buffer.alloc(16, 5),
        0xff,
        0xd9,
      ]);
      controller.enqueue(
        Buffer.concat([jpeg(4).subarray(3), next.subarray(0, -1)]),
      );
      await rs.advanceTimersByTimeAsync(10);
      expect(source.getLatest()?.base64).toBe(
        `data:image/jpeg;base64,${jpeg(4).toString('base64')}`,
      );

      controller.enqueue(next.subarray(-1));
      await rs.advanceTimersByTimeAsync(10);
      expect(source.getLatest()?.base64).toBe(
        `data:image/jpeg;base64,${next.toString('base64')}`,
      );
    } finally {
      source.stop();
      controller.close();
      fetchMock.mockRestore();
      rs.useRealTimers();
    }
  });

  it('discards interrupted frames on reconnect and recovers after oversized input', async () => {
    rs.useFakeTimers();
    const interrupted = {
      async *[Symbol.asyncIterator]() {
        yield jpeg(1).subarray(0, 3);
        throw new Error('stream disconnected');
      },
    };
    const recovered = {
      async *[Symbol.asyncIterator]() {
        yield jpeg(1).subarray(3);
        await new Promise((resolve) => setTimeout(resolve, 100));
        const invalid = Buffer.alloc(8 * 1024 * 1024 + 1);
        jpeg(2).copy(invalid, 0, 0, 3);
        invalid[invalid.length - 1] = 0xff;
        yield invalid;
        for (const byte of jpeg(3).subarray(1)) yield Uint8Array.of(byte);
      },
    };
    const fetchMock = rs
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce({
        ok: true,
        body: interrupted,
      } as unknown as Response)
      .mockResolvedValueOnce({
        ok: true,
        body: recovered,
      } as unknown as Response);
    const source = new MjpegFrameSource('http://localhost:9100');
    try {
      const started = source.ensureStarted();
      await rs.advanceTimersByTimeAsync(550);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(source.getLatest()).toBeNull();
      await rs.advanceTimersByTimeAsync(100);
      await started;
      expect(source.getLatest()?.base64).toBe(
        `data:image/jpeg;base64,${jpeg(3).toString('base64')}`,
      );
    } finally {
      source.stop();
      fetchMock.mockRestore();
      rs.useRealTimers();
    }
  });

  it('does not include a signed stream URL in a startup timeout', async () => {
    const originalFetch = globalThis.fetch;
    (globalThis as any).fetch = async () =>
      ({ ok: false, status: 503, body: null }) as Response;
    let now = 0;
    const source = new MjpegFrameSource(
      'https://stream.example/live/mjpeg?token=secret',
      () => {
        now += 1000;
        return now;
      },
    );
    try {
      await expect(source.ensureStarted(3000)).rejects.toThrow(
        'no frame received within 3000ms',
      );
    } finally {
      source.stop();
      (globalThis as any).fetch = originalFetch;
    }
  });
});
