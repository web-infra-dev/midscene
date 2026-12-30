import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ReplayViewerData, ReplayViewerStep } from '../types';
import {
  AnimatedStepChapter,
  FusedBeforeAfterFrame,
  InspectModal,
  type InspectPhase,
  type InspectState,
  StepNarrativeHeading,
  YamlSourceBlock,
} from './RoadbookParts';
import { CopyIcon, DownloadIcon, MoonIcon, SunIcon } from './icons';
import './roadbook.css';

type ViewMode = 'animate' | 'compare' | 'grid';
const BRAND_LOGO = 'https://midscenejs.com/favicon.png';

export function RoadbookApp({ doc }: { doc: ReplayViewerData }) {
  const [theme, setTheme] = useState<'light' | 'dark'>(() =>
    typeof window !== 'undefined' &&
    localStorage.getItem('midscene-replay-roadbook-theme') === 'dark'
      ? 'dark'
      : 'light',
  );
  const [viewMode, setViewMode] = useState<ViewMode>('animate');
  const [showYaml, setShowYaml] = useState<boolean>(false);
  const [showEcho, setShowEcho] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    return localStorage.getItem('midscene-replay-roadbook-echo') !== 'false';
  });
  const [activeAnchor, setActiveAnchor] = useState<number>(
    doc.steps[0]?.index ?? 1,
  );
  const [stepTriggers, setStepTriggers] = useState<Record<number, number>>({});
  const [inspectState, setInspectState] = useState<InspectState | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const hasEcho = useMemo(
    () => doc.steps.some((step) => Boolean(step.echo)),
    [doc.steps],
  );
  const hasReferences = useMemo(
    () => doc.steps.some((step) => (step.echo?.references.length ?? 0) > 0),
    [doc.steps],
  );
  const rawYamlLines = useMemo(() => doc.rawYaml.split('\n'), [doc.rawYaml]);

  const toggleTheme = () => {
    setTheme((prev) => {
      const next = prev === 'dark' ? 'light' : 'dark';
      localStorage.setItem('midscene-replay-roadbook-theme', next);
      return next;
    });
  };

  const toggleEcho = useCallback(() => {
    setShowEcho((prev) => {
      const next = !prev;
      localStorage.setItem('midscene-replay-roadbook-echo', String(next));
      return next;
    });
  }, []);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 1800);
    return () => window.clearTimeout(timer);
  }, [toast]);

  /* Scroll-spy for the anchor elevator */
  useEffect(() => {
    if (showYaml || viewMode === 'grid') return;

    const handleScroll = () => {
      const sections =
        document.querySelectorAll<HTMLElement>('[data-step-anchor]');
      if (sections.length === 0) return;

      let current = doc.steps[0]?.index ?? 1;
      const anchorLine = 140;
      for (const el of Array.from(sections)) {
        const rect = el.getBoundingClientRect();
        if (rect.top <= anchorLine) {
          const id = Number(el.dataset.stepAnchor);
          if (Number.isFinite(id)) current = id;
        }
      }

      if (
        window.innerHeight + window.scrollY >=
        document.documentElement.scrollHeight - 24
      ) {
        current = doc.steps[doc.steps.length - 1]?.index ?? current;
      }

      setActiveAnchor((prev) => (prev === current ? prev : current));
    };

    handleScroll();
    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => window.removeEventListener('scroll', handleScroll);
  }, [doc.steps, showYaml, viewMode]);

  const jumpToStep = useCallback((stepIndex: number) => {
    setActiveAnchor(stepIndex);
    setStepTriggers((prev) => ({
      ...prev,
      [stepIndex]: (prev[stepIndex] ?? 0) + 1,
    }));
    const target = document.getElementById(`step-${stepIndex}`);
    if (target) {
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target;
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
          const prevIdx = Math.max(0, inspectState.step.index - 2);
          const nextStep = doc.steps[prevIdx];
          if (nextStep) {
            setInspectState({ ...inspectState, step: nextStep });
            setActiveAnchor(nextStep.index);
          }
        } else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
          e.preventDefault();
          const nextIdx = Math.min(
            doc.steps.length - 1,
            inspectState.step.index,
          );
          const nextStep = doc.steps[nextIdx];
          if (nextStep) {
            setInspectState({ ...inspectState, step: nextStep });
            setActiveAnchor(nextStep.index);
          }
        }
        return;
      }

      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if ((e.key === 'e' || e.key === 'E') && hasEcho) {
        e.preventDefault();
        toggleEcho();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [doc.steps, inspectState, hasEcho, toggleEcho]);

  const copyYaml = () => {
    navigator.clipboard?.writeText(doc.rawYaml);
    showToast(`Copied ${doc.fileName}`);
  };

  const downloadYaml = () => {
    const blob = new Blob([doc.rawYaml], { type: 'text/yaml;charset=utf-8' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = doc.fileName;
    link.click();
    URL.revokeObjectURL(link.href);
    showToast(`Downloaded ${doc.fileName}`);
  };

  const copyStepYaml = (step: ReplayViewerStep) => {
    navigator.clipboard?.writeText(step.yamlLines.join('\n'));
    showToast(`Copied step ${String(step.index).padStart(2, '0')} YAML`);
  };

  const showElevator = !showYaml && viewMode !== 'grid';

  return (
    <div className="pb-shell" data-theme={theme}>
      <header className="pb-topbar">
        <div className="pb-topbar-inner">
          <div className="pb-brand">
            <span className="pb-logo" title="Midscene Replay">
              <img src={BRAND_LOGO} alt="Midscene" />
            </span>
            <span className="pb-crumb">Replay</span>
            <span className="pb-crumb-sep" aria-hidden="true">
              /
            </span>
            <span className="pb-crumb-file" title={doc.filePath}>
              {doc.fileName}
            </span>
          </div>

          <div className="pb-nav-actions">
            {!showYaml && (
              <fieldset className="pb-mode-tabs" aria-label="View mode">
                <button
                  type="button"
                  className={viewMode === 'animate' ? 'is-on' : ''}
                  aria-pressed={viewMode === 'animate'}
                  onClick={() => setViewMode('animate')}
                >
                  Animate
                </button>
                <button
                  type="button"
                  className={viewMode === 'compare' ? 'is-on' : ''}
                  aria-pressed={viewMode === 'compare'}
                  onClick={() => setViewMode('compare')}
                >
                  Compare
                </button>
                <button
                  type="button"
                  className={viewMode === 'grid' ? 'is-on' : ''}
                  aria-pressed={viewMode === 'grid'}
                  onClick={() => setViewMode('grid')}
                >
                  Grid
                </button>
              </fieldset>
            )}

            {!showYaml && hasEcho && (
              <>
                <span className="pb-nav-sep" aria-hidden="true" />
                <button
                  type="button"
                  aria-pressed={showEcho}
                  className={`pb-switch-btn${showEcho ? ' is-on' : ''}`}
                  title="Toggle Echo annotations (E)"
                  onClick={toggleEcho}
                >
                  <span className="pb-switch-dot" aria-hidden="true" />
                  <span>Echo</span>
                </button>
              </>
            )}

            <span className="pb-nav-sep" aria-hidden="true" />

            <button
              type="button"
              aria-pressed={showYaml}
              className={`pb-switch-btn is-yaml${showYaml ? ' is-on' : ''}`}
              onClick={() => setShowYaml((prev) => !prev)}
            >
              <span className="pb-switch-dot" aria-hidden="true" />
              <span>YAML</span>
            </button>

            <button
              type="button"
              className="pb-icon-btn"
              aria-label={
                theme === 'dark'
                  ? 'Switch to light mode'
                  : 'Switch to dark mode'
              }
              title={
                theme === 'dark'
                  ? 'Switch to light mode'
                  : 'Switch to dark mode'
              }
              onClick={toggleTheme}
            >
              {theme === 'dark' ? (
                <MoonIcon size={15} strokeWidth={1.75} />
              ) : (
                <SunIcon size={15} strokeWidth={1.75} />
              )}
            </button>
          </div>
        </div>
      </header>

      <div className={`pb-page-layout${showElevator ? '' : ' is-wide'}`}>
        {showElevator && (
          <aside className="pb-elevator" aria-label="Steps">
            <div className="pb-elevator-label">Steps · {doc.steps.length}</div>
            <ol className="pb-elevator-list">
              {doc.steps.map((step) => (
                <li key={step.index}>
                  <button
                    type="button"
                    className={`pb-elevator-item${activeAnchor === step.index ? ' is-active' : ''}`}
                    onClick={() => jumpToStep(step.index)}
                  >
                    <span className="pb-elevator-num">
                      {String(step.index).padStart(2, '0')}
                    </span>
                    <span className="pb-elevator-text">
                      <span className="pb-elevator-verb">{step.verbLabel}</span>
                      {step.actionDetail
                        ? `${step.actionDetail} · ${step.targetLabel}`
                        : step.targetLabel}
                    </span>
                  </button>
                </li>
              ))}
            </ol>
            <div className="pb-elevator-legend" aria-label="Legend">
              <span className="pb-legend-item">
                <i className="pb-swatch is-point" />
                <span>Click point</span>
              </span>
              {showEcho && hasEcho && (
                <>
                  <span className="pb-legend-item">
                    <i className="pb-swatch is-query" />
                    <span>query</span>
                  </span>
                  {hasReferences && (
                    <span className="pb-legend-item">
                      <i className="pb-swatch is-ref" />
                      <span>reference</span>
                    </span>
                  )}
                </>
              )}
            </div>
          </aside>
        )}

        <main className="pb-article">
          {showYaml ? (
            <section className="pb-yaml-view" aria-label="YAML source">
              <div className="pb-yaml-bar">
                <span className="pb-yaml-filename">{doc.filePath}</span>
                <div className="pb-yaml-actions">
                  <button
                    type="button"
                    className="pb-text-btn"
                    onClick={copyYaml}
                  >
                    <CopyIcon size={13} strokeWidth={1.8} />
                    <span>Copy</span>
                  </button>
                  <button
                    type="button"
                    className="pb-text-btn"
                    onClick={downloadYaml}
                  >
                    <DownloadIcon size={13} strokeWidth={1.8} />
                    <span>Download</span>
                  </button>
                </div>
              </div>
              <div className="pb-yaml-code">
                <YamlSourceBlock lines={rawYamlLines} />
              </div>
            </section>
          ) : (
            <>
              <header className="pb-hero">
                <h1 className="pb-hero-title">{doc.title}</h1>
                <p className="pb-hero-lead">{doc.instruction}</p>
              </header>

              {viewMode === 'animate' ? (
                <div className="pb-chapters">
                  {doc.steps.map((step) => (
                    <AnimatedStepChapter
                      key={step.index}
                      step={step}
                      isCurrent={activeAnchor === step.index}
                      showEcho={showEcho}
                      triggerToken={stepTriggers[step.index] ?? 0}
                      onInspect={() =>
                        setInspectState({ step, phase: 'compare' })
                      }
                    />
                  ))}
                </div>
              ) : viewMode === 'compare' ? (
                <div className="pb-chapters">
                  {doc.steps.map((step) => (
                    <article
                      key={step.index}
                      id={`step-${step.index}`}
                      data-step-anchor={step.index}
                      className={`pb-chapter${activeAnchor === step.index ? ' is-current' : ''}`}
                    >
                      <div className="pb-chapter-head">
                        <div className="pb-chapter-title-wrap">
                          <span className="pb-chapter-num">
                            {String(step.index).padStart(2, '0')}
                          </span>
                          <StepNarrativeHeading step={step} />
                        </div>
                      </div>
                      <FusedBeforeAfterFrame
                        step={step}
                        showEcho={showEcho}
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
              ) : (
                <div className="pb-grid">
                  {doc.steps.map((step) => (
                    <article key={step.index} className="pb-grid-card">
                      <div className="pb-grid-head">
                        <span className="pb-chapter-num">
                          {String(step.index).padStart(2, '0')}
                        </span>
                        <h2 className="pb-grid-title" title={step.title}>
                          {step.title}
                        </h2>
                      </div>
                      <FusedBeforeAfterFrame
                        step={step}
                        showEcho={showEcho}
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
              )}
            </>
          )}
        </main>
      </div>

      {inspectState && (
        <InspectModal
          state={inspectState}
          showEcho={showEcho}
          onToggleEcho={toggleEcho}
          onChangePhase={(nextPhase: InspectPhase) =>
            setInspectState({ ...inspectState, phase: nextPhase })
          }
          onClose={() => setInspectState(null)}
          onCopyStepYaml={copyStepYaml}
        />
      )}

      {toast && <output className="pb-toast">{toast}</output>}
    </div>
  );
}
