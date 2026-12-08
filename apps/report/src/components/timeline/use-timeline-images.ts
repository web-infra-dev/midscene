import { type RefObject, useEffect, useRef, useState } from 'react';
import { timelineImageStore } from './timeline-image-store';
import {
  type TimelineThumbnail,
  prepareTimelineImageGroups,
  selectTimelineImageGroups,
} from './timeline-images';
import { useTimelineViewport } from './use-timeline-viewport';

export interface PositionedTimelineImage {
  img: string;
  ratio: number;
}
const emptyImages = new Map<string, TimelineThumbnail>();
const emptyFailures = new Map<string, unknown>();

export function useTimelineImages(
  items: readonly PositionedTimelineImage[],
  trackRef: RefObject<HTMLElement>,
) {
  const { visible, width } = useTimelineViewport(trackRef, items.length > 0);
  const [prepared, setPrepared] = useState({
    items,
    images: emptyImages,
    failures: emptyFailures,
    initialReady: false,
  });
  const preparedRef = useRef(prepared);

  useEffect(() => {
    // Resizing or scrolling must not hide already prepared frames. Hiding them
    // changes the track's layout and can trigger another preparation cycle.
    if (preparedRef.current.items !== items) {
      preparedRef.current = {
        items,
        images: emptyImages,
        failures: emptyFailures,
        initialReady: false,
      };
      setPrepared(preparedRef.current);
    }
    if (!visible || !width || !items.length) return;
    const previous = preparedRef.current;
    const controller = new AbortController();
    const { signal } = controller;
    const groups = selectTimelineImageGroups(
      items.map((item) => ({ img: item.img, x: item.ratio * width })),
      20,
    );
    void prepareTimelineImageGroups(
      groups,
      (url) => {
        const image = previous.images.get(url);
        if (image) return Promise.resolve(image);
        if (previous.failures.has(url))
          return Promise.reject(previous.failures.get(url));
        return timelineImageStore.load(url, 136, signal);
      },
      signal,
      ({ images, failures, complete }) => {
        if (complete && failures.size)
          console.error('Failed to prepare timeline screenshots', [
            ...failures.values(),
          ]);
        preparedRef.current = {
          items,
          images: new Map([...previous.images, ...images]),
          failures: new Map([...previous.failures, ...failures]),
          initialReady: true,
        };
        setPrepared(preparedRef.current);
      },
    ).catch((error) => {
      if (!signal.aborted) console.error('Failed to prepare timeline', error);
    });
    return () => controller.abort();
  }, [items, visible, width]);

  return prepared.items === items
    ? prepared
    : {
        items,
        images: emptyImages,
        failures: emptyFailures,
        initialReady: false,
      };
}
