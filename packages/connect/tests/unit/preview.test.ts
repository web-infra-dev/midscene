import { setTimeout } from 'node:timers/promises';
import { describe, expect, it, rs } from '@rstest/core';
import { RemoteDevice } from '../../src/client';
import { readPreview } from '../../src/preview';
import { serveDevice } from '../../src/server';

const frame = Buffer.from([0xff, 0xd8, 1, 2, 0xff, 0xd9]);

describe('Connect preview', () => {
  it('streams authenticated frames, permits actions and releases the producer on stop', async () => {
    let stopped!: () => void;
    const released = new Promise<void>((resolve) => {
      stopped = resolve;
    });
    const action = rs.fn(async () => {});
    const served = await serveDevice(
      {
        name: 'preview',
        connect: () => ({
          screenshot: () => frame,
          actions: { homeButton: action },
          async *preview(signal) {
            try {
              while (!signal.aborted) {
                yield frame;
                await setTimeout(10, undefined, { signal });
              }
            } finally {
              stopped();
            }
          },
        }),
      },
      { port: 0, token: 'preview-test' },
    );
    let device: RemoteDevice | undefined;
    try {
      expect((await fetch(`${served.url}/api/preview`)).status).toBe(401);
      device = await RemoteDevice.connect({
        url: served.url,
        token: 'preview-test',
      });
      expect(device.info.preview).toBe(true);
      const spec = await (await fetch(`${served.url}/api/openapi.json`)).json();
      expect(spec.paths['/api/preview']).toBeDefined();
      let gotFrame!: () => void;
      const received = new Promise<void>((resolve) => {
        gotFrame = resolve;
      });
      const errors = rs.fn();
      const handle = await device.startMjpegStream!({
        onFrame: (value) => {
          expect(value.data).toBe(frame.toString('base64'));
          gotFrame();
        },
        onError: errors,
      });
      await received;
      await device.inputPrimitives.system!.homeButton!();
      expect(action).toHaveBeenCalledTimes(1);
      await handle.stop();
      await released;
      expect(errors).not.toHaveBeenCalled();
    } finally {
      await device?.destroy();
      await served.close();
    }
  });

  it('only advertises previews when supported', async () => {
    const served = await serveDevice(
      { name: 'still', connect: () => ({ screenshot: () => frame }) },
      { port: 0 },
    );
    try {
      const device = await RemoteDevice.connect({ url: served.url });
      expect(device.startMjpegStream).toBeUndefined();
      expect((await fetch(`${served.url}/api/preview`)).status).toBe(404);
    } finally {
      await served.close();
    }
  });

  it('bounds reassembly allocations for fragmented and coalesced frames', async () => {
    const image = Buffer.concat([
      frame.subarray(0, 2),
      Buffer.alloc(128 * 1024, 7),
      frame.subarray(-2),
    ]);
    const part = (jpeg: Buffer) =>
      Buffer.concat([
        Buffer.from(
          `--test\r\nContent-Type: image/jpeg\r\nContent-Length: ${jpeg.length}\r\n\r\n`,
        ),
        jpeg,
        Buffer.from('\r\n'),
      ]);
    const bytes = Buffer.concat([
      part(image),
      part(frame),
      part(image),
      Buffer.from('--test--\r\n'),
    ]);
    const stream = new ReadableStream({
      start(controller) {
        for (let offset = 0; offset < bytes.length; offset += 1024)
          controller.enqueue(bytes.subarray(offset, offset + 1024));
        controller.close();
      },
    });
    const response = new Response(stream, {
      headers: { 'Content-Type': 'multipart/x-mixed-replace; boundary=test' },
    });
    const frames: string[] = [];
    const concat = rs.spyOn(Buffer, 'concat');
    const alloc = rs.spyOn(Buffer, 'alloc');
    let allocated = 0;
    try {
      await readPreview(response, { onFrame: ({ data }) => frames.push(data) });
      for (const result of [...concat.mock.results, ...alloc.mock.results])
        if (result.type === 'return') allocated += result.value.length;
    } finally {
      alloc.mockRestore();
      concat.mockRestore();
    }
    expect(frames).toEqual(
      [image, frame, image].map((jpeg) => jpeg.toString('base64')),
    );
    expect(allocated).toBeLessThan(4 * bytes.length);
    expect(stream.locked).toBe(false);
  });

  it('rejects a split invalid delimiter without forwarding stale data', async () => {
    const cancel = rs.fn();
    const header = Buffer.from(
      '--test\r\nContent-Type: image/jpeg\r\nContent-Length: 6\r\n\r\n',
    );
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(
          Buffer.concat([
            header,
            frame,
            Buffer.from('\r\n'),
            header,
            frame,
            Buffer.from('\r'),
          ]),
        );
        controller.enqueue(Buffer.from('!'));
      },
      cancel,
    });
    const response = new Response(stream, {
      headers: { 'Content-Type': 'multipart/x-mixed-replace; boundary=test' },
    });
    const onFrame = rs.fn();
    await expect(readPreview(response, { onFrame })).rejects.toThrow(
      /delimiter/,
    );
    expect(onFrame).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(stream.locked).toBe(false);
  });

  it('parses every possible chunk boundary and rejects truncated or oversized frames', async () => {
    const part = Buffer.concat([
      Buffer.from(
        '--test\r\nContent-Type: image/jpeg\r\nContent-Length: 6\r\n\r\n',
      ),
      frame,
      Buffer.from('\r\n--test--\r\n'),
    ]);
    const response = (bytes: Buffer, split: number) =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(bytes.subarray(0, split));
            controller.enqueue(bytes.subarray(split));
            controller.close();
          },
        }),
        {
          headers: {
            'Content-Type': 'multipart/x-mixed-replace; boundary="test"',
          },
        },
      );
    for (let split = 1; split < part.length; split++) {
      const onFrame = rs.fn();
      await readPreview(response(part, split), { onFrame });
      expect(onFrame).toHaveBeenCalledTimes(1);
    }
    await expect(
      readPreview(response(part.subarray(0, part.length - 15), 20), {
        onFrame: rs.fn(),
      }),
    ).rejects.toThrow(/unexpectedly/);
    const oversized = Buffer.from(
      '--test\r\nContent-Type: image/jpeg\r\nContent-Length: 999999999\r\n\r\n',
    );
    await expect(
      readPreview(response(oversized, 10), { onFrame: rs.fn() }),
    ).rejects.toThrow(/length/);
  });
});

it.each(['destroy', 'signal', 'server'])(
  'aborts the producer on %s cleanup',
  async (mode) => {
    let released!: () => void;
    const stopped = new Promise<void>((resolve) => {
      released = resolve;
    });
    const served = await serveDevice(
      {
        name: 'cancel',
        connect: () => ({
          screenshot: () => frame,
          async *preview(signal) {
            try {
              yield frame;
              await setTimeout(60_000, undefined, { signal });
            } finally {
              released();
            }
          },
        }),
      },
      { port: 0 },
    );
    try {
      const device = await RemoteDevice.connect({ url: served.url });
      const controller = new AbortController();
      await device.startMjpegStream!({
        onFrame: () => {},
        signal: controller.signal,
      });
      if (mode === 'signal') controller.abort();
      else if (mode === 'server') await served.close();
      else await device.destroy();
      await stopped;
      // Destruction is idempotent and does not stop the shared server.
      await device.destroy();
      if (mode !== 'server')
        expect((await fetch(`${served.url}/api/info`)).status).toBe(200);
    } finally {
      await served.close();
    }
  },
);

it('reports invalid producers before opening a successful stream', async () => {
  const served = await serveDevice(
    {
      name: 'invalid',
      connect: () => ({
        screenshot: () => frame,
        async *preview() {
          yield Buffer.from('not a JPEG');
        },
      }),
    },
    { port: 0 },
  );
  try {
    const response = await fetch(`${served.url}/api/preview`);
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ code: 'PREVIEW_FAILED' });
  } finally {
    await served.close();
  }
});
