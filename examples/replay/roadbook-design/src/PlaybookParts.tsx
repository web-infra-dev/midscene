import { ArrowRight, Check, Copy, X } from 'lucide-react';
import type React from 'react';
import { useLayoutEffect, useRef, useState } from 'react';
import type { HighlightBox, PlaybookDoc, PlaybookStep } from './playbookData';

export type InspectPhase = 'compare' | 'before' | 'after';
export type VeilStyle = 'fade' | 'tint';

export interface InspectState {
  step: PlaybookStep;
  phase: InspectPhase;
}

function renderInlineCodeSegments(text: string): React.ReactNode {
  const parts: string[] = text.split(/(`[^`]+`)/g);
  return parts.map((segment: string, idx: number) => {
    if (segment.startsWith('`') && segment.endsWith('`')) {
      return (
        <span key={idx} className="pb-tok-code">
          {segment}
        </span>
      );
    }
    return <span key={idx}>{segment}</span>;
  });
}

export function MarkdownSourceLine({ line }: { line: string }) {
  if (line.startsWith('# ')) {
    return <span className="pb-tok-h1">{line}</span>;
  }
  if (line.startsWith('## ')) {
    return <span className="pb-tok-h2">{line}</span>;
  }
  if (line.startsWith('> ')) {
    return <span className="pb-tok-quote">{line}</span>;
  }
  if (line.startsWith('- ')) {
    const colonIdx: number = line.indexOf(': ');
    if (colonIdx > 2) {
      const key: string = line.slice(2, colonIdx);
      const val: string = line.slice(colonIdx + 2);
      return (
        <>
          <span className="pb-tok-bullet">-</span>{' '}
          <span className="pb-tok-key">{key}:</span>{' '}
          {renderInlineCodeSegments(val)}
        </>
      );
    }
    return (
      <>
        <span className="pb-tok-bullet">-</span>{' '}
        {renderInlineCodeSegments(line.slice(2))}
      </>
    );
  }
  return <>{line || ' '}</>;
}

export function MarkdownSourceBlock({ lines }: { lines: string[] }) {
  return (
    <pre className="pb-md-pre">
      {lines.map((line: string, idx: number) => (
        <span key={idx}>
          <MarkdownSourceLine line={line} />
          {idx < lines.length - 1 ? '\n' : null}
        </span>
      ))}
    </pre>
  );
}

/* Strictly 2-column grid aligned: col 1 = 01 / dot / arrow, col 2 = exact left edge for all 3 text rows */
export function MarkdownRenderedStep({ step }: { step: PlaybookStep }) {
  return (
    <div className="pb-step-grid">
      <span className="pb-sg-rail pb-md-h2-num">
        {String(step.n).padStart(2, '0')}
      </span>
      <div className="pb-sg-title-row">
        <h2 className="pb-md-h2">{step.title}</h2>
        {step.optionalNote && (
          <span className="pb-pill-opt">{step.optionalNote}</span>
        )}
      </div>

      <span className="pb-sg-rail" aria-hidden="true">
        <i className="pb-dot is-before" />
      </span>
      <span className="pb-md-act">
        {step.verb} {step.target}
      </span>

      <span className="pb-sg-rail pb-outcome-arrow" aria-hidden="true">
        →
      </span>
      <span className="pb-md-out">{step.outcome}</span>
    </div>
  );
}

/* Compact single-row Header shared by BOTH views */
export function UnifiedPlaybookHeader({
  doc,
  copiedCmd,
  onCopyCmd,
  rightControls,
}: {
  doc: PlaybookDoc;
  copiedCmd: boolean;
  onCopyCmd: () => void;
  rightControls: React.ReactNode;
}) {
  return (
    <header className="pb-header">
      <div className="pb-header-row">
        <div className="pb-brand">
          <span className="pb-logo" title="Midscene.js 操作路书">
            <img src="./midscene.png" alt="Midscene" />
          </span>
          <h1 className="pb-header-title">{doc.title}</h1>
          <span className="pb-header-meta">
            <span>共 {doc.steps.length} 步</span>
            <span className="pb-meta-dot" aria-hidden="true">
              ·
            </span>
            <span>起点</span>
            <code className="pb-meta-url">{doc.startUrl}</code>
          </span>
        </div>

        <div className="pb-toolbar">
          <button
            type="button"
            className="pb-cmd-btn"
            aria-label="复制回放命令"
            onClick={onCopyCmd}
          >
            <span className="pb-cmd-prompt">$</span>
            <span className="pb-cmd-text">{doc.replayCmd}</span>
            <span className="pb-cmd-copy">
              {copiedCmd ? (
                <Check size={11.5} strokeWidth={2.2} />
              ) : (
                <Copy size={11.5} strokeWidth={1.8} />
              )}
              <span>{copiedCmd ? '已复制' : '复制'}</span>
            </span>
          </button>
          <span className="pb-toolbar-sep" aria-hidden="true" />
          {rightControls}
        </div>
      </div>
    </header>
  );
}

interface CalloutGeometry {
  placeBelow: boolean;
  alignRight: boolean;
  frameRadius: string;
  tagRadius: string;
}

const MAX_CALLOUT_RADIUS = 4;

function computeCalloutGeometry(
  placeBelow: boolean,
  alignRight: boolean,
  boxWidth: number,
  boxHeight: number,
  tagWidth: number,
): CalloutGeometry {
  const frameOuter: number =
    boxWidth > 0 && boxHeight > 0
      ? Math.min(
          MAX_CALLOUT_RADIUS,
          Math.max(2, Math.floor(Math.min(boxWidth, boxHeight) / 2)),
        )
      : MAX_CALLOUT_RADIUS;
  const overhang: number = tagWidth - boxWidth;
  // Leave a 0.5px safety margin so the rounded overhang never bites into the welded wall at fractional DPR/zoom.
  const tagFreeCorner: number =
    overhang > 1.5
      ? Math.min(MAX_CALLOUT_RADIUS, Math.floor(overhang - 0.5))
      : 0;
  const boxFreeCorner: number =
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
}: { rect: HighlightBox; kind: 'action' | 'after' }) {
  const calloutRef = useRef<HTMLSpanElement | null>(null);
  const tagRef = useRef<HTMLSpanElement | null>(null);
  const preferBelow: boolean = Boolean(rect.nearTop);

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
    const calloutEl: HTMLSpanElement | null = calloutRef.current;
    const tagEl: HTMLSpanElement | null = tagRef.current;
    if (!calloutEl || !tagEl) return;

    const parentEl: HTMLElement | null =
      calloutEl.offsetParent as HTMLElement | null;

    const update = () => {
      const boxRect: DOMRect = calloutEl.getBoundingClientRect();
      const tagRect: DOMRect = tagEl.getBoundingClientRect();
      const boxW: number = boxRect.width;
      const boxH: number = boxRect.height;
      const tagW: number = tagRect.width;
      const tagH: number = tagRect.height;
      const parentRect: DOMRect | null = parentEl
        ? parentEl.getBoundingClientRect()
        : null;
      const parentW: number = parentRect ? parentRect.width : 0;
      const parentH: number = parentRect ? parentRect.height : 0;
      const relLeft: number = parentRect
        ? boxRect.left - parentRect.left
        : calloutEl.offsetLeft;
      const relTop: number = parentRect
        ? boxRect.top - parentRect.top
        : calloutEl.offsetTop;

      const wouldOverflowRight: boolean =
        parentW > 0 && relLeft + tagW > parentW - 2;
      const canAlignRight: boolean = relLeft + boxW - tagW >= 2;
      const alignRight: boolean = wouldOverflowRight && canAlignRight;

      let placeBelow: boolean = preferBelow;
      if (parentH > 0) {
        const canFitAbove: boolean = relTop >= tagH + 1;
        const canFitBelow: boolean = relTop + boxH + tagH <= parentH - 1;
        if (!placeBelow && !canFitAbove && canFitBelow) {
          placeBelow = true;
        } else if (placeBelow && !canFitBelow && canFitAbove) {
          placeBelow = false;
        }
      }

      const next: CalloutGeometry = computeCalloutGeometry(
        placeBelow,
        alignRight,
        boxW,
        boxH,
        tagW,
      );
      setGeo((prev: CalloutGeometry) =>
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

  const calloutClass: string = [
    'pb-callout',
    kind === 'after' ? 'is-after' : 'is-action',
    geo.placeBelow ? 'is-near-top' : '',
    rect.dashed ? 'is-dashed' : '',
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

/* Fused single-frame Before | After strip */
export function FusedBeforeAfterFrame({
  step,
  veil,
  onInspectBefore,
  onInspectAfter,
}: {
  step: PlaybookStep;
  veil: VeilStyle;
  onInspectBefore: () => void;
  onInspectAfter: () => void;
}) {
  return (
    <div className={`pb-fused pb-veil-${veil}`}>
      <button
        type="button"
        className="pb-fused-half"
        aria-label={`放大查看步骤 ${step.n} 操作前画面`}
        onClick={(e: React.MouseEvent<HTMLButtonElement>) => {
          e.stopPropagation();
          onInspectBefore();
        }}
      >
        <img
          src={step.beforeShot}
          alt={`步骤 ${step.n} 操作前：${step.title}`}
        />
        <span className="pb-veil-scrim" aria-hidden="true" />
        <BoxOverlay rect={step.beforeRect} kind="action" />
      </button>

      <span className="pb-fused-mid" aria-hidden="true">
        <ArrowRight size={11} strokeWidth={2.2} />
      </span>

      <button
        type="button"
        className="pb-fused-half is-right"
        aria-label={`放大查看步骤 ${step.n} 操作后画面`}
        onClick={(e: React.MouseEvent<HTMLButtonElement>) => {
          e.stopPropagation();
          onInspectAfter();
        }}
      >
        <img
          src={step.afterShot}
          alt={`步骤 ${step.n} 操作后：${step.outcome}`}
        />
        <span className="pb-veil-scrim" aria-hidden="true" />
        <BoxOverlay rect={step.afterRect} kind="after" />
      </button>
    </div>
  );
}

export function InspectModal({
  state,
  onChangePhase,
  onClose,
  onCopyLocator,
}: {
  state: InspectState;
  onChangePhase: (phase: InspectPhase) => void;
  onClose: () => void;
  onCopyLocator: (locator: string) => void;
}) {
  const { step, phase } = state;
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="pb-modal-backdrop"
      onCancel={onClose}
      aria-label={`步骤 ${step.n} 画面详情`}
      onClick={(e: React.MouseEvent<HTMLDialogElement>) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="pb-modal">
        <div className="pb-modal-head">
          <span className="pb-num">{String(step.n).padStart(2, '0')}</span>
          <span className="pb-modal-title">{step.title}</span>
          <div className="pb-modal-right">
            <fieldset className="pb-seg" aria-label="切换操作前后">
              <button
                type="button"
                className={phase === 'compare' ? 'is-on' : ''}
                aria-pressed={phase === 'compare'}
                onClick={() => onChangePhase('compare')}
              >
                并排对照
              </button>
              <button
                type="button"
                className={phase === 'before' ? 'is-on' : ''}
                aria-pressed={phase === 'before'}
                onClick={() => onChangePhase('before')}
              >
                操作前
              </button>
              <button
                type="button"
                className={phase === 'after' ? 'is-on' : ''}
                aria-pressed={phase === 'after'}
                onClick={() => onChangePhase('after')}
              >
                操作后
              </button>
            </fieldset>
            <button
              type="button"
              className="pb-icon-btn"
              aria-label="关闭大图预览"
              onClick={onClose}
            >
              <X size={16} strokeWidth={1.8} />
            </button>
          </div>
        </div>

        <div className="pb-modal-body">
          {phase === 'compare' ? (
            <div className="pb-modal-pair">
              <div className="pb-modal-shot">
                <img src={step.beforeShot} alt={`步骤 ${step.n} 操作前`} />
                <BoxOverlay rect={step.beforeRect} kind="action" />
              </div>
              <div className="pb-modal-shot">
                <img src={step.afterShot} alt={`步骤 ${step.n} 操作后`} />
                <BoxOverlay rect={step.afterRect} kind="after" />
              </div>
            </div>
          ) : (
            <div className="pb-modal-shot">
              <img
                src={phase === 'before' ? step.beforeShot : step.afterShot}
                alt={step.title}
              />
              <BoxOverlay
                rect={phase === 'before' ? step.beforeRect : step.afterRect}
                kind={phase === 'before' ? 'action' : 'after'}
              />
            </div>
          )}

          <div className="pb-modal-foot">
            <span>
              {phase === 'before'
                ? `${step.verb} ${step.target}`
                : phase === 'after'
                  ? `→ ${step.outcome}`
                  : `${step.verb} ${step.target} → ${step.outcome}`}
            </span>
            <button
              type="button"
              className="pb-locator-btn"
              aria-label="复制元素定位表达式"
              onClick={() => onCopyLocator(step.locator)}
            >
              <code>{step.locator}</code>
              <Copy size={12} strokeWidth={1.8} />
            </button>
          </div>
        </div>
      </div>
    </dialog>
  );
}
