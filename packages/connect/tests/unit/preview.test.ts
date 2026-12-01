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
