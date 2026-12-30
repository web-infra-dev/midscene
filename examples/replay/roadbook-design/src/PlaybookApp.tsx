import {
  Check,
  Columns2,
  Copy,
  Download,
  LayoutGrid,
  Moon,
  Sun,
} from 'lucide-react';
import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FusedBeforeAfterFrame,
  InspectModal,
  type InspectPhase,
  type InspectState,
  MarkdownRenderedStep,
  MarkdownSourceBlock,
  UnifiedPlaybookHeader,
} from './PlaybookParts';
import {
  PLAYBOOK,
  type PlaybookStep,
  buildFullMarkdown,
  buildHeaderMdLines,
  buildStepMdLines,
} from './playbookData';
import './playbook.css';

const STEP_ANCHORS: number[] = PLAYBOOK.steps.map((step) => step.n);

interface AnchorMetrics {
  rawOffsets: number[];
  clampedPoints: number[];
}

function measureAnchorMetrics(
  scroller: HTMLElement,
  attrName: string,
): AnchorMetrics {
  const scrollerTop: number = scroller.getBoundingClientRect().top;
  const maxScroll: number = Math.max(
    0,
    scroller.scrollHeight - scroller.clientHeight,
  );
  const readingOffset = 40;

  const rawOffsets: number[] = STEP_ANCHORS.map((id: number, idx: number) => {
    if (idx === 0) return 0;
    const el: HTMLElement | null = scroller.querySelector<HTMLElement>(
      `[${attrName}="${id}"]`,
    );
    if (!el) return scroller.scrollHeight;
    return Math.max(
      0,
      el.getBoundingClientRect().top -
        scrollerTop +
        scroller.scrollTop -
        readingOffset,
    );
  });

  const clampedPoints: number[] = rawOffsets.map((pos: number) =>
    Math.min(maxScroll, pos),
  );
  clampedPoints.push(maxScroll);
  for (let i = 1; i < clampedPoints.length; i += 1) {
    if (clampedPoints[i] < clampedPoints[i - 1]) {
      clampedPoints[i] = clampedPoints[i - 1];
    }
  }
  return { rawOffsets, clampedPoints };
}

function interpolateScroll(
  sourceScroll: number,
  srcPoints: number[],
  dstPoints: number[],
): number {
  const lastIdx: number = srcPoints.length - 1;
  if (lastIdx <= 0) return 0;
  if (sourceScroll <= srcPoints[0]) return dstPoints[0];
  if (sourceScroll >= srcPoints[lastIdx]) return dstPoints[lastIdx];

  for (let i = 0; i < lastIdx; i += 1) {
    const start: number = srcPoints[i];
    const end: number = srcPoints[i + 1];
    if (sourceScroll >= start && sourceScroll <= end) {
      const span: number = end - start;
      const ratio: number = span > 0.5 ? (sourceScroll - start) / span : 0;
      return dstPoints[i] + ratio * (dstPoints[i + 1] - dstPoints[i]);
    }
  }
  return dstPoints[lastIdx];
}

function detectActiveAnchor(
  scroller: HTMLElement,
  rawOffsets: number[],
): number {
  const lastStepId: number = STEP_ANCHORS[STEP_ANCHORS.length - 1];
  const maxScroll: number = Math.max(
    0,
    scroller.scrollHeight - scroller.clientHeight,
  );
  if (maxScroll > 0 && scroller.scrollTop >= maxScroll - 8) {
    return lastStepId;
  }
  let active = STEP_ANCHORS[0];
  for (let i = 0; i < STEP_ANCHORS.length; i += 1) {
    if (scroller.scrollTop + 40 >= rawOffsets[i]) {
      active = STEP_ANCHORS[i];
    }
  }
  return active;
}

export function PlaybookApp({
  skin,
  embedded = false,
}: {
  skin?: string;
  embedded?: boolean;
} = {}) {
  const [theme, setTheme] = useState<'light' | 'dark'>(() =>
    typeof window !== 'undefined' &&
    localStorage.getItem('rb-playbook-theme') === 'dark'
      ? 'dark'
      : 'light',
  );
  const [viewMode, setViewMode] = useState<'split' | 'grid'>('split');
  const [showMarkdown, setShowMarkdown] = useState<boolean>(false);
  const [activeAnchor, setActiveAnchor] = useState<number>(1);
  const [copiedCmd, setCopiedCmd] = useState<boolean>(false);
  const [inspectState, setInspectState] = useState<InspectState | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const mdScrollRef = useRef<HTMLDivElement | null>(null);
  const visScrollRef = useRef<HTMLDivElement | null>(null);
  const driverRef = useRef<'md' | 'vis' | null>(null);
  const jumpingRef = useRef<boolean>(false);
  const releaseTimerRef = useRef<number | null>(null);
  const jumpTimerRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);
  const [leftScrollbarW, setLeftScrollbarW] = useState<number>(0);
  const activeAnchorRef = useRef<number>(1);

  activeAnchorRef.current = activeAnchor;

  const doc = PLAYBOOK;
  const fullMd: string = useMemo(() => buildFullMarkdown(doc), [doc]);
  const headerMdLines: string[] = useMemo(() => buildHeaderMdLines(doc), [doc]);

  const toggleTheme = () => {
    setTheme((prev: 'light' | 'dark') => {
      const next: 'light' | 'dark' = prev === 'dark' ? 'light' : 'dark';
      localStorage.setItem('rb-playbook-theme', next);
      return next;
    });
  };

  const showToast = useCallback((msg: string) => {
    setToast(msg);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer: number = window.setTimeout(() => setToast(null), 1800);
    return () => window.clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    if (!copiedCmd) return;
    const timer: number = window.setTimeout(() => setCopiedCmd(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copiedCmd]);

  useEffect(() => {
    setActiveAnchor(1);
    if (mdScrollRef.current) mdScrollRef.current.scrollTop = 0;
    if (visScrollRef.current) visScrollRef.current.scrollTop = 0;
  }, [viewMode]);

  useEffect(() => {
    if (viewMode !== 'split') return;
    const el: HTMLDivElement | null = mdScrollRef.current;
    if (!el) return;

    const measure = () => {
      const sb: number = Math.max(0, el.offsetWidth - el.clientWidth);
      setLeftScrollbarW((prev: number) => (prev === sb ? prev : sb));
    };

    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    const inner: Element | null = el.firstElementChild;
    if (inner) ro.observe(inner);
    return () => ro.disconnect();
  }, [viewMode, showMarkdown]);

  useEffect(() => {
    return () => {
      if (releaseTimerRef.current !== null)
        window.clearTimeout(releaseTimerRef.current);
      if (jumpTimerRef.current !== null)
        window.clearTimeout(jumpTimerRef.current);
      if (rafRef.current !== null) window.cancelAnimationFrame(rafRef.current);
    };
  }, []);

  const jumpToAnchor = useCallback((anchorId: number) => {
    setActiveAnchor(anchorId);
    const mdEl: HTMLDivElement | null = mdScrollRef.current;
    const visEl: HTMLDivElement | null = visScrollRef.current;
    if (!mdEl || !visEl) return;

    jumpingRef.current = true;
    if (jumpTimerRef.current !== null)
      window.clearTimeout(jumpTimerRef.current);

    const visTarget: HTMLElement | null = visEl.querySelector<HTMLElement>(
      `[data-vis-anchor="${anchorId}"]`,
    );
    const mdTarget: HTMLElement | null = mdEl.querySelector<HTMLElement>(
      `[data-md-anchor="${anchorId}"]`,
    );

    if (visTarget) {
      const top: number =
        visTarget.getBoundingClientRect().top -
        visEl.getBoundingClientRect().top +
        visEl.scrollTop -
        16;
      visEl.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
    }
    if (mdTarget) {
      const mdRect: DOMRect = mdEl.getBoundingClientRect();
      const targetRect: DOMRect = mdTarget.getBoundingClientRect();
      const targetTop: number = targetRect.top - mdRect.top + mdEl.scrollTop;
      const desiredTop: number = Math.max(
        0,
        targetTop -
          Math.max(16, (mdEl.clientHeight - targetRect.height) * 0.25),
      );
      mdEl.scrollTo({ top: desiredTop, behavior: 'smooth' });
    }

    jumpTimerRef.current = window.setTimeout(() => {
      jumpingRef.current = false;
    }, 520);
  }, []);

  // Keyboard navigation: ArrowUp / ArrowDown (and J / K) step between steps; Esc closes zoom
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target: EventTarget | null = e.target;
      if (
        target instanceof HTMLElement &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return;
      }

      if (e.key === 'Escape' && inspectState) {
        setInspectState(null);
        return;
      }

      if (inspectState) {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
          e.preventDefault();
          const prevIdx: number = Math.max(0, inspectState.step.n - 2);
          const nextStep: PlaybookStep = doc.steps[prevIdx];
          setInspectState({ ...inspectState, step: nextStep });
          setActiveAnchor(nextStep.n);
        } else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
          e.preventDefault();
          const nextIdx: number = Math.min(
            doc.steps.length - 1,
            inspectState.step.n,
          );
          const nextStep: PlaybookStep = doc.steps[nextIdx];
          setInspectState({ ...inspectState, step: nextStep });
          setActiveAnchor(nextStep.n);
        }
        return;
      }

      if (viewMode !== 'split' || e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key === 'ArrowDown' || e.key === 'j' || e.key === 'J') {
        e.preventDefault();
        const next: number = Math.min(
          doc.steps.length,
          activeAnchorRef.current + 1,
        );
        jumpToAnchor(next);
      } else if (e.key === 'ArrowUp' || e.key === 'k' || e.key === 'K') {
        e.preventDefault();
        const prev: number = Math.max(1, activeAnchorRef.current - 1);
        jumpToAnchor(prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [doc.steps, inspectState, jumpToAnchor, viewMode]);

  const copyReplayCmd = () => {
    navigator.clipboard?.writeText(doc.replayCmd);
    setCopiedCmd(true);
    showToast('已复制回放命令');
  };

  const copyMarkdown = () => {
    navigator.clipboard?.writeText(fullMd);
    showToast('已复制 Markdown 路书');
  };

  const downloadMarkdown = () => {
    const blob = new Blob([fullMd], { type: 'text/markdown;charset=utf-8' });
    const link: HTMLAnchorElement = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = doc.fileName;
    link.click();
    URL.revokeObjectURL(link.href);
    showToast(`已导出 ${doc.fileName}`);
  };

  const copyLocator = (locator: string) => {
    navigator.clipboard?.writeText(locator);
    showToast('已复制定位表达式');
  };

  const lockDriver = (pane: 'md' | 'vis') => {
    jumpingRef.current = false;
    driverRef.current = pane;
    if (releaseTimerRef.current !== null)
      window.clearTimeout(releaseTimerRef.current);
    releaseTimerRef.current = window.setTimeout(() => {
      driverRef.current = null;
    }, 220);
  };

  const handleMdScroll = () => {
    if (jumpingRef.current) return;
    const mdEl: HTMLDivElement | null = mdScrollRef.current;
    const visEl: HTMLDivElement | null = visScrollRef.current;
    if (!mdEl || driverRef.current === 'vis') return;

    const mdMetrics: AnchorMetrics = measureAnchorMetrics(
      mdEl,
      'data-md-anchor',
    );
    setActiveAnchor(detectActiveAnchor(mdEl, mdMetrics.rawOffsets));

    if (!visEl) return;
    driverRef.current = 'md';
    if (releaseTimerRef.current !== null)
      window.clearTimeout(releaseTimerRef.current);
    releaseTimerRef.current = window.setTimeout(() => {
      driverRef.current = null;
    }, 220);

    if (rafRef.current !== null) window.cancelAnimationFrame(rafRef.current);
    rafRef.current = window.requestAnimationFrame(() => {
      const visMetrics: AnchorMetrics = measureAnchorMetrics(
        visEl,
        'data-vis-anchor',
      );
      visEl.scrollTop = interpolateScroll(
        mdEl.scrollTop,
        mdMetrics.clampedPoints,
        visMetrics.clampedPoints,
      );
    });
  };

  const handleVisScroll = () => {
    if (jumpingRef.current) return;
    const mdEl: HTMLDivElement | null = mdScrollRef.current;
    const visEl: HTMLDivElement | null = visScrollRef.current;
    if (!visEl || driverRef.current === 'md') return;

    const visMetrics: AnchorMetrics = measureAnchorMetrics(
      visEl,
      'data-vis-anchor',
    );
    setActiveAnchor(detectActiveAnchor(visEl, visMetrics.rawOffsets));

    if (!mdEl) return;
    driverRef.current = 'vis';
    if (releaseTimerRef.current !== null)
      window.clearTimeout(releaseTimerRef.current);
    releaseTimerRef.current = window.setTimeout(() => {
      driverRef.current = null;
    }, 220);

    if (rafRef.current !== null) window.cancelAnimationFrame(rafRef.current);
    rafRef.current = window.requestAnimationFrame(() => {
      const mdMetrics: AnchorMetrics = measureAnchorMetrics(
        mdEl,
        'data-md-anchor',
      );
      mdEl.scrollTop = interpolateScroll(
        visEl.scrollTop,
        visMetrics.clampedPoints,
        mdMetrics.clampedPoints,
      );
    });
  };

  const focusFromRight = (anchorId: number) => {
    setActiveAnchor(anchorId);
    const mdEl: HTMLDivElement | null = mdScrollRef.current;
    if (!mdEl) return;

    jumpingRef.current = true;
    if (jumpTimerRef.current !== null)
      window.clearTimeout(jumpTimerRef.current);

    const mdTarget: HTMLElement | null = mdEl.querySelector<HTMLElement>(
      `[data-md-anchor="${anchorId}"]`,
    );
    if (mdTarget) {
      const mdRect: DOMRect = mdEl.getBoundingClientRect();
      const targetRect: DOMRect = mdTarget.getBoundingClientRect();
      const targetTopInScroller: number =
        targetRect.top - mdRect.top + mdEl.scrollTop;
      const desiredTop: number = Math.max(
        0,
        targetTopInScroller -
          Math.max(20, (mdEl.clientHeight - targetRect.height) * 0.25),
      );
      mdEl.scrollTo({ top: desiredTop, behavior: 'smooth' });
    }

    jumpTimerRef.current = window.setTimeout(() => {
      jumpingRef.current = false;
    }, 520);
  };

  return (
    <div
      className={`pb-shell${viewMode === 'split' ? ' is-split' : ''}${embedded ? ' is-embedded' : ''}`}
      data-theme={theme}
      data-skin={skin}
    >
      <UnifiedPlaybookHeader
        doc={doc}
        copiedCmd={copiedCmd}
        onCopyCmd={copyReplayCmd}
        rightControls={
          <>
            <fieldset className="pb-seg is-compact" aria-label="视图切换">
              <button
                type="button"
                className={viewMode === 'split' ? 'is-on' : ''}
                aria-pressed={viewMode === 'split'}
                title="文档对照"
                onClick={() => setViewMode('split')}
              >
                <Columns2 size={13} strokeWidth={1.8} />
                <span>对照</span>
              </button>
              <button
                type="button"
                className={viewMode === 'grid' ? 'is-on' : ''}
                aria-pressed={viewMode === 'grid'}
                title="网格速览"
                onClick={() => setViewMode('grid')}
              >
                <LayoutGrid size={13} strokeWidth={1.8} />
                <span>网格</span>
              </button>
            </fieldset>

            <button
              type="button"
              className="pb-icon-btn"
              aria-label={
                theme === 'dark' ? '切换为浅色外观' : '切换为深色外观'
              }
              title="切换深浅色"
              onClick={toggleTheme}
            >
              {theme === 'dark' ? (
                <Moon size={15} strokeWidth={1.75} />
              ) : (
                <Sun size={15} strokeWidth={1.75} />
              )}
            </button>
          </>
        }
      />

      {viewMode === 'split' ? (
        <main className="pb-split">
          <section
            className="pb-pane pb-pane-left"
            aria-label="路书文档栏"
            style={
              { '--pb-left-sb': `${leftScrollbarW}px` } as React.CSSProperties
            }
          >
            <div className="pb-pane-bar pb-pane-bar-left">
              <button
                type="button"
                aria-pressed={showMarkdown}
                className={`pb-md-check${showMarkdown ? ' is-checked' : ''}`}
                onClick={() => setShowMarkdown((prev: boolean) => !prev)}
              >
                <span className="pb-check-box" aria-hidden="true">
                  {showMarkdown && <Check size={10.5} strokeWidth={2.6} />}
                </span>
                <span>Markdown</span>
              </button>
              <div className="pb-pane-actions">
                <button
                  type="button"
                  className="pb-icon-btn"
                  aria-label="复制 Markdown"
                  title="复制 Markdown"
                  onClick={copyMarkdown}
                >
                  <Copy size={14} strokeWidth={1.75} />
                </button>
                <button
                  type="button"
                  className="pb-icon-btn"
                  aria-label="导出 Markdown 文件"
                  title="导出 .md"
                  onClick={downloadMarkdown}
                >
                  <Download size={14} strokeWidth={1.75} />
                </button>
              </div>
            </div>

            <div
              className="pb-pane-scroll"
              ref={mdScrollRef}
              onWheel={() => lockDriver('md')}
              onTouchStart={() => lockDriver('md')}
              onScroll={handleMdScroll}
            >
              <div className="pb-md-stream">
                {showMarkdown && (
                  <div className="pb-md-frontmatter">
                    <MarkdownSourceBlock lines={headerMdLines} />
                  </div>
                )}

                {doc.steps.map((step: PlaybookStep) => (
                  <button
                    type="button"
                    key={step.n}
                    data-md-anchor={step.n}
                    className={`pb-md-section${activeAnchor === step.n ? ' is-synced' : ''}`}
                    onClick={() => jumpToAnchor(step.n)}
                  >
                    {showMarkdown ? (
                      <MarkdownSourceBlock lines={buildStepMdLines(step)} />
                    ) : (
                      <MarkdownRenderedStep step={step} />
                    )}
                  </button>
                ))}
              </div>
            </div>

            <div className="pb-kbd-foot" aria-label="键盘快捷键提示">
              <span className="pb-kbd-hint">
                <kbd className="pb-kbd">↑</kbd>
                <kbd className="pb-kbd">↓</kbd>
                <span>切换步骤</span>
              </span>
              <span className="pb-kbd-pos">
                {String(activeAnchor).padStart(2, '0')} /{' '}
                {String(doc.steps.length).padStart(2, '0')}
              </span>
            </div>
          </section>

          <section
            className="pb-pane pb-pane-right"
            aria-label="操作前后画面流"
          >
            <div className="pb-pane-bar pb-pane-bar-right">
              <div className="pb-legend">
                <span className="pb-legend-item">
                  <i className="pb-swatch is-before" />
                  <span>左：操作位置</span>
                </span>
                <span className="pb-legend-item">
                  <i className="pb-swatch is-after" />
                  <span>右：操作后变化</span>
                </span>
              </div>
            </div>

            <div
              className="pb-pane-scroll"
              ref={visScrollRef}
              onWheel={() => lockDriver('vis')}
              onTouchStart={() => lockDriver('vis')}
              onScroll={handleVisScroll}
            >
              <div className="pb-vis-stream">
                <div className="pb-split-list">
                  {doc.steps.map((step: PlaybookStep) => (
                    <article
                      key={step.n}
                      data-vis-anchor={step.n}
                      className={`pb-split-card${activeAnchor === step.n ? ' is-synced' : ''}`}
                      onClick={() => focusFromRight(step.n)}
                    >
                      <button
                        type="button"
                        className="pb-split-card-top"
                        onClick={(e: React.MouseEvent<HTMLButtonElement>) => {
                          e.stopPropagation();
                          focusFromRight(step.n);
                        }}
                      >
                        <span className="pb-num">
                          {String(step.n).padStart(2, '0')}
                        </span>
                        <h2 className="pb-step-title">{step.title}</h2>
                        {step.optionalNote && (
                          <span className="pb-pill-opt">
                            {step.optionalNote}
                          </span>
                        )}
                      </button>
                      <FusedBeforeAfterFrame
                        step={step}
                        veil="tint"
                        onInspectBefore={() => {
                          focusFromRight(step.n);
                          setInspectState({ step, phase: 'before' });
                        }}
                        onInspectAfter={() => {
                          focusFromRight(step.n);
                          setInspectState({ step, phase: 'after' });
                        }}
                      />
                    </article>
                  ))}
                </div>
              </div>
            </div>
          </section>
        </main>
      ) : (
        <main className="pb-container">
          <div className="pb-grid-subbar">
            <div className="pb-legend" aria-label="框线图例">
              <span className="pb-legend-item">
                <i className="pb-swatch is-before" />
                <span>左：操作位置</span>
              </span>
              <span className="pb-legend-item">
                <i className="pb-swatch is-after" />
                <span>右：操作后变化</span>
              </span>
            </div>
          </div>

          <div className="pb-g3a">
            {doc.steps.map((step: PlaybookStep) => (
              <article key={step.n} className="pb-g3a-item">
                <div className="pb-g3a-line">
                  <span className="pb-num">
                    {String(step.n).padStart(2, '0')}
                  </span>
                  <h2 className="pb-g3a-title">{step.title}</h2>
                  {step.optionalNote && (
                    <span className="pb-pill-opt">{step.optionalNote}</span>
                  )}
                  <span className="pb-g3a-hint">→ {step.shortOutcome}</span>
                </div>
                <FusedBeforeAfterFrame
                  step={step}
                  veil="tint"
                  onInspectBefore={() =>
                    setInspectState({ step, phase: 'before' })
                  }
                  onInspectAfter={() =>
                    setInspectState({ step, phase: 'after' })
                  }
                />
              </article>
            ))}
          </div>
        </main>
      )}

      {inspectState && (
        <InspectModal
          state={inspectState}
          onChangePhase={(nextPhase: InspectPhase) =>
            setInspectState({ ...inspectState, phase: nextPhase })
          }
          onClose={() => setInspectState(null)}
          onCopyLocator={copyLocator}
        />
      )}

      {toast && <output className="pb-toast">{toast}</output>}
    </div>
  );
}
