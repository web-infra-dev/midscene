/** @rstest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, rs } from '@rstest/core';
import { act, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { timelineImageStore } from './timeline-image-store';
import type { TimelineThumbnail } from './timeline-images';
import {
  type PositionedTimelineImage,
  useTimelineImages,
} from './use-timeline-images';
import { useTimelineViewport } from './use-timeline-viewport';

rs.mock('./use-timeline-viewport', () => ({ useTimelineViewport: rs.fn() }));

const thumbnail: TimelineThumbnail = {
  canvas: {} as HTMLCanvasElement,
  width: 200,
  height: 136,
};
const items = [{ img: 'first', ratio: 0 }];
let viewport = { visible: true, width: 600 };
let states: ReturnType<typeof useTimelineImages>[];
let root: ReturnType<typeof createRoot>;
let container: HTMLDivElement;

function Probe({ items }: { items: PositionedTimelineImage[] }) {
  const track = useRef<HTMLDivElement>(null);
  const prepared = useTimelineImages(items, track);
  states.push(prepared);
  return <div ref={track} aria-busy={!prepared.initialReady} />;
}

async function render(nextItems = items) {
  await act(async () => root.render(<Probe items={nextItems} />));
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  viewport = { visible: true, width: 600 };
  states = [];
  rs.mocked(useTimelineViewport).mockImplementation(() => viewport);
  rs.spyOn(timelineImageStore, 'load').mockResolvedValue(thumbnail);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  rs.restoreAllMocks();
});

describe('timeline preparation lifecycle', () => {
  it('keeps prepared frames through resize, zero width and viewport re-entry', async () => {
    await render();
    expect(states.at(-1)?.images.get('first')).toBe(thumbnail);
    states = [];

    for (const next of [
      { visible: true, width: 900 },
      { visible: false, width: 900 },
      { visible: false, width: 0 },
      { visible: true, width: 600 },
    ]) {
      viewport = next;
      await render();
    }

    expect(states.length).toBeGreaterThan(0);
    expect(states.every((state) => state.initialReady)).toBe(true);
    expect(
      states.every((state) => state.images.get('first') === thumbnail),
    ).toBe(true);
    expect(timelineImageStore.load).toHaveBeenCalledTimes(1);
  });

  it('resets for new data and ignores the previous data finishing after cancellation', async () => {
    let finishOld!: (value: TimelineThumbnail) => void;
    const oldLoad = new Promise<TimelineThumbnail>((resolve) => {
      finishOld = resolve;
    });
    rs.mocked(timelineImageStore.load).mockReturnValueOnce(oldLoad);
    await render();
    const signal = rs.mocked(timelineImageStore.load).mock.calls[0][2];
    expect(states.at(-1)?.initialReady).toBe(false);

    const replacement = [{ img: 'replacement', ratio: 0 }];
    states = [];
    await render(replacement);
    expect(signal.aborted).toBe(true);
    expect(states[0].initialReady).toBe(false);
    expect(states.at(-1)?.images.has('replacement')).toBe(true);
    await act(async () => finishOld(thumbnail));
    expect(states.at(-1)?.images.has('first')).toBe(false);

    await render([]);
    expect(states.at(-1)?.images.size).toBe(0);
  });

  it('keeps the initial group visible while resizing during background preparation', async () => {
    const many = Array.from({ length: 122 }, (_, index) => ({
      img: `image-${index}`,
      ratio: index / 121,
    }));
    let finishBackground!: (value: TimelineThumbnail) => void;
    const background = new Promise<TimelineThumbnail>((resolve) => {
      finishBackground = resolve;
    });
    const failure = new Error('unavailable');
    const log = rs.spyOn(console, 'error').mockImplementation(() => {});
    rs.mocked(timelineImageStore.load).mockImplementation((url) => {
      if (url === 'image-0') return Promise.reject(failure);
      if (url === 'image-1') return background;
      return Promise.resolve(thumbnail);
    });
    viewport = { visible: true, width: 20 };
    await render(many);
    expect(states.at(-1)?.initialReady).toBe(true);
    expect(states.at(-1)?.failures.get('image-0')).toBe(failure);
    expect(states.at(-1)?.images.has('image-121')).toBe(true);

    states = [];
    viewport = { visible: true, width: 600 };
    await render(many);
    expect(states.every((state) => state.initialReady)).toBe(true);
    await act(async () => finishBackground(thumbnail));
    expect(states.at(-1)?.images.size).toBe(121);
    expect(states.at(-1)?.failures.size).toBe(1);
    expect(states.every((state) => state.images.has('image-121'))).toBe(true);
    expect(
      rs
        .mocked(timelineImageStore.load)
        .mock.calls.filter(([url]) => url === 'image-0'),
    ).toHaveLength(1);
    expect(log).toHaveBeenCalled();
  });
});
