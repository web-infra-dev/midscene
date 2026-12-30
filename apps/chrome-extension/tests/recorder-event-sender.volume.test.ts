import type { ChromeRecordedEvent } from '@midscene/recorder-ui';
import { expect, it, rs } from '@rstest/core';
import { RecorderEventSender } from '../src/scripts/recorder-event-sender';

it('delivers each screenshot once across growing batches and a final flush', async () => {
  const send = rs.fn(async (_event: ChromeRecordedEvent) => {});
  const sender = new RecorderEventSender(async () => {}, send);
  const events: ChromeRecordedEvent[] = [];
  for (let index = 0; index < 50; index++) {
    events.push({
      hashId: String(index),
      type: 'click',
      timestamp: 1,
      pageInfo: { width: 1280, height: 720 },
      screenshotBefore: 'x'.repeat(100_000),
    } satisfies ChromeRecordedEvent);
    await sender.send([...events], false);
  }
  await sender.send(events, true);
  expect(send.mock.calls.map(([event]) => event.hashId)).toEqual(
    events.map((event) => event.hashId),
  );
});
