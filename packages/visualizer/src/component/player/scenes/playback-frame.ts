import { type PlaybackCursor, deriveFrameState } from './derive-frame-state';
import type { FrameMap } from './frame-calculator';

/** One reader per immutable timeline. Independent players never share state. */
export function createPlaybackFrameReader(frameMap: FrameMap) {
  const cursor: PlaybackCursor = {};
  return (frame: number) =>
    deriveFrameState(
      frameMap.scriptFrames,
      frame,
      frameMap.imageWidth,
      frameMap.imageHeight,
      frameMap.fps,
      cursor,
    );
}
