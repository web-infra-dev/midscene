import type React from 'react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type {
  ReplayViewerBox,
  ReplayViewerPoint,
  ReplayViewerStep,
} from '../types';
import {
  ArrowRightIcon,
  CloseIcon,
  CopyIcon,
  InfoIcon,
  RotateCcwIcon,
} from './icons';

export type InspectPhase = 'compare' | 'before' | 'after';
/**
 * 3-frame nonlinear animation:
 * - point:  Frame 1 — click dot lands at locate
 * - evolve: Frame 2 — dot evolves nonlinearly into Echo query + reference boxes
 * - result: Frame 3 — whole frame crossfades smoothly into after result
 */
export type StageBeat = 'point' | 'evolve' | 'result';

export interface InspectState {
  step: ReplayViewerStep;
  phase: InspectPhase;
}

function YamlSourceLine({ line }: { line: string }) {
  const trimmed = line.trimStart();
  if (trimmed.startsWith('#')) {
    return <span className="pb-tok-comment">{line}</span>;
  }

  const bulletKeyMatch = line.match(/^(\s*)(-\s+)([^:#]+)(:)(.*)$/);
  if (bulletKeyMatch) {
    const [, indent, bullet, key, colon, rest] = bulletKeyMatch;
    return (
      <>
        {indent}
        <span className="pb-tok-bullet">{bullet}</span>
        <span className="pb-tok-key">
          {key}
          {colon}
        </span>
        <span className="pb-tok-val">{rest}</span>
      </>
    );
  }

  const keyMatch = line.match(/^(\s*)([^:#-\s][^:#]*)(:)(.*)$/);
  if (keyMatch) {
    const [, indent, key, colon, rest] = keyMatch;
    return (
      <>
        {indent}
        <span className="pb-tok-key">
          {key}
          {colon}
        </span>
        <span className="pb-tok-val">{rest}</span>
      </>
    );
  }

  const listItemMatch = line.match(/^(\s*)(-\s+)(.*)$/);
  if (listItemMatch) {
    const [, indent, bullet, val] = listItemMatch;
    return (
      <>
        {indent}
        <span className="pb-tok-bullet">{bullet}</span>
        <span className="pb-tok-val">{val}</span>
      </>
    );
  }

  return <>{line || ' '}</>;
}

export function YamlSourceBlock({ lines }: { lines: string[] }) {
  return (
    <pre className="pb-md-pre">
      {lines.map((line, idx) => (
        <span key={idx}>
          <YamlSourceLine line={line} />
          {idx < lines.length - 1 ? '\n' : null}
        </span>
      ))}
    </pre>
  );
}

interface CalloutGeometry {
  placeBelow: boolean;
  alignRight: boolean;
  frameRadius: string;
  tagRadius: string;
}

const MAX_CALLOUT_RADIUS = 3;

function computeCalloutGeometry(
  placeBelow: boolean,
  alignRight: boolean,
  boxWidth: number,
  boxHeight: number,
  tagWidth: number,
): CalloutGeometry {
  const frameOuter =
    boxWidth > 0 && boxHeight > 0
      ? Math.min(
          MAX_CALLOUT_RADIUS,
          Math.max(2, Math.floor(Math.min(boxWidth, boxHeight) / 2)),
        )
      : MAX_CALLOUT_RADIUS;
  const overhang = tagWidth - boxWidth;
  const tagFreeCorner =
    overhang > 1.5
      ? Math.min(MAX_CALLOUT_RADIUS, Math.floor(overhang - 0.5))
      : 0;
  const boxFreeCorner =
    overhang < -1.5 ? Math.min(frameOuter, Math.floor(-overhang - 0.5)) : 0;

  if (!placeBelow && !alignRight) {
    return {
      placeBelow,
      alignRight,
      frameRadius: `0px ${boxFreeCorner}px ${frameOuter}px ${frameOuter}px`,
      tagRadius: `${MAX_CALLOUT_RADIUS}px ${MAX_CALLOUT_RADIUS}px ${tagFreeCorner}px 0px`,
    };
  }
  if (placeBelow && !alignRight) {
    return {
      placeBelow,
      alignRight,
      frameRadius: `${frameOuter}px ${frameOuter}px ${boxFreeCorner}px 0px`,
      tagRadius: `0px ${tagFreeCorner}px ${MAX_CALLOUT_RADIUS}px ${MAX_CALLOUT_RADIUS}px`,
    };
  }
  if (!placeBelow && alignRight) {
    return {
      placeBelow,
      alignRight,
      frameRadius: `${boxFreeCorner}px 0px ${frameOuter}px ${frameOuter}px`,
      tagRadius: `${MAX_CALLOUT_RADIUS}px ${MAX_CALLOUT_RADIUS}px 0px ${tagFreeCorner}px`,
    };
  }
  return {
    placeBelow,
    alignRight,
    frameRadius: `${frameOuter}px ${frameOuter}px 0px ${boxFreeCorner}px`,
    tagRadius: `${tagFreeCorner}px 0px ${MAX_CALLOUT_RADIUS}px ${MAX_CALLOUT_RADIUS}px`,
  };
}

export function BoxOverlay({
  rect,
  kind,
  originStyle,
}: {
  rect: ReplayViewerBox;
  kind: 'query' | 'reference';
  originStyle?: string;
}) {
  const calloutRef = useRef<HTMLSpanElement | null>(null);
  const tagRef = useRef<HTMLSpanElement | null>(null);
  const preferBelow = Boolean(rect.nearTop);

  const [geo, setGeo] = useState<CalloutGeometry>(() =>
    computeCalloutGeometry(
      preferBelow,
      false,
      rect.width < 12 ? 32 : 120,
      24,
      48,
    ),
  );

  useLayoutEffect(() => {
    const calloutEl = calloutRef.current;
    const tagEl = tagRef.current;
    if (!calloutEl || !tagEl) return;

    const parentEl = calloutEl.offsetParent as HTMLElement | null;

    const update = () => {
      const boxRect = calloutEl.getBoundingClientRect();
      const tagRect = tagEl.getBoundingClientRect();
      const boxW = boxRect.width;
      const boxH = boxRect.height;
      const tagW = tagRect.width;
      const tagH = tagRect.height;
      const parentRect = parentEl ? parentEl.getBoundingClientRect() : null;
      const parentW = parentRect ? parentRect.width : 0;
      const parentH = parentRect ? parentRect.height : 0;
      const relLeft = parentRect
        ? boxRect.left - parentRect.left
        : calloutEl.offsetLeft;
      const relTop = parentRect
        ? boxRect.top - parentRect.top
        : calloutEl.offsetTop;

      const wouldOverflowRight = parentW > 0 && relLeft + tagW > parentW - 2;
      const canAlignRight = relLeft + boxW - tagW >= 2;
      const alignRight = wouldOverflowRight && canAlignRight;

      let placeBelow = preferBelow;
      if (parentH > 0) {
        const canFitAbove = relTop >= tagH + 1;
        const canFitBelow = relTop + boxH + tagH <= parentH - 1;
        if (!placeBelow && !canFitAbove && canFitBelow) {
          placeBelow = true;
        } else if (placeBelow && !canFitBelow && canFitAbove) {
          placeBelow = false;
        }
      }

      const next = computeCalloutGeometry(
        placeBelow,
        alignRight,
        boxW,
        boxH,
        tagW,
      );
      setGeo((prev) =>
        prev.placeBelow === next.placeBelow &&
        prev.alignRight === next.alignRight &&
        prev.frameRadius === next.frameRadius &&
        prev.tagRadius === next.tagRadius
          ? prev
          : next,
      );
    };

    update();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(update);
    ro.observe(calloutEl);
    ro.observe(tagEl);
    if (parentEl) ro.observe(parentEl);
    return () => ro.disconnect();
  }, [preferBelow, rect.label, rect.left, rect.top, rect.width, rect.height]);

  const calloutClass = [
    'pb-callout',
    kind === 'reference' ? 'is-reference' : 'is-query',
    geo.placeBelow ? 'is-near-top' : '',
    geo.alignRight ? 'is-align-right' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <span
      ref={calloutRef}
      className={calloutClass}
      style={{
        left: `${rect.left}%`,
        top: `${rect.top}%`,
        width: `${rect.width}%`,
        height: `${rect.height}%`,
        ...(originStyle ? { transformOrigin: originStyle } : {}),
      }}
    >
      <span
        className="pb-box-frame"
        aria-hidden="true"
        style={
          rect.label
            ? { borderRadius: geo.frameRadius }
            : { borderRadius: `${MAX_CALLOUT_RADIUS}px` }
        }
      />
      {rect.label && (
        <span
          ref={tagRef}
          className="pb-box-tag"
          style={{ borderRadius: geo.tagRadius }}
        >
          {rect.label}
        </span>
      )}
    </span>
  );
}

function EchoConnectorLines({ step }: { step: ReplayViewerStep }) {
  if (!step.echo || step.echo.references.length === 0) return null;
  const q = step.echo.queryBox;
  const qx = q.left + q.width / 2;
  const qy = q.top + q.height / 2;

  return (
    <svg
      className="pb-echo-lines"
      viewBox="0 0 100 100"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <defs>
        {step.echo.references.map((ref, idx) => {
          const rx = ref.box.left + ref.box.width / 2;
          const ry = ref.box.top + ref.box.height / 2;
          return (
            <linearGradient
              key={idx}
              id={`pb-echo-grad-${step.index}-${idx}`}
              gradientUnits="userSpaceOnUse"
              x1={rx}
              y1={ry}
              x2={qx}
              y2={qy}
            >
              <stop offset="0%" stopColor="var(--pb-ref)" />
              <stop offset="100%" stopColor="var(--pb-query)" />
            </linearGradient>
          );
        })}
      </defs>
      {step.echo.references.map((ref, idx) => {
        const rx = ref.box.left + ref.box.width / 2;
        const ry = ref.box.top + ref.box.height / 2;
        const mx = (rx + qx) / 2;
        const my = (ry + qy) / 2;
        const dx = qx - rx;
        const dy = qy - ry;
        const dist = Math.hypot(dx, dy);
        // Gentle subtle arc so the dashed line reads gracefully even on same-row elements
        const lift = Math.min(4.5, dist * 0.14);
        const cx = mx;
        const cy = my - lift;
        return (
          <path
            key={idx}
            d={`M ${rx} ${ry} Q ${cx} ${cy} ${qx} ${qy}`}
            stroke={`url(#pb-echo-grad-${step.index}-${idx})`}
            vectorEffect="non-scaling-stroke"
          />
        );
      })}
    </svg>
  );
}

function computeQueryOrigin(step: ReplayViewerStep): string | undefined {
  if (!step.echo || !step.locatePoint) return undefined;
  const q = step.echo.queryBox;
  if (q.width <= 0 || q.height <= 0) return undefined;
  const ox = Math.min(
    100,
    Math.max(0, ((step.locatePoint.left - q.left) / q.width) * 100),
  );
  const oy = Math.min(
    100,
    Math.max(0, ((step.locatePoint.top - q.top) / q.height) * 100),
  );
  return `${ox.toFixed(1)}% ${oy.toFixed(1)}%`;
}

function PointMarker({
  point,
  secondary = false,
}: {
  point: ReplayViewerPoint;
  secondary?: boolean;
}) {
  return (
    <span
      className={`pb-point-marker${secondary ? ' is-secondary' : ''}`}
      style={{ left: `${point.left}%`, top: `${point.top}%` }}
      aria-hidden="true"
    />
  );
}

function BeforeOverlays({
  step,
  showEcho,
}: {
  step: ReplayViewerStep;
  showEcho: boolean;
}) {
  return (
    <>
      {showEcho && <EchoConnectorLines step={step} />}
      {showEcho &&
        step.echo?.references.map((ref, idx) => (
          <BoxOverlay key={`ref-${idx}`} rect={ref.box} kind="reference" />
        ))}
      {showEcho && step.echo && (
        <BoxOverlay rect={step.echo.queryBox} kind="query" />
      )}
      {step.locatePoint && <PointMarker point={step.locatePoint} />}
      {step.extraPoints?.map((pt, idx) => (
        <PointMarker key={`pt-${idx}`} point={pt} secondary />
      ))}
    </>
  );
}

function formatExtraParamValue(val: unknown): string {
  if (typeof val === 'string') return val;
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  return JSON.stringify(val);
}

export function StepDetailsPanel({ step }: { step: ReplayViewerStep }) {
  const extraParams = Object.entries(step.param ?? {}).filter(
    ([key, val]) =>
      val !== undefined &&
      key !== 'locate' &&
      key !== 'startLocate' &&
      key !== 'endLocate' &&
      key !== 'value',
  );
  const inputValue =
    step.param && typeof step.param.value === 'string'
      ? step.param.value
      : undefined;

  return (
    <div className="pb-step-details" aria-label="Step details">
      <section className="pb-detail-group">
        <div className="pb-detail-group-title">Action</div>
        <dl className="pb-detail-dl">
          <dt>action</dt>
          <dd>
            <span className="pb-detail-tag is-action">{step.action}</span>
          </dd>

          {inputValue !== undefined && (
            <>
              <dt>value</dt>
              <dd className="pb-detail-mono">{JSON.stringify(inputValue)}</dd>
            </>
          )}

          {step.locatePoint && (
            <>
              <dt>locate</dt>
              <dd className="pb-detail-mono">
                [{step.locatePoint.x}, {step.locatePoint.y}]
              </dd>
            </>
          )}

          {step.extraPoints && step.extraPoints.length > 0 && (
            <>
              <dt>endLocate</dt>
              <dd className="pb-detail-mono">
                {step.extraPoints.map((pt) => `[${pt.x}, ${pt.y}]`).join(', ')}
              </dd>
            </>
          )}

          {extraParams.map(([key, val]) => (
            <div key={key} style={{ display: 'contents' }}>
              <dt>{key}</dt>
              <dd className="pb-detail-mono">{formatExtraParamValue(val)}</dd>
            </div>
          ))}

          <dt>frames</dt>
          <dd className="pb-detail-mono">
            {step.beforeFrame.relativePath} → {step.afterFrame.relativePath}{' '}
            <span className="pb-detail-muted">
              ({step.beforeFrame.width}×{step.beforeFrame.height})
            </span>
          </dd>
        </dl>
      </section>

      {step.echo && (
        <section className="pb-detail-group">
          <div className="pb-detail-group-title">Echo</div>
          <dl className="pb-detail-dl">
            <dt>query.control_type</dt>
            <dd>
              <span className="pb-detail-tag is-query">
                {step.echo.controlType}
              </span>
            </dd>

            {step.echo.desc && (
              <>
                <dt>desc</dt>
                <dd>{step.echo.desc}</dd>
              </>
            )}

            <dt>query.bbox</dt>
            <dd className="pb-detail-mono">
              x: {step.echo.queryBox.pixelBbox.x}, y:{' '}
              {step.echo.queryBox.pixelBbox.y}, width:{' '}
              {step.echo.queryBox.pixelBbox.width}, height:{' '}
              {step.echo.queryBox.pixelBbox.height}
            </dd>

            {step.echo.references.length > 0 && (
              <>
                <dt>references</dt>
                <dd>
                  <div className="pb-detail-ref-list">
                    {step.echo.references.map((ref, idx) => (
                      <div key={idx} className="pb-detail-ref-row">
                        <span className="pb-detail-tag is-ref">
                          {ref.controlType}
                        </span>
                        {ref.targetIs.map((rel) => (
                          <span key={rel} className="pb-detail-tag is-action">
                            {rel}
                          </span>
                        ))}
                        <span className="pb-detail-mono pb-detail-muted">
                          x: {ref.box.pixelBbox.x}, y: {ref.box.pixelBbox.y},
                          width: {ref.box.pixelBbox.width}, height:{' '}
                          {ref.box.pixelBbox.height}
                        </span>
                      </div>
                    ))}
                  </div>
                </dd>
              </>
            )}
          </dl>
        </section>
      )}
    </div>
  );
}

export function StepNarrativeHeading({ step }: { step: ReplayViewerStep }) {
  return (
    <h2 className="pb-chapter-title">
      <span className="pb-chapter-verb">{step.verbLabel}</span>
      {step.actionDetail && (
        <span className="pb-chapter-value">{step.actionDetail}</span>
      )}
      <span>{step.targetLabel}</span>
    </h2>
  );
}

/**
 * Self-contained chapter for "演示" mode:
 * Auto-plays its 3-frame nonlinear animation when scrolled into view,
 * or whenever triggered by the elevator TOC / refresh button.
 */
export function AnimatedStepChapter({
  step,
  isCurrent,
  showEcho,
  triggerToken,
  onInspect,
}: {
  step: ReplayViewerStep;
  isCurrent: boolean;
  showEcho: boolean;
  triggerToken: number;
  onInspect: () => void;
}) {
  const sectionRef = useRef<HTMLElement | null>(null);
  const [beat, setBeat] = useState<StageBeat>('point');
  const [playNonce, setPlayNonce] = useState<number>(0);
  const [autoRunning, setAutoRunning] = useState<boolean>(false);
  const [showDetails, setShowDetails] = useState<boolean>(false);
  const hasPlayedOnceRef = useRef<boolean>(false);
  const lastHoverReplayRef = useRef<number>(0);

  const hasEchoBoxes = Boolean(showEcho && step.echo);
  const queryOrigin = computeQueryOrigin(step);
  const aspectRatio = `${step.beforeFrame.width} / ${step.beforeFrame.height}`;
  const frames: Array<{ id: StageBeat; label: string }> = hasEchoBoxes
    ? [
        { id: 'point', label: 'Frame 1 · Point' },
        { id: 'evolve', label: 'Frame 2 · Echo' },
        { id: 'result', label: 'Frame 3 · Result' },
      ]
    : [
        { id: 'point', label: 'Before' },
        { id: 'result', label: 'After' },
      ];
  const activeFrameIdx = Math.max(
    0,
    frames.findIndex((f) => f.id === beat),
  );

  // Trigger automatically only once the screenshot is mostly inside the viewport
  useEffect(() => {
    const el = sectionRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setAutoRunning(true);
      setPlayNonce((n) => n + 1);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting && !hasPlayedOnceRef.current) {
            hasPlayedOnceRef.current = true;
            setAutoRunning(true);
            setPlayNonce((n) => n + 1);
          }
        }
      },
      { threshold: 0.72, rootMargin: '-56px 0px -8% 0px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Re-trigger when user clicks this step in the elevator TOC
  useEffect(() => {
    if (triggerToken > 0) {
      hasPlayedOnceRef.current = true;
      setAutoRunning(true);
      setPlayNonce((n) => n + 1);
    }
  }, [triggerToken]);

  // Run the 3-frame nonlinear timeline
  useEffect(() => {
    if (!autoRunning || playNonce === 0) return;

    setBeat('point');
    const timers: number[] = [];
    if (hasEchoBoxes) {
      timers.push(window.setTimeout(() => setBeat('evolve'), 520));
      timers.push(window.setTimeout(() => setBeat('result'), 1560));
    } else {
      timers.push(window.setTimeout(() => setBeat('result'), 780));
    }
    return () => {
      for (const t of timers) {
        window.clearTimeout(t);
      }
    };
  }, [autoRunning, playNonce, hasEchoBoxes]);

  const handleReplay = () => {
    hasPlayedOnceRef.current = true;
    lastHoverReplayRef.current = Date.now();
    setAutoRunning(true);
    setPlayNonce((n) => n + 1);
  };

  const handleFigureMouseEnter = () => {
    const now = Date.now();
    if (beat === 'result' && now - lastHoverReplayRef.current > 1800) {
      lastHoverReplayRef.current = now;
      hasPlayedOnceRef.current = true;
      setAutoRunning(true);
      setPlayNonce((n) => n + 1);
    }
  };

  const handleSelectFrame = (targetBeat: StageBeat) => {
    setAutoRunning(false);
    setBeat(targetBeat);
  };

  return (
    <article
      ref={sectionRef}
      id={`step-${step.index}`}
      data-step-anchor={step.index}
      className={`pb-chapter${isCurrent ? ' is-current' : ''}`}
    >
      <div className="pb-chapter-head">
        <div className="pb-chapter-title-wrap">
          <span className="pb-chapter-num">
            {String(step.index).padStart(2, '0')}
          </span>
          <StepNarrativeHeading step={step} />
        </div>

        <div className="pb-frame-stepper">
          <button
            type="button"
            className={`pb-info-btn${showDetails ? ' is-open' : ''}`}
            aria-label="Inspect step and Echo details"
            aria-expanded={showDetails}
            title="Step & Echo details"
            onClick={() => setShowDetails((prev) => !prev)}
          >
            <InfoIcon size={14.5} strokeWidth={1.8} />
          </button>

          <fieldset
            className="pb-frame-dots"
            aria-label="Switch animation frame"
          >
            {frames.map((frame, idx) => (
              <button
                key={frame.id}
                type="button"
                className={`pb-frame-dot-btn${idx === activeFrameIdx ? ' is-active' : idx < activeFrameIdx ? ' is-done' : ''}`}
                aria-label={frame.label}
                aria-pressed={idx === activeFrameIdx}
                title={frame.label}
                onClick={() => handleSelectFrame(frame.id)}
              >
                <span className="pb-frame-dot" aria-hidden="true" />
              </button>
            ))}
          </fieldset>
        </div>
      </div>

      <div className="pb-stage-figure" onMouseEnter={handleFigureMouseEnter}>
        <button
          type="button"
          key={playNonce}
          className={`pb-stage-canvas is-${beat}${hasEchoBoxes ? ' has-echo-boxes' : ''}`}
          style={{ aspectRatio }}
          aria-label={`Inspect step ${step.index}`}
          onClick={onInspect}
        >
          <img
            className="pb-stage-img is-before"
            src={step.beforeFrame.url}
            alt={`Step ${step.index} before: ${step.title}`}
            loading="lazy"
          />
          <img
            className="pb-stage-img is-after"
            src={step.afterFrame.url}
            alt={`Step ${step.index} after: ${step.title}`}
            loading="lazy"
          />

          <div className="pb-stage-overlay-layer">
            {step.locatePoint && (
              <span
                className="pb-stage-point-wrap"
                style={{
                  left: `${step.locatePoint.left}%`,
                  top: `${step.locatePoint.top}%`,
                }}
              >
                <span className="pb-stage-dot-ripple" />
                <span className="pb-stage-dot" />
              </span>
            )}
            {step.extraPoints?.map((pt, idx) => (
              <PointMarker key={`pt-${idx}`} point={pt} secondary />
            ))}

            {hasEchoBoxes && step.echo && (
              <div className="pb-stage-echo-layer">
                <EchoConnectorLines step={step} />
                {step.echo.references.map((ref, idx) => (
                  <BoxOverlay
                    key={`ref-${idx}`}
                    rect={ref.box}
                    kind="reference"
                  />
                ))}
                <BoxOverlay
                  rect={step.echo.queryBox}
                  kind="query"
                  originStyle={queryOrigin}
                />
              </div>
            )}
          </div>
        </button>

        <button
          type="button"
          className="pb-stage-replay-float"
          aria-label={`Replay step ${step.index} animation`}
          onClick={(e) => {
            e.stopPropagation();
            handleReplay();
          }}
        >
          <RotateCcwIcon size={12.5} strokeWidth={1.9} />
          <span>Replay</span>
        </button>
      </div>

      {showDetails && <StepDetailsPanel step={step} />}
    </article>
  );
}

export function FusedBeforeAfterFrame({
  step,
  showEcho,
  onInspectBefore,
  onInspectAfter,
}: {
  step: ReplayViewerStep;
  showEcho: boolean;
  onInspectBefore: () => void;
  onInspectAfter: () => void;
}) {
  const beforeRatio = `${step.beforeFrame.width} / ${step.beforeFrame.height}`;
  const afterRatio = `${step.afterFrame.width} / ${step.afterFrame.height}`;

  return (
    <div className="pb-fused">
      <button
        type="button"
        className="pb-fused-half"
        style={{ aspectRatio: beforeRatio }}
        aria-label={`Inspect step ${step.index} before`}
        onClick={(e: React.MouseEvent<HTMLButtonElement>) => {
          e.stopPropagation();
          onInspectBefore();
        }}
      >
        <img
          src={step.beforeFrame.url}
          alt={`Step ${step.index} before: ${step.title}`}
          loading="lazy"
        />
        <BeforeOverlays step={step} showEcho={showEcho} />
      </button>

      <span className="pb-fused-mid" aria-hidden="true">
        <ArrowRightIcon size={12} strokeWidth={2.1} />
      </span>

      <button
        type="button"
        className="pb-fused-half is-right"
        style={{ aspectRatio: afterRatio }}
        aria-label={`Inspect step ${step.index} after`}
        onClick={(e: React.MouseEvent<HTMLButtonElement>) => {
          e.stopPropagation();
          onInspectAfter();
        }}
      >
        <img
          src={step.afterFrame.url}
          alt={`Step ${step.index} after: ${step.title}`}
          loading="lazy"
        />
      </button>
    </div>
  );
}

export function InspectModal({
  state,
  showEcho,
  onToggleEcho,
  onChangePhase,
  onClose,
  onCopyStepYaml,
}: {
  state: InspectState;
  showEcho: boolean;
  onToggleEcho: () => void;
  onChangePhase: (phase: InspectPhase) => void;
  onClose: () => void;
  onCopyStepYaml: (step: ReplayViewerStep) => void;
}) {
  const { step, phase } = state;
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  const beforeRatio = `${step.beforeFrame.width} / ${step.beforeFrame.height}`;
  const afterRatio = `${step.afterFrame.width} / ${step.afterFrame.height}`;

  return (
    <dialog
      ref={dialog}
      className="pb-modal-backdrop"
      onCancel={onClose}
      aria-label={`Step ${step.index} preview`}
      onClick={(e: React.MouseEvent<HTMLDialogElement>) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="pb-modal">
        <div className="pb-modal-head">
          <span className="pb-chapter-num">
            {String(step.index).padStart(2, '0')}
          </span>
          <span className="pb-modal-title">{step.title}</span>
          <div className="pb-modal-right">
            {step.echo && (
              <button
                type="button"
                aria-pressed={showEcho}
                className={`pb-switch-btn${showEcho ? ' is-on' : ''}`}
                onClick={onToggleEcho}
              >
                <span className="pb-switch-dot" aria-hidden="true" />
                <span>Echo</span>
              </button>
            )}
            <fieldset className="pb-mode-tabs" aria-label="Switch phase">
              <button
                type="button"
                className={phase === 'compare' ? 'is-on' : ''}
                aria-pressed={phase === 'compare'}
                onClick={() => onChangePhase('compare')}
              >
                Compare
              </button>
              <button
                type="button"
                className={phase === 'before' ? 'is-on' : ''}
                aria-pressed={phase === 'before'}
                onClick={() => onChangePhase('before')}
              >
                Before
              </button>
              <button
                type="button"
                className={phase === 'after' ? 'is-on' : ''}
                aria-pressed={phase === 'after'}
                onClick={() => onChangePhase('after')}
              >
                After
              </button>
            </fieldset>
            <button
              type="button"
              className="pb-icon-btn"
              aria-label="Close preview"
              onClick={onClose}
            >
              <CloseIcon size={16} strokeWidth={1.8} />
            </button>
          </div>
        </div>

        <div className="pb-modal-body">
          {phase === 'compare' ? (
            <div className="pb-modal-pair">
              <div
                className="pb-modal-shot"
                style={{ aspectRatio: beforeRatio }}
              >
                <img
                  src={step.beforeFrame.url}
                  alt={`Step ${step.index} before`}
                />
                <BeforeOverlays step={step} showEcho={showEcho} />
              </div>
              <div
                className="pb-modal-shot"
                style={{ aspectRatio: afterRatio }}
              >
                <img
                  src={step.afterFrame.url}
                  alt={`Step ${step.index} after`}
                />
              </div>
            </div>
          ) : (
            <div className="pb-modal-single">
              <div
                className="pb-modal-shot"
                style={{
                  aspectRatio: phase === 'before' ? beforeRatio : afterRatio,
                }}
              >
                <img
                  src={
                    phase === 'before'
                      ? step.beforeFrame.url
                      : step.afterFrame.url
                  }
                  alt={step.title}
                />
                {phase === 'before' && (
                  <BeforeOverlays step={step} showEcho={showEcho} />
                )}
              </div>
            </div>
          )}

          <StepDetailsPanel step={step} />

          <div className="pb-modal-foot">
            <span className="pb-detail-muted">
              ← / → to switch steps · Esc to close
            </span>
            <button
              type="button"
              className="pb-text-btn"
              aria-label="Copy step YAML"
              onClick={() => onCopyStepYaml(step)}
            >
              <CopyIcon size={12} strokeWidth={1.8} />
              <span>Copy step YAML</span>
            </button>
          </div>
        </div>
      </div>
    </dialog>
  );
}
