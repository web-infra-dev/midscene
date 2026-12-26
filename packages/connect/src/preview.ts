import { once } from 'node:events';
import type { ServerResponse } from 'node:http';
import type { MjpegStreamOptions } from '@midscene/core/device';

const maxFrameBytes = 16 * 1024 * 1024;
export const previewBoundary = 'midscene-frame';

export function validatePreviewFrame(frame: Buffer): void {
  if (
    !Buffer.isBuffer(frame) ||
    frame.length < 4 ||
    frame.length > maxFrameBytes ||
    frame[0] !== 0xff ||
    frame[1] !== 0xd8 ||
    frame[frame.length - 2] !== 0xff ||
    frame[frame.length - 1] !== 0xd9
  ) {
    throw new Error('preview() must yield JPEG Buffers of at most 16 MiB');
  }
}

/** Backpressure prevents a slow viewer from retaining an unbounded frame queue. */
export async function writePreview(
  res: ServerResponse,
  frames: AsyncIterable<Buffer>,
  signal: AbortSignal,
) {
  for await (const frame of frames) {
    if (signal.aborted) return;
    validatePreviewFrame(frame);
    if (!res.headersSent) {
      res.writeHead(200, {
        'Content-Type': `multipart/x-mixed-replace; boundary=${previewBoundary}`,
        'Cache-Control': 'no-store',
      });
    }
    const part = Buffer.concat([
      Buffer.from(
        `--${previewBoundary}\r\nContent-Type: image/jpeg\r\nContent-Length: ${frame.length}\r\n\r\n`,
      ),
      frame,
      Buffer.from('\r\n'),
    ]);
    if (!res.write(part)) await once(res, 'drain', { signal });
  }
  if (!signal.aborted) {
    if (!res.headersSent)
      throw new Error('preview() ended without a JPEG frame');
    res.end(`--${previewBoundary}--\r\n`);
  }
}

/** Parse the Connect multipart protocol across arbitrary network chunk boundaries. */
export async function readPreview(
  response: Response,
  options: MjpegStreamOptions,
) {
  const type = response.headers.get('content-type') ?? '';
  const boundary = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(type);
  if (
    !/^multipart\/x-mixed-replace\b/i.test(type) ||
    !boundary ||
    !response.body
  ) {
    await response.body?.cancel();
    throw new Error(
      'Invalid Connect preview response: expected an MJPEG stream',
    );
  }
  const marker = `--${boundary[1] ?? boundary[2]}`;
  const reader = response.body.getReader();
  let storage = Buffer.alloc(0);
  let buffered = 0;
  let length: number | undefined;
  let ended = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      // Grow only as bytes arrive. Reserving the advertised Content-Length
      // would let a truncated header pin an entire 16 MiB allocation.
      const required = buffered + value.length;
      if (required > storage.length) {
        const next = Buffer.alloc(
          Math.max(required, Math.min(storage.length * 2, maxFrameBytes + 2)),
        );
        next.set(storage.subarray(0, buffered));
        storage = next;
      }
      storage.set(value, buffered);
      let buffer = storage.subarray(0, required);
      let completedFrame = false;
      while (true) {
        if (length === undefined) {
          if (
            buffer.subarray(0, marker.length + 2).toString() === `${marker}--`
          ) {
            ended = true;
            return;
          }
          const end = buffer.indexOf('\r\n\r\n');
          if (end < 0) {
            if (buffer.length > 8192)
              throw new Error('Preview headers are too large');
            break;
          }
          const header = buffer.subarray(0, end).toString();
          const size = /^content-length:\s*(\d+)\s*$/im.exec(header);
          if (
            !header.startsWith(`${marker}\r\n`) ||
            !/^content-type:\s*image\/jpeg\s*$/im.test(header) ||
            !size
          ) {
            throw new Error('Invalid preview frame headers');
          }
          length = Number(size[1]);
          if (length < 4 || length > maxFrameBytes)
            throw new Error('Invalid preview frame length');
          buffer = buffer.subarray(end + 4);
        }
        if (buffer.length < length + 2) break;
        const frame = buffer.subarray(0, length);
        validatePreviewFrame(frame);
        if (buffer.subarray(length, length + 2).toString() !== '\r\n')
          throw new Error('Invalid preview frame delimiter');
        options.onFrame({
          data: frame.toString('base64'),
          contentType: 'image/jpeg',
        });
        buffer = buffer.subarray(length + 2);
        length = undefined;
        completedFrame = true;
      }
      // Only the unfinished part survives the next read. No view escapes
      // the parser, as onFrame receives an immutable base64 string.
      buffered = buffer.length;
      // Release oversized batches, and shrink after a much smaller frame
      // so an isolated large image does not pin memory for the whole stream.
      if (
        storage.length > maxFrameBytes + 2 ||
        (completedFrame &&
          storage.length > 1024 * 1024 &&
          required < storage.length / 4)
      ) {
        storage = Buffer.from(buffer);
      } else if (buffered && buffered < required) {
        storage.copyWithin(0, required - buffered, required);
      }
    }
    if (!ended) throw new Error('Connect preview stream ended unexpectedly');
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
