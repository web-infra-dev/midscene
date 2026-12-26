import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { UIObservationImpl, UIObserverImpl } from '@/agent/ui-observer';
import type { DeviceFrameRef, DeviceFrameSource } from '@/device';
import { ScreenshotItem } from '@/screenshot-item';
import type { UIContext } from '@/types';
import { UIObservationRecordWriter } from '@midscene/shared/agent-tools/observation-record';
import type { UIObservationRecord } from '@midscene/shared/agent-tools/types';
import { imageInfoOfBase64 } from '@midscene/shared/img';
import { afterEach, describe, expect, it, rs } from '@rstest/core';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const createdDirectories: string[] = [];
const testPngDataUrl =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR42mP4HKzauIeNgXXZh/+7OAApSwYLCdgqFgAAAABJRU5ErkJggg==';
const largeTestPngDataUrl =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAGCAIAAABxZ0isAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEUlEQVR4nGMQqbiDFTEMpAQAorNDgTX/VEoAAAAASUVORK5CYII=';
const testJpegDataUrl =
  'data:image/jpeg;base64,/9j/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAACAAIDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAdEAACAgMAAwAAAAAAAAAAAAABAgAEAwUGEiEx/8QAFQEBAQAAAAAAAAAAAAAAAAAABgj/xAAcEQABAwUAAAAAAAAAAAAAAAAAAQIDBTI0crH/2gAMAwEAAhEDEQA/AL5zGpo5Ob1LvTrs7VMRLNiUknwHv5ERIdqObNs7qiplqH//2Q=';
const shrunkTestJpegDataUrl =
  'data:image/jpeg;base64,/9j/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAADAAQDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAACP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJ0AWYyP/9k=';

function recordWriter(): UIObservationRecordWriter {
  const directory = mkdtempSync(join(tmpdir(), 'midscene-observer-'));
  createdDirectories.push(directory);
  return new UIObservationRecordWriter(join(directory, 'observation.json'));
}

function options(extra: Record<string, unknown> = {}) {
  return extra;
}

const fakeRepresentative = (): UIContext =>
  ({
    screenshot: ScreenshotItem.create(testJpegDataUrl, 9999),
    shotSize: { width: 2, height: 2 },
    shrunkShotToLogicalRatio: 1,
  }) as UIContext;

const makeFakeSource = () => {
  let current: DeviceFrameRef | null = null;
  const decode = rs.fn(async (refs: DeviceFrameRef[]) =>
    refs.map(() => testPngDataUrl),
  );
  const stop = rs.fn();
  const source: DeviceFrameSource = {
    latest: () => current,
    decode,
    stop,
  };
  return {
    source,
    decode,
    stop,
    setLatest(ref: string, capturedAt: number) {
      current = { ref, capturedAt };
    },
  };
};

const mockInsight = () => {
  const methods = {
    query: rs.fn(),
    boolean: rs.fn(),
    number: rs.fn(),
    string: rs.fn(),
    ask: rs.fn(),
    assert: rs.fn(),
  };
  return {
    ...methods,
    aiQuery: methods.query,
    aiBoolean: methods.boolean,
    aiNumber: methods.number,
    aiString: methods.string,
    aiAsk: methods.ask,
    aiAssert: methods.assert,
  };
};

const makeDeps = (fake: ReturnType<typeof makeFakeSource> | null) => {
  const screenshot = rs.fn(async () => testPngDataUrl);
  const onStopped = rs.fn();
  return {
    deps: {
      openFrameSource: async () => fake?.source ?? undefined,
      captureRawScreenshot: screenshot,
      capturePreparedRepresentative: async () => fakeRepresentative(),
      createInsight: mockInsight,
      onStopped,
      observationRecordWriter: recordWriter(),
    },
    screenshot,
    onStopped,
  };
};

function expectJpegFrame(path: string): void {
  expect([...readFileSync(path).subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
}

function fixedRecord(): UIObservationRecord {
  return {
    type: 'midscene_ui_observation',
    version: 1,
    startedAt: 100,
    endedAt: 200,
    frames: [
      {
        path: '/tmp/unused-observation-frame.png',
        mimeType: 'image/png',
        capturedAt: 150,
      },
    ],
    shotSize: { width: 100, height: 100 },
    shrunkShotToLogicalRatio: 1,
  };
}

describe('UIObserver', () => {
  afterEach(() => {
    rs.useRealTimers();
    for (const directory of createdDirectories.splice(0)) {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('exposes records only through the observation returned by stop()', async () => {
    const fake = makeFakeSource();
    fake.setLatest('f0', 0);
    const { deps } = makeDeps(fake);
    const observer = new UIObserverImpl(deps, options({ intervalMs: 200 }));
    await observer.start();

    expect((observer as any).exportRecord).toBeUndefined();
    const observation = await observer.stop();
    await expect(observation.exportRecord()).resolves.toMatchObject({
      type: 'midscene_ui_observation',
      version: 1,
    });
  });

  it('persists source frames, aligns the representative, and stops the source', async () => {
    const fake = makeFakeSource();
    fake.setLatest('f0', 0);
    const { deps, onStopped } = makeDeps(fake);
    const observer = new UIObserverImpl(deps, options({ intervalMs: 200 }));

    await observer.start();
    fake.setLatest('f1', 100);
    await sleep(250);
    const observation = await observer.stop();
    const record = await observation.exportRecord();

    expect(observer.bufferedFrameCount).toBeGreaterThanOrEqual(2);
    expect(observation.frameCount).toBe(record.frames.length);
    expect(observation.endedAt).toBeGreaterThanOrEqual(observation.startedAt);
    expect(onStopped).toHaveBeenCalledOnce();
    expect(fake.stop).toHaveBeenCalledOnce();
    expect(record.frames.length).toBeGreaterThanOrEqual(3);
    expect(
      record.frames.every((frame) => frame.mimeType === 'image/jpeg'),
    ).toBe(true);
    expectJpegFrame(record.frames[0].path);
    expectJpegFrame(record.frames.at(-1)!.path);
    expect(record.frames[0]).not.toHaveProperty('base64');
  });

  it('reuses only consecutive scaled source frames across buffer thinning', async () => {
    const fake = makeFakeSource();
    const { deps } = makeDeps(fake);
    const persist = rs.spyOn(deps.observationRecordWriter, 'persistFrame');
    const observer = new UIObserverImpl(
      { ...deps, screenshotShrinkFactor: 2 },
      { maxFrames: 2 },
    );
    (observer as any).source = fake.source;
    const frames = [testPngDataUrl, largeTestPngDataUrl, testPngDataUrl];
    for (let i = 0; i < frames.length; i++) {
      for (const timestamp of [2 * i, 2 * i + 1]) {
        fake.setLatest(frames[i], timestamp);
        await (observer as any).captureOnce();
      }
    }
    const record = await (await observer.stop()).exportRecord();
    expect(persist).toHaveBeenCalledTimes(3);
    expect(record.frames.map((frame) => frame.capturedAt)).toEqual([0, 5, 5]);
    expect(record.frames[0].path).toBe(record.frames[1].path);
    expectJpegFrame(record.frames[1].path);
    expect(JSON.stringify((observer as any).frames)).not.toContain('base64');
    await observer.dispose();
  });

  it('retries failed fallback writes and timestamps every repeated sample', async () => {
    const { deps } = makeDeps(null);
    const persist = rs
      .spyOn(deps.observationRecordWriter, 'persistFrame')
      .mockImplementationOnce(() => {
        throw new Error('write failed');
      });
    const observer = new UIObserverImpl(deps);
    rs.useFakeTimers();
    for (const timestamp of [100, 200, 300]) {
      rs.setSystemTime(timestamp);
      await (observer as any).captureOnce();
    }
    expect(deps.captureRawScreenshot).toHaveBeenCalledTimes(3);
    expect(persist).toHaveBeenCalledTimes(2);
    const record = await (await observer.stop()).exportRecord();
    expect(record.frames.map((frame) => frame.capturedAt)).toEqual([
      200, 300, 9999,
    ]);
    expect(record.frames[0].path).toBe(record.frames[1].path);
    expectJpegFrame(record.frames[0].path);
    expect(persist).toHaveBeenCalledTimes(3);
    await observer.dispose();
  });

  it('decodes opaque source handles in bounded batches and detaches exports', async () => {
    const fake = makeFakeSource();
    const { deps } = makeDeps(fake);
    const observer = new UIObserverImpl(
      deps,
      options({ intervalMs: 200, maxFrames: 30 }),
    );
    for (let index = 0; index < 10; index++) {
      (observer as any).pushFrame({ ref: `f${index}`, capturedAt: index });
    }
    (observer as any).source = fake.source;
    const observation = await observer.stop();
    const firstRecord = await observation.exportRecord();
    const secondRecord = await observation.exportRecord();

    expect(firstRecord).not.toBe(secondRecord);
    firstRecord.frames.length = 0;
    expect(secondRecord.frames).toHaveLength(11);
    expect(fake.decode).toHaveBeenCalledTimes(3);
    expect(fake.decode.mock.calls.every(([batch]) => batch.length <= 4)).toBe(
      true,
    );
    expect(firstRecord.frames).toHaveLength(0);
  });

  it('exports every buffered frame up to the configured cap', async () => {
    const fake = makeFakeSource();
    const { deps } = makeDeps(fake);
    const observer = new UIObserverImpl(
      deps,
      options({ intervalMs: 200, maxFrames: 30 }),
    );
    for (let index = 0; index < 30; index++) {
      (observer as any).pushFrame({ ref: `f${index}`, capturedAt: index });
    }
    (observer as any).source = fake.source;
    const observation = await observer.stop();
    const record = await observation.exportRecord();

    expect(record.frames).toHaveLength(31);
    expect(fake.decode.mock.calls.flatMap(([frames]) => frames)).toHaveLength(
      30,
    );
    expect(
      record.frames.every((frame) => frame.mimeType === 'image/jpeg'),
    ).toBe(true);
    for (const frame of record.frames) {
      expectJpegFrame(frame.path);
      const base64 = readFileSync(frame.path).toString('base64');
      await expect(
        imageInfoOfBase64(`data:${frame.mimeType};base64,${base64}`),
      ).resolves.toEqual(record.shotSize);
    }
  });

  it('smart thinning preserves change points and temporal endpoints', () => {
    const fake = makeFakeSource();
    const { deps } = makeDeps(fake);
    const observer = new UIObserverImpl(
      deps,
      options({ intervalMs: 200, maxFrames: 10 }),
    );
    const refs = [
      'a',
      'a',
      'a',
      'a',
      'a',
      'b',
      'b',
      'b',
      'b',
      'b',
      'c',
      'c',
      'c',
      'c',
      'c',
      'c',
    ];
    refs.forEach((ref, capturedAt) =>
      (observer as any).pushFrame({ ref, capturedAt }),
    );

    const frames = (observer as any).frames as DeviceFrameRef[];
    expect(frames.map((frame) => frame.ref)).toEqual(
      expect.arrayContaining(['a', 'b', 'c']),
    );
    expect(frames[0].ref).toBe('a');
    expect(frames.at(-1)!.ref).toBe('c');
  });

  it('enforces maxFrames even when every frame is a change point', () => {
    const fake = makeFakeSource();
    const { deps } = makeDeps(fake);
    const observer = new UIObserverImpl(
      deps,
      options({ intervalMs: 200, maxFrames: 10 }),
    );
    for (let index = 0; index < 16; index++) {
      (observer as any).pushFrame({ ref: `frame-${index}`, capturedAt: index });
    }

    const frames = (observer as any).frames as DeviceFrameRef[];
    expect(frames).toHaveLength(10);
    expect(frames[0].ref).toBe('frame-0');
    expect(frames.at(-1)!.ref).toBe('frame-15');
  });

  it('prunes persisted image files when the frame buffer is thinned', () => {
    const fake = makeFakeSource();
    const { deps } = makeDeps(fake);
    const writer = deps.observationRecordWriter;
    const observer = new UIObserverImpl(
      deps,
      options({ intervalMs: 200, maxFrames: 2 }),
    );

    for (let index = 0; index < 12; index++) {
      const persisted = writer.persistFrame(
        `data:image/png;base64,${Buffer.from(`frame-${index}`).toString('base64')}`,
        index,
      );
      (observer as any).pushFrame({
        ref: persisted.path,
        capturedAt: index,
        persisted,
      });
    }

    const retainedFrames = (observer as any).frames as Array<{
      persisted: { path: string };
    }>;
    const framesDirectory = dirname(
      writer.resolveFramePath(retainedFrames[0].persisted as any),
    );
    expect(retainedFrames).toHaveLength(2);
    expect(readdirSync(framesDirectory)).toHaveLength(2);
  });

  it('disposes the file-backed record after it is no longer needed', async () => {
    const fake = makeFakeSource();
    const { deps } = makeDeps(fake);
    const observer = new UIObserverImpl(deps, options({ intervalMs: 200 }));
    const persisted = deps.observationRecordWriter.persistFrame(
      `data:image/png;base64,${Buffer.from('frame').toString('base64')}`,
      100,
    );
    (observer as any).pushFrame({
      ref: persisted.path,
      capturedAt: 100,
      persisted,
    });
    const observation = await observer.stop();
    const record = await observation.exportRecord();
    expect(readFileSync(record.frames[0].path)).toBeDefined();

    await observation.dispose();

    expect(() => readFileSync(record.frames[0].path)).toThrow();
    await expect(observation.exportRecord()).rejects.toThrow(/disposed/);
  });

  it('rejects live DOM options before delegating an observation insight', async () => {
    const insight = mockInsight();
    const observation = new UIObservationImpl(fixedRecord(), insight);

    await expect(
      observation.aiBoolean('is the old toast visible?', {
        domIncluded: true,
      } as never),
    ).rejects.toThrow(/does not support domIncluded/);
    expect(insight.boolean).not.toHaveBeenCalled();
  });

  it('keeps failed observation cleanup retryable', async () => {
    const disposeRecord = rs
      .fn()
      .mockImplementationOnce(() => {
        throw new Error('directory is busy');
      })
      .mockImplementationOnce(() => undefined);
    const onDisposed = rs.fn();
    const observation = new UIObservationImpl(
      fixedRecord(),
      mockInsight(),
      disposeRecord,
      onDisposed,
    );

    await expect(observation.dispose()).rejects.toThrow('directory is busy');
    expect(onDisposed).not.toHaveBeenCalled();
    await expect(observation.dispose()).resolves.toBeUndefined();
    expect(disposeRecord).toHaveBeenCalledTimes(2);
    expect(onDisposed).toHaveBeenCalledOnce();
  });

  it('watchdog auto-stops and can also be disabled', async () => {
    rs.useFakeTimers();
    const fake = makeFakeSource();
    fake.setLatest('f0', 0);
    const first = makeDeps(fake);
    const observer = new UIObserverImpl(
      first.deps,
      options({ intervalMs: 200, watchdogMs: 5000 }),
    );
    await observer.start();
    rs.advanceTimersByTime(5000);
    await rs.runAllTimersAsync();
    await observer.stop();
    expect(first.onStopped).toHaveBeenCalledOnce();

    const secondFake = makeFakeSource();
    secondFake.setLatest('f0', 0);
    const second = makeDeps(secondFake);
    const disabled = new UIObserverImpl(
      second.deps,
      options({ intervalMs: 200, watchdogMs: 0 }),
    );
    await disabled.start();
    rs.advanceTimersByTime(60000);
    await Promise.resolve();
    expect(second.onStopped).not.toHaveBeenCalled();
    await disabled.stop();
  });

  it('warns without dropping records over the soft frame limit', async () => {
    const fake = makeFakeSource();
    const { deps } = makeDeps(fake);
    const observer = new UIObserverImpl(
      deps,
      options({ intervalMs: 200, maxFrames: 60 }),
    );
    for (let index = 0; index < 55; index++) {
      (observer as any).pushFrame({ ref: `f${index}`, capturedAt: index });
    }
    (observer as any).source = fake.source;
    const observation = await observer.stop();
    const record = await observation.exportRecord();
    expect(record.frames).toHaveLength(56);
  });

  it('persists fallback screenshots immediately as JPEG files', async () => {
    const { deps, screenshot } = makeDeps(null);
    const observer = new UIObserverImpl(deps, options({ intervalMs: 200 }));
    await observer.start();
    await sleep(250);
    const observation = await observer.stop();
    const record = await observation.exportRecord();

    expect(screenshot).toHaveBeenCalled();
    expect(
      record.frames.every((frame) => frame.mimeType === 'image/jpeg'),
    ).toBe(true);
    expectJpegFrame(record.frames[0].path);
    expect((observer as any).frames[0].ref).not.toContain('base64');
  });

  it('does not shrink an already prepared fallback representative again', async () => {
    const { deps } = makeDeps(null);
    const observer = new UIObserverImpl(
      {
        ...deps,
        captureRawScreenshot: async () => largeTestPngDataUrl,
        capturePreparedRepresentative: async () =>
          ({
            screenshot: ScreenshotItem.create(shrunkTestJpegDataUrl, 9999),
            shotSize: { width: 4, height: 3 },
            shrunkShotToLogicalRatio: 1,
          }) as UIContext,
        screenshotShrinkFactor: 2,
      },
      options({ intervalMs: 200 }),
    );
    await observer.start();
    const observation = await observer.stop();
    const record = await observation.exportRecord();

    expect(record.shotSize).toEqual({ width: 4, height: 3 });
    for (const frame of record.frames) {
      const base64 = readFileSync(frame.path).toString('base64');
      await expect(
        imageInfoOfBase64(`data:${frame.mimeType};base64,${base64}`),
      ).resolves.toEqual(record.shotSize);
    }
  });

  it('falls back when opening the frame source throws', async () => {
    const screenshot = rs.fn(async () => testPngDataUrl);
    const observer = new UIObserverImpl(
      {
        openFrameSource: async () => {
          throw new Error('stream unavailable');
        },
        captureRawScreenshot: screenshot,
        capturePreparedRepresentative: async () => fakeRepresentative(),
        createInsight: mockInsight,
        observationRecordWriter: recordWriter(),
      },
      options({ intervalMs: 200 }),
    );
    await observer.start();
    const observation = await observer.stop();
    await observation.exportRecord();
    expect(screenshot).toHaveBeenCalled();
  });

  it('stop and export are idempotent', async () => {
    const fake = makeFakeSource();
    fake.setLatest('f0', 0);
    const { deps, onStopped } = makeDeps(fake);
    const observer = new UIObserverImpl(deps, options({ intervalMs: 200 }));
    await observer.start();
    const firstObservation = await observer.stop();
    const secondObservation = await observer.stop();
    const first = await firstObservation.exportRecord();
    const second = await secondObservation.exportRecord();

    expect(onStopped).toHaveBeenCalledOnce();
    expect(secondObservation).toBe(firstObservation);
    expect(second).not.toBe(first);
    expect(second).toEqual(first);
  });

  it('concurrent stop calls wait for the same finalization', async () => {
    const fake = makeFakeSource();
    fake.setLatest('f0', 0);
    let finishRepresentative: (() => void) | undefined;
    const representativeReady = new Promise<void>((resolve) => {
      finishRepresentative = resolve;
    });
    const { deps, onStopped } = makeDeps(fake);
    deps.capturePreparedRepresentative = async () => {
      await representativeReady;
      return fakeRepresentative();
    };
    const observer = new UIObserverImpl(deps, options({ intervalMs: 200 }));
    await observer.start();

    const firstStop = observer.stop();
    const secondStop = observer.stop();
    finishRepresentative?.();
    const [firstObservation, secondObservation] = await Promise.all([
      firstStop,
      secondStop,
    ]);
    expect(secondObservation).toBe(firstObservation);
    await expect(firstObservation.exportRecord()).resolves.toMatchObject({
      type: 'midscene_ui_observation',
      version: 1,
    });
    expect(onStopped).toHaveBeenCalledOnce();
  });
});
