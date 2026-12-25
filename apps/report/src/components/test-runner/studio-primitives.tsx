import type { SVGProps } from 'react';

const paths = {
  check: 'M4.2 8.4l2.4 2.4 5-5.2',
  close: 'M5.2 5.2l5.6 5.6m0-5.6l-5.6 5.6',
  retry: 'M11.6 6.6A4 4 0 1 0 12 9.2M12 3.8v2.9H9.1',
  dash: 'M5 8h6',
  down: 'M4 6l4 4 4-4',
  up: 'M4 10l4-4 4 4',
  panel:
    'M3.5 2.5h9a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 12V4a1.5 1.5 0 0 1 1.5-1.5M6 2.5v11',
  table:
    'M3.5 2.5h9a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 12V4a1.5 1.5 0 0 1 1.5-1.5M2 6h12M2 9.5h12M6 6v7.5',
  list: 'M2.5 4h11M2.5 8h11M2.5 12h11',
  film: 'M3 3h10a1.5 1.5 0 0 1 1.5 1.5v7A1.5 1.5 0 0 1 13 13H3a1.5 1.5 0 0 1-1.5-1.5v-7A1.5 1.5 0 0 1 3 3M5 3v10M11 3v10M1.5 6.3H5M1.5 9.7H5M11 6.3h3.5M11 9.7h3.5',
  play: 'M5 3l8 5-8 5z',
  pause: 'M5 3v10M11 3v10',
  chevron: 'M6 4l4 4-4 4',
  sun: 'M8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1 1M11.6 11.6l1 1M3.4 12.6l1-1M11.6 4.4l1-1',
  moon: 'M13.5 9.5A5.5 5.5 0 0 1 6.5 2.5a5.5 5.5 0 1 0 7 7z',
  collapse: 'M5 2.5L8 5.5l3-3M5 13.5L8 10.5l3 3',
  expand: 'M5 5.5L8 2.5l3 3M5 10.5L8 13.5l3-3',
  copy: 'M6.7 5.5h5.6a1.2 1.2 0 0 1 1.2 1.2v5.6a1.2 1.2 0 0 1-1.2 1.2H6.7a1.2 1.2 0 0 1-1.2-1.2V6.7a1.2 1.2 0 0 1 1.2-1.2M3.7 10.5h-.2a1 1 0 0 1-1-1V3.7a1.2 1.2 0 0 1 1.2-1.2h5.8a1 1 0 0 1 1 1v.2',
} as const;

export function StudioIcon({
  name,
  ...props
}: SVGProps<SVGSVGElement> & { name: keyof typeof paths }) {
  const strokeWidth =
    name === 'check' || name === 'close' || name === 'dash'
      ? 1.9
      : name === 'retry'
        ? 1.7
        : name === 'chevron'
          ? 1.6
          : 1.5;
  return (
    <svg
      viewBox="0 0 16 16"
      width="16"
      height="16"
      aria-hidden="true"
      {...props}
    >
      {name === 'sun' ? (
        <circle
          cx="8"
          cy="8"
          r="3"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
        />
      ) : null}
      <path
        d={paths[name]}
        fill="none"
        stroke="currentColor"
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function DisclosureChevron() {
  return (
    <span className="runner-disclosure-chevron" aria-hidden="true">
      <StudioIcon name="chevron" />
    </span>
  );
}

const PASS_RING_RADIUS = 9;
const PASS_RING_CIRCUMFERENCE = 2 * Math.PI * PASS_RING_RADIUS;

export function PassRing({
  passed,
  failed,
  notRun,
}: { passed: number; failed: number; notRun: number }) {
  const total = passed + failed + notRun;
  const segments =
    total > 0
      ? [
          { key: 'failed', value: failed, color: 'var(--runner-danger)' },
          { key: 'not-run', value: notRun, color: 'var(--runner-subtle)' },
          { key: 'passed', value: passed, color: 'var(--runner-success)' },
        ].filter((segment) => segment.value > 0)
      : [];

  let offset = 0;

  return (
    <span
      className="runner-pass-ring"
      role="img"
      aria-label={`${passed}/${total} passed, ${failed} failed, ${notRun} not run`}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <circle
          cx="12"
          cy="12"
          r={PASS_RING_RADIUS}
          fill="none"
          stroke={total === 0 ? 'var(--runner-subtle)' : 'var(--runner-border)'}
          strokeWidth="3.2"
        />
        {segments.map((segment) => {
          const length = (segment.value / total) * PASS_RING_CIRCUMFERENCE;
          const dashOffset = -offset;
          offset += length;
          return (
            <circle
              key={segment.key}
              data-segment={segment.key}
              cx="12"
              cy="12"
              r={PASS_RING_RADIUS}
              fill="none"
              stroke={segment.color}
              strokeWidth="3.2"
              strokeDasharray={`${length.toFixed(2)} ${PASS_RING_CIRCUMFERENCE.toFixed(2)}`}
              strokeDashoffset={dashOffset.toFixed(2)}
              transform="rotate(-90 12 12)"
            />
          );
        })}
      </svg>
    </span>
  );
}
