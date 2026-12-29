import { describe, expect, it, rs } from '@rstest/core';
import { readPreview } from '../../src/preview';
const frame = Buffer.from([0xff, 0xd8, 1, 2, 0xff, 0xd9]);

describe('Connect preview', () => {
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
