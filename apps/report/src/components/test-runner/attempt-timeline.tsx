import { PictureOutlined } from '@ant-design/icons';
import type { TestRunReportAttempt } from '@midscene/core';
import { DeferredImage } from '@midscene/visualizer';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { ThumbnailCanvas } from '../timeline/thumbnail-canvas';
import { TimelinePreparing } from '../timeline/timeline-preparing';
import { formatTimelineTime } from '../timeline/timeline-scale';
import { useTimelineImages } from '../timeline/use-timeline-images';
import type { RunnerPositionedVisualFrame } from './model';
import { StudioIcon } from './studio-primitives';

export type RunnerAttemptTimelineVariant = 'standalone' | 'detail' | 'overview';
export type RunnerTimelinePreviewPlacement = 'above' | 'below';

const useBrowserLayoutEffect =
  typeof window === 'undefined' ? useEffect : useLayoutEffect;

// Close captures form a stack, but every frame keeps an exposed hit target.
export function getFilmstripOverlap(
  previous: RunnerPositionedVisualFrame | undefined,
  current: RunnerPositionedVisualFrame,
): number {
  if (!previous || previous.stepId !== current.stepId) return 0;
  const distance = Math.max(0, current.offsetMs - previous.offsetMs);
  return Math.round(56 * Math.max(0, 1 - distance / 1000));
}

export function getFilmstripScrollLeft({
  scrollLeft,
  viewportWidth,
  frameLeft,
  frameWidth,
}: {
  scrollLeft: number;
  viewportWidth: number;
  frameLeft: number;
  frameWidth: number;
}): number {
  if (frameLeft < scrollLeft) return Math.max(0, frameLeft - 8);
  if (frameLeft + frameWidth > scrollLeft + viewportWidth)
    return Math.max(0, frameLeft + frameWidth - viewportWidth + 8);
  return scrollLeft;
}

export const resolveTimelinePreviewPlacement = ({
  availableAbove,
  availableBelow,
  previewHeight,
}: {
  availableAbove: number;
  availableBelow: number;
  previewHeight: number;
}): RunnerTimelinePreviewPlacement =>
  availableBelow < previewHeight && availableAbove > availableBelow
    ? 'above'
    : 'below';

export function RunnerAttemptTimeline({
  attempt,
  frames,
  selectedStepId,
  previewFrameKey,
  lockedFrameKey,
  variant = 'standalone',
  onPreview,
  onSelectFrame,
}: {
  attempt?: Pick<TestRunReportAttempt, 'startedAt' | 'endedAt' | 'durationMs'>;
  frames: readonly RunnerPositionedVisualFrame[];
  selectedStepId?: string;
  previewFrameKey?: string;
  lockedFrameKey?: string;
  variant?: RunnerAttemptTimelineVariant;
  onPreview(frameKey: string | undefined): void;
  onSelectFrame(frame: RunnerPositionedVisualFrame): void;
}): JSX.Element {
  const [playing, setPlaying] = useState(false);
  const [playIndex, setPlayIndex] = useState(0);
  const selection = useRef(onSelectFrame);
  selection.current = onSelectFrame;
  const expectedFrame = useRef<string>();
  const playbackScope = `${attempt?.startedAt}:${attempt?.endedAt}:${frames.map((item) => item.frame.key).join('|')}`;
  useEffect(() => {
    setPlaying(false);
    setPlayIndex(0);
    expectedFrame.current = undefined;
  }, [playbackScope]);
  useEffect(() => {
    if (playing && lockedFrameKey !== expectedFrame.current) setPlaying(false);
  }, [lockedFrameKey, playing]);
  useEffect(() => {
    if (!playing) return;
    const timer = window.setTimeout(() => {
      const next = playIndex + 1;
      if (next >= frames.length) {
        setPlaying(false);
        return;
      }
      expectedFrame.current = frames[next].frame.key;
      selection.current(frames[next]);
      setPlayIndex(next);
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [playing, playIndex, frames]);
  const togglePlayback = () => {
    if (playing) {
      setPlaying(false);
      return;
    }
    const current = frames.findIndex(
      (item) => item.frame.key === lockedFrameKey,
    );
    const start = current >= 0 && current < frames.length - 1 ? current : 0;
    expectedFrame.current = frames[start].frame.key;
    selection.current(frames[start]);
    setPlayIndex(start);
    setPlaying(true);
  };
  const trackRef = useRef<HTMLDivElement>(null);
  const frameButtons = useRef(new Map<string, HTMLButtonElement>());
  const revealFrame = useCallback((button: HTMLButtonElement) => {
    const track = trackRef.current;
    if (!track) return;
    const frameRect = button.getBoundingClientRect();
    const trackRect = track.getBoundingClientRect();
    const left = getFilmstripScrollLeft({
      scrollLeft: track.scrollLeft,
      viewportWidth: track.clientWidth,
      frameLeft: frameRect.left - trackRect.left + track.scrollLeft,
      frameWidth: frameRect.width,
    });
    if (left !== track.scrollLeft) {
      // Only scroll the strip; never move the surrounding step inspector.
      track.scrollTo({
        left,
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches
          ? 'auto'
          : 'smooth',
      });
    }
  }, []);
  const imageItems = useMemo(
    () =>
      frames.map((item) => ({
        img: item.frame.screenshot.base64,
        ratio: item.offsetPercent / 100,
      })),
    [frames],
  );
  const prepared = useTimelineImages(imageItems, trackRef);
  useBrowserLayoutEffect(() => {
    if (variant !== 'detail' || !prepared.initialReady) return;
    const selected = lockedFrameKey && frameButtons.current.get(lockedFrameKey);
    if (selected) revealFrame(selected);
  }, [variant, lockedFrameKey, prepared.initialReady, revealFrame]);
  const previewCalloutRef = useRef<HTMLElement>(null);
  const [previewPlacement, setPreviewPlacement] =
    useState<RunnerTimelinePreviewPlacement>('below');
  const measuredDurationMs = attempt
    ? Math.max(0, Date.parse(attempt.endedAt) - Date.parse(attempt.startedAt))
    : 0;
  const timelineDurationMs = Math.max(
    1,
    attempt?.durationMs ?? 0,
    measuredDurationMs,
    frames.at(-1)?.offsetMs ?? 0,
  );
  const isEmbedded = variant !== 'standalone';
  const tickRatios = isEmbedded
    ? [0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875]
    : [0, 0.25, 0.5, 0.75, 1];
  const ticks = tickRatios.map((ratio) => ratio * timelineDurationMs);
  const previewFrame = frames.find(
    (item) => item.frame.key === previewFrameKey,
  );

  useBrowserLayoutEffect(() => {
    const track = trackRef.current;
    const callout = previewCalloutRef.current;
    if (!previewFrame || !track || !callout) return;

    const scrollContainer = track.closest<HTMLElement>('.runner-main');
    const updatePlacement = () => {
      const trackRect = track.getBoundingClientRect();
      const calloutRect = callout.getBoundingClientRect();
      const boundaryRect = scrollContainer?.getBoundingClientRect();
      const boundaryTop = Math.max(0, boundaryRect?.top ?? 0);
      const boundaryBottom = Math.min(
        window.innerHeight,
        boundaryRect?.bottom ?? window.innerHeight,
      );
      setPreviewPlacement(
        resolveTimelinePreviewPlacement({
          availableAbove: trackRect.top - boundaryTop - 8,
          availableBelow: boundaryBottom - trackRect.bottom - 8,
          previewHeight: calloutRect.height,
        }),
      );
    };

    updatePlacement();
    window.addEventListener('resize', updatePlacement);
    scrollContainer?.addEventListener('scroll', updatePlacement, {
      passive: true,
    });
    return () => {
      window.removeEventListener('resize', updatePlacement);
      scrollContainer?.removeEventListener('scroll', updatePlacement);
    };
  }, [previewFrameKey, previewFrame]);

  const displayedFrame = playing ? frames[playIndex] : previewFrame;
  if (variant === 'detail') {
    return (
      <section
        className="runner-filmstrip"
        aria-label="Execution visual timeline"
      >
        <div className="runner-filmstrip-controls">
          <button
            type="button"
            disabled={!frames.length || !prepared.initialReady}
            aria-label={playing ? 'Pause playback' : 'Play all screenshots'}
            onClick={togglePlayback}
          >
            <StudioIcon name={playing ? 'pause' : 'play'} />
          </button>
          <span>
            {playing
              ? `${playIndex + 1} / ${frames.length}`
              : `${frames.length} frames`}
          </span>
        </div>
        <div
          className="runner-filmstrip-track"
          ref={trackRef}
          aria-busy={!prepared.initialReady}
        >
          {!prepared.initialReady && frames.length ? (
            <TimelinePreparing />
          ) : null}
          {frames.map((item, index) => {
            const thumbnail = prepared.images.get(item.frame.screenshot.base64);
            const selected = item.frame.key === lockedFrameKey;
            const newStep =
              index === 0 || frames[index - 1].stepId !== item.stepId;
            return (
              <button
                type="button"
                key={item.frame.key}
                ref={(button) => {
                  if (button) frameButtons.current.set(item.frame.key, button);
                  else frameButtons.current.delete(item.frame.key);
                }}
                className={`runner-filmstrip-frame${selected ? ' is-selected' : ''}${newStep ? ' is-group-start' : ''}`}
                style={{
                  marginInlineStart: newStep
                    ? undefined
                    : -getFilmstripOverlap(frames[index - 1], item),
                }}
                aria-label={`${item.frame.label} at ${formatTimelineTime(item.offsetMs)}`}
                aria-pressed={selected}
                hidden={!prepared.initialReady}
                title={item.frame.label}
                onMouseEnter={() => {
                  if (!playing) onPreview(item.frame.key);
                }}
                onMouseLeave={() => {
                  if (!playing) onPreview(undefined);
                }}
                onFocus={(event) => {
                  revealFrame(event.currentTarget);
                  if (!playing) onPreview(item.frame.key);
                }}
                onBlur={() => {
                  if (!playing) onPreview(undefined);
                }}
                onClick={() => {
                  setPlaying(false);
                  onSelectFrame(item);
                }}
              >
                <span>
                  {item.frame.label} · +{formatTimelineTime(item.offsetMs)}
                </span>
                {thumbnail ? (
                  <ThumbnailCanvas
                    thumbnail={thumbnail}
                    label={item.frame.label}
                  />
                ) : (
                  <span className="runner-filmstrip-unavailable">
                    Screenshot unavailable
                  </span>
                )}
              </button>
            );
          })}
          {!frames.length ? (
            <span>No visual evidence was captured in this Attempt.</span>
          ) : null}
        </div>
        {displayedFrame ? (
          <div
            className="runner-filmstrip-player"
            aria-label="Screenshot playback"
          >
            <DeferredImage
              src={displayedFrame.frame.screenshot.base64}
              alt={displayedFrame.frame.label}
              keepPreviousOnLoad
            />
            <span>
              {displayedFrame.frame.label} · +
              {formatTimelineTime(displayedFrame.offsetMs)}
            </span>
          </div>
        ) : null}
      </section>
    );
  }

  return (
    <section
      className={`runner-detail-timeline-card is-${variant}`}
      aria-label="Execution visual timeline"
    >
      {!isEmbedded ? (
        <div className="runner-detail-timeline-toolbar">
          <span>
            <PictureOutlined />
            <strong>Visual timeline</strong>
            <small>Hover to preview</small>
          </span>
          <span>
            <small>{frames.length} captured frames</small>
          </span>
        </div>
      ) : null}
      {frames.length ? (
        <div
          ref={trackRef}
          className="runner-detail-timeline-track"
          aria-busy={!prepared.initialReady}
          onMouseLeave={() => onPreview(undefined)}
        >
          <div className="runner-detail-timeline-axis" aria-hidden="true">
            {ticks.map((tick, index) => (
              <span
                key={`${tick}-${index}`}
                style={{ left: `${tickRatios[index] * 100}%` }}
              >
                {formatTimelineTime(tick)}
              </span>
            ))}
          </div>
          <div className="runner-detail-timeline-lane">
            {!prepared.initialReady ? <TimelinePreparing /> : null}
            {ticks.map((tick, index) => (
              <i
                key={`${tick}-${index}`}
                style={{ left: `${tickRatios[index] * 100}%` }}
              />
            ))}
            {frames.map((item, index) => {
              const isPreview = item.frame.key === previewFrameKey;
              const isSelected = item.stepId
                ? item.stepId === selectedStepId
                : item.frame.key === lockedFrameKey;
              const thumbnail = prepared.images.get(
                item.frame.screenshot.base64,
              );
              const failed = prepared.failures.has(
                item.frame.screenshot.base64,
              );
              return (
                <button
                  type="button"
                  aria-label={`${item.frame.label} at ${formatTimelineTime(
                    item.offsetMs,
                  )}`}
                  aria-pressed={isSelected}
                  hidden={!prepared.initialReady || (!thumbnail && !failed)}
                  className={`runner-detail-timeline-frame ${
                    isSelected ? 'is-selected' : ''
                  } ${isPreview ? 'is-preview' : ''}`}
                  key={`${item.frame.key}-${index}`}
                  style={{
                    left: `clamp(var(--runner-timeline-frame-half-width), ${Math.max(
                      0,
                      Math.min(100, item.offsetPercent),
                    )}%, calc(100% - var(--runner-timeline-frame-half-width)))`,
                    zIndex: index + 2,
                  }}
                  onBlur={() => onPreview(undefined)}
                  onClick={() => onSelectFrame(item)}
                  onFocus={() => onPreview(item.frame.key)}
                  onMouseEnter={() => onPreview(item.frame.key)}
                >
                  {thumbnail ? (
                    <ThumbnailCanvas
                      thumbnail={thumbnail}
                      label={item.frame.label || 'Captured application state'}
                    />
                  ) : (
                    <div
                      className="runner-timeline-unavailable"
                      role="img"
                      aria-label="Screenshot unavailable"
                    >
                      <PictureOutlined />
                    </div>
                  )}
                  <span>{index + 1}</span>
                </button>
              );
            })}
            {previewFrame ? (
              <figure
                ref={previewCalloutRef}
                className={`runner-detail-timeline-preview-callout is-${previewPlacement}`}
                style={{
                  left: `clamp(228px, ${Math.max(
                    5,
                    Math.min(95, previewFrame.offsetPercent),
                  )}%, calc(100% - 228px))`,
                }}
              >
                <DeferredImage
                  alt={`Preview of ${
                    previewFrame.frame.label || 'captured application state'
                  }`}
                  src={previewFrame.frame.screenshot.base64}
                  keepPreviousOnLoad
                />
                <figcaption>
                  <strong>{previewFrame.frame.label}</strong>
                  <small>{formatTimelineTime(previewFrame.offsetMs)}</small>
                </figcaption>
              </figure>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="runner-detail-no-visual">
          <PictureOutlined />
          <span>
            {variant === 'overview'
              ? 'No visual evidence for this attempt'
              : 'No visual evidence was captured in this Attempt. The execution steps and runtime data are still available below.'}
          </span>
        </div>
      )}
    </section>
  );
}
