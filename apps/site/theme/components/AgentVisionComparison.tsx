import { Link } from '@rspress/core/theme-original';
import {
  AlertTriangle,
  ArrowDown,
  ArrowRight,
  Check,
  Code2,
  MousePointer2,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { useI18n, useI18nUrl } from '../i18n';
import './AgentVisionComparison.css';

type Scenario = 'visual' | 'scroll' | 'popup';
type Phase = 0 | 1;

function HeadphonesIcon({ variant }: { variant: 'neutral' | 'red' }) {
  return (
    <svg
      className={`vc-hp vc-hp--${variant}`}
      viewBox="0 0 36 36"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M8 20v-2a10 10 0 0 1 20 0v2"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
      />
      <rect
        x="5.5"
        y="19"
        width="5.5"
        height="10.5"
        rx="2.75"
        fill="currentColor"
      />
      <rect
        x="25"
        y="19"
        width="5.5"
        height="10.5"
        rx="2.75"
        fill="currentColor"
      />
    </svg>
  );
}

function PointTarget({
  active,
  coord,
}: {
  active: boolean;
  coord: string;
}) {
  return (
    <>
      <span
        className="vc-point"
        data-active={active || undefined}
        aria-hidden="true"
      >
        <span className="vc-point__ripple" />
        <span className="vc-point__dot" />
        <span className="vc-point__coord">{coord}</span>
      </span>
      <span
        className="vc-point-cursor"
        data-active={active || undefined}
        aria-hidden="true"
      >
        <MousePointer2 size={15} strokeWidth={1.9} />
      </span>
    </>
  );
}

export function AgentVisionComparison() {
  const t = useI18n();
  const tUrl = useI18nUrl();
  const [scenario, setScenario] = useState<Scenario>('visual');
  const [phase, setPhase] = useState<Phase>(0);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (paused) return;
    const timer = window.setInterval(() => {
      setPhase((prev) => ((prev + 1) % 2) as Phase);
    }, 3200);
    return () => window.clearInterval(timer);
  }, [paused]);

  const selectScenario = (next: Scenario) => {
    setScenario(next);
    setPhase(0);
    setPaused(false);
  };

  const selectPhase = (next: Phase) => {
    setPhase(next);
    setPaused(true);
  };

  const scenarioTabs: Array<{
    id: Scenario;
    index: string;
    label: string;
    prompt: string;
  }> = [
    {
      id: 'visual',
      index: '01',
      label: t('visionCompareTabVisual'),
      prompt: t('visionComparePromptText'),
    },
    {
      id: 'scroll',
      index: '02',
      label: t('visionCompareTabScroll'),
      prompt: t('visionCompareScrollPrompt'),
    },
    {
      id: 'popup',
      index: '03',
      label: t('visionCompareTabPopup'),
      prompt: t('visionComparePopupPrompt'),
    },
  ];

  const scenarioConfig = {
    visual: {
      prompt: t('visionComparePromptText'),
      domPhases: [
        `01 · ${t('visionCompareDomPhase0')}`,
        `02 · ${t('visionCompareDomPhase1')}`,
      ],
      visionPhases: [
        `01 · ${t('visionCompareVisionPhase0')}`,
        `02 · ${t('visionCompareVisionPhase1')}`,
      ],
      domSteps: [t('visionCompareDomStep0'), t('visionCompareDomStep1')],
      visionSteps: [
        t('visionCompareVisionStep0'),
        t('visionCompareVisionStep1'),
      ],
      domCaptions: [
        t('visionCompareDomCaption0'),
        t('visionCompareDomCaption1'),
      ],
      visionCaptions: [
        t('visionCompareVisionCaption0'),
        t('visionCompareVisionCaption1'),
      ],
    },
    scroll: {
      prompt: t('visionCompareScrollPrompt'),
      domPhases: [
        `01 · ${t('visionCompareScrollDomPhase0')}`,
        `02 · ${t('visionCompareScrollDomPhase1')}`,
      ],
      visionPhases: [
        `01 · ${t('visionCompareScrollVisionPhase0')}`,
        `02 · ${t('visionCompareScrollVisionPhase1')}`,
      ],
      domSteps: [
        t('visionCompareScrollDomStep0'),
        t('visionCompareScrollDomStep1'),
      ],
      visionSteps: [
        t('visionCompareScrollVisionStep0'),
        t('visionCompareScrollVisionStep1'),
      ],
      domCaptions: [
        t('visionCompareScrollDomCaption0'),
        t('visionCompareScrollDomCaption1'),
      ],
      visionCaptions: [
        t('visionCompareScrollVisionCaption0'),
        t('visionCompareScrollVisionCaption1'),
      ],
    },
    popup: {
      prompt: t('visionComparePopupPrompt'),
      domPhases: [
        `01 · ${t('visionComparePopupDomPhase0')}`,
        `02 · ${t('visionComparePopupDomPhase1')}`,
      ],
      visionPhases: [
        `01 · ${t('visionComparePopupVisionPhase0')}`,
        `02 · ${t('visionComparePopupVisionPhase1')}`,
      ],
      domSteps: [
        t('visionComparePopupDomStep0'),
        t('visionComparePopupDomStep1'),
      ],
      visionSteps: [
        t('visionComparePopupVisionStep0'),
        t('visionComparePopupVisionStep1'),
      ],
      domCaptions: [
        t('visionComparePopupDomCaption0'),
        t('visionComparePopupDomCaption1'),
      ],
      visionCaptions: [
        t('visionComparePopupVisionCaption0'),
        t('visionComparePopupVisionCaption1'),
      ],
    },
  }[scenario];

  const isDomWarn = phase === 1 || scenario === 'popup';
  const isVisionOk = phase === 1;

  return (
    <div
      className="vision-compare"
      data-scenario={scenario}
      data-phase={phase}
      aria-label="Selector-based E2E vs Vision-driven Midscene comparison"
    >
      {/* Combined scenario tabs + intent bar */}
      <div className="vision-compare__tabs-bar" role="tablist">
        {scenarioTabs.map((tab) => {
          const active = tab.id === scenario;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              className="vision-compare__tab"
              data-active={active || undefined}
              onClick={() => selectScenario(tab.id)}
            >
              <span className="vision-compare__tab-head">
                <span className="vision-compare__tab-idx">{tab.index}</span>
                <strong>{tab.label}</strong>
              </span>
              <code className="vision-compare__tab-intent">
                &quot;{tab.prompt}&quot;
              </code>
            </button>
          );
        })}
      </div>

      <div className="vision-compare__grid">
        {/* Left column: Selector-based E2E */}
        <div className="vision-compare__col vision-compare__col--dom">
          <div className="vision-compare__head">
            <div className="vision-compare__title">
              <Code2 size={15} strokeWidth={1.7} aria-hidden="true" />
              <strong>{t('visionCompareDomTitle')}</strong>
            </div>
            <span
              className="vc-window__phase vc-window__phase--dom"
              data-warn={isDomWarn || undefined}
            >
              {phase === 0 && scenario !== 'popup' && (
                <Sparkles size={11} strokeWidth={1.8} />
              )}
              {(phase === 1 || scenario === 'popup') && (
                <AlertTriangle size={11} strokeWidth={2} />
              )}
              <span>{scenarioConfig.domPhases[phase]}</span>
            </span>
          </div>

          <div className="vision-compare__stage">
            <div className="vc-window">
              <div className="vc-viewport">
                {scenario === 'visual' && (
                  <div className="vc-scene vc-scene--visual">
                    <div className="vc-toolbar">
                      <div className="vc-search vc-dom-target" data-dim="true">
                        <span className="vc-search-text">headphones</span>
                        <span className="vc-dom-tag" data-dim="true">
                          #1
                        </span>
                      </div>
                      <div className="vc-filter vc-dom-target" data-dim="true">
                        <span>Sale</span>
                        <span className="vc-dom-tag" data-dim="true">
                          #2
                        </span>
                      </div>
                    </div>

                    <div className="vc-content">
                      <div className="vc-item vc-dom-target" data-dim="true">
                        <div className="vc-thumb" />
                        <div className="vc-lines">
                          <span className="vc-line vc-line--lg" />
                          <span className="vc-line vc-line--sm" />
                        </div>
                        <span className="vc-price">$79</span>
                        <span className="vc-dom-tag" data-dim="true">
                          #4
                        </span>
                      </div>

                      <div
                        className="vc-banner vc-dom-target"
                        data-picked="true"
                      >
                        <span className="vc-dom-tag" data-picked="true">
                          .banner img:first-child
                        </span>
                        <span className="vc-banner__eyebrow">
                          {phase === 1 ? 'V2 · SAME <img>' : 'NEW ARRIVAL'}
                        </span>

                        <div className="vc-banner__items">
                          <div className="vc-banner__product">
                            <HeadphonesIcon variant="neutral" />
                          </div>
                          <div className="vc-banner__product">
                            {phase === 1 ? (
                              <span className="vc-soldout-badge">
                                {t('visionCompareSoldOut')}
                              </span>
                            ) : (
                              <HeadphonesIcon variant="red" />
                            )}
                          </div>
                        </div>

                        {phase === 1 && (
                          <span className="vc-dom-fp" aria-hidden="true">
                            <Check size={10} strokeWidth={2.5} />
                            <span>matched · false positive</span>
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                )}

                {scenario === 'scroll' && (
                  <div className="vc-scene vc-scene--scroll">
                    <div className="vc-scroll-box">
                      <div className="vc-scroll-track">
                        <div className="vc-promo-strip vc-dom-target">
                          <span className="vc-dom-tag">#1</span>
                          <span>{t('visionCompareScrollPromo')}</span>
                        </div>
                        <div className="vc-order-card vc-dom-target">
                          <span className="vc-dom-tag">#2</span>
                          <div className="vc-order-row">
                            <span className="vc-line vc-line--lg" />
                            <span className="vc-price">$79.00</span>
                          </div>
                          <div className="vc-order-row">
                            <span className="vc-line vc-line--sm" />
                            <span className="vc-order-muted">Express</span>
                          </div>
                        </div>
                        <div className="vc-pay-btn vc-pay-btn--cut">
                          <span>{t('visionCompareScrollBtn')}</span>
                        </div>
                      </div>
                      <span className="vc-scrollbar" aria-hidden="true">
                        <span className="vc-scrollbar__thumb" />
                      </span>
                      {phase === 1 && (
                        <span
                          className="vc-dom-fp vc-badge--bl"
                          aria-hidden="true"
                        >
                          <AlertTriangle size={11} strokeWidth={2.2} />
                          <span>#pay-btn below fold</span>
                        </span>
                      )}
                    </div>
                  </div>
                )}

                {scenario === 'popup' && (
                  <div className="vc-scene vc-scene--popup">
                    <div className="vc-popup-base">
                      <div className="vc-order-card">
                        <div className="vc-order-row">
                          <span className="vc-line vc-line--lg" />
                          <span className="vc-price">$79.00</span>
                        </div>
                        <div className="vc-order-row">
                          <span className="vc-line vc-line--sm" />
                          <span className="vc-order-muted">1 item</span>
                        </div>
                      </div>
                      <div className="vc-checkout-row">
                        <span className="vc-checkout-btn vc-dom-target">
                          <span className="vc-dom-tag" data-picked="true">
                            #checkout
                          </span>
                          <span>{t('visionComparePopupCheckout')}</span>
                        </span>
                      </div>
                    </div>

                    <div className="vc-modal-backdrop">
                      <div className="vc-modal" data-warn="true">
                        <div className="vc-modal__top">
                          <strong>{t('visionComparePopupModalTitle')}</strong>
                          <span className="vc-modal__close" aria-hidden="true">
                            <X size={12} strokeWidth={2.2} />
                          </span>
                        </div>
                        <span className="vc-modal__sub">intercepted click</span>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>

          <ol className="vision-compare__steps">
            {scenarioConfig.domSteps.map((step, idx) => {
              const stepPhase = idx as Phase;
              return (
                <li key={step}>
                  <button
                    type="button"
                    className="vision-compare__step-btn"
                    data-active={phase === stepPhase || undefined}
                    onClick={() => selectPhase(stepPhase)}
                  >
                    <span className="vision-compare__step-idx">0{idx + 1}</span>
                    <span className="vision-compare__step-text">{step}</span>
                  </button>
                </li>
              );
            })}
          </ol>
        </div>

        {/* Right column: Midscene Vision-driven */}
        <div className="vision-compare__col vision-compare__col--vision">
          <div className="vision-compare__head">
            <div className="vision-compare__title">
              <img
                src="/images/brand/midscene-icon.png"
                alt=""
                className="vision-compare__logo no-zoom"
                aria-hidden="true"
              />
              <strong>{t('visionCompareVisionTitle')}</strong>
            </div>
            <span
              className="vc-window__phase vc-window__phase--vision"
              data-ok={isVisionOk || undefined}
            >
              {phase === 0 && scenario === 'scroll' && (
                <ArrowDown size={11} strokeWidth={2} />
              )}
              {phase === 0 && scenario !== 'scroll' && (
                <MousePointer2 size={11} strokeWidth={1.8} />
              )}
              {phase === 1 && scenario === 'visual' && (
                <ShieldCheck size={11} strokeWidth={2} />
              )}
              {phase === 1 && scenario !== 'visual' && (
                <Check size={11} strokeWidth={2.2} />
              )}
              <span>{scenarioConfig.visionPhases[phase]}</span>
            </span>
          </div>

          <div className="vision-compare__stage">
            <div className="vc-window">
              <div className="vc-viewport vc-viewport--vision">
                {scenario === 'visual' && (
                  <div className="vc-scene vc-scene--visual">
                    <div className="vc-toolbar">
                      <div className="vc-search">
                        <span className="vc-search-text">headphones</span>
                      </div>
                      <div className="vc-filter">
                        <span>Sale</span>
                      </div>
                    </div>

                    <div className="vc-content">
                      <div className="vc-item">
                        <div className="vc-thumb" />
                        <div className="vc-lines">
                          <span className="vc-line vc-line--lg" />
                          <span className="vc-line vc-line--sm" />
                        </div>
                        <span className="vc-price">$79</span>
                      </div>

                      <div
                        className="vc-banner"
                        data-caught={phase === 1 || undefined}
                      >
                        <span className="vc-banner__eyebrow">
                          {phase === 1 ? 'V2 · SAME <img>' : 'NEW ARRIVAL'}
                        </span>

                        <div className="vc-banner__items">
                          <div className="vc-banner__product">
                            <HeadphonesIcon variant="neutral" />
                          </div>
                          <div className="vc-banner__product vc-banner__product--red">
                            {phase === 1 ? (
                              <span className="vc-soldout-badge">
                                {t('visionCompareSoldOut')}
                              </span>
                            ) : (
                              <HeadphonesIcon variant="red" />
                            )}
                            <PointTarget
                              active={phase === 0}
                              coord="328, 118"
                            />
                          </div>
                        </div>

                        {phase === 1 && (
                          <span className="vc-vision-caught" aria-hidden="true">
                            <ShieldCheck size={10} strokeWidth={2.2} />
                            <span>mismatch caught</span>
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                )}

                {scenario === 'scroll' && (
                  <div className="vc-scene vc-scene--scroll">
                    <div className="vc-scroll-box">
                      <div
                        className="vc-scroll-track"
                        data-scrolled={phase === 1 || undefined}
                      >
                        <div className="vc-promo-strip">
                          <span>{t('visionCompareScrollPromo')}</span>
                        </div>
                        <div className="vc-order-card">
                          <div className="vc-order-row">
                            <span className="vc-line vc-line--lg" />
                            <span className="vc-price">$79.00</span>
                          </div>
                          <div className="vc-order-row">
                            <span className="vc-line vc-line--sm" />
                            <span className="vc-order-muted">Express</span>
                          </div>
                        </div>
                        <div
                          className="vc-pay-btn"
                          data-confirmed={phase === 1 || undefined}
                        >
                          <span>{t('visionCompareScrollBtn')}</span>
                          <PointTarget active={phase === 1} coord="246, 128" />
                        </div>
                      </div>
                      <span className="vc-scrollbar" aria-hidden="true">
                        <span
                          className="vc-scrollbar__thumb"
                          data-scrolled={phase === 1 || undefined}
                        />
                      </span>
                      {phase === 0 && (
                        <span className="vc-scroll-pill" aria-hidden="true">
                          <ArrowDown size={10} strokeWidth={2.4} />
                          <span>scroll down</span>
                        </span>
                      )}
                      {phase === 1 && (
                        <span
                          className="vc-vision-caught vc-badge--tl"
                          aria-hidden="true"
                        >
                          <Check size={11} strokeWidth={2.5} />
                          <span>aiAssert · passed</span>
                        </span>
                      )}
                    </div>
                  </div>
                )}

                {scenario === 'popup' && (
                  <div className="vc-scene vc-scene--popup">
                    <div className="vc-popup-base">
                      <div className="vc-order-card">
                        <div className="vc-order-row">
                          <span className="vc-line vc-line--lg" />
                          <span className="vc-price">$79.00</span>
                        </div>
                        <div className="vc-order-row">
                          <span className="vc-line vc-line--sm" />
                          <span className="vc-order-muted">1 item</span>
                        </div>
                      </div>
                      <div className="vc-checkout-row">
                        {phase === 1 && (
                          <span
                            className="vc-vision-inline-ok"
                            aria-hidden="true"
                          >
                            <Check size={11} strokeWidth={2.5} />
                            <span>aiAssert · passed</span>
                          </span>
                        )}
                        <span
                          className="vc-checkout-btn"
                          data-confirmed={phase === 1 || undefined}
                        >
                          <span>{t('visionComparePopupCheckout')}</span>
                          <PointTarget active={phase === 1} coord="284, 118" />
                        </span>
                      </div>
                    </div>

                    <div
                      className="vc-modal-backdrop"
                      data-dismissed={phase === 1 || undefined}
                    >
                      <div className="vc-modal">
                        <div className="vc-modal__top">
                          <strong>{t('visionComparePopupModalTitle')}</strong>
                          <span
                            className="vc-modal__close vc-modal__close--target"
                            aria-hidden="true"
                          >
                            <X size={12} strokeWidth={2.2} />
                            <PointTarget active={phase === 0} coord="318, 38" />
                          </span>
                        </div>
                        <span className="vc-modal__sub">Apply at checkout</span>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>

          <ol className="vision-compare__steps">
            {scenarioConfig.visionSteps.map((step, idx) => {
              const stepPhase = idx as Phase;
              return (
                <li key={step}>
                  <button
                    type="button"
                    className="vision-compare__step-btn"
                    data-active={phase === stepPhase || undefined}
                    onClick={() => selectPhase(stepPhase)}
                  >
                    <span className="vision-compare__step-idx">0{idx + 1}</span>
                    <span className="vision-compare__step-text">{step}</span>
                  </button>
                </li>
              );
            })}
          </ol>
        </div>
      </div>

      <div className="vision-compare__footer">
        <span className="vision-compare__hint">{t('visionCompareHint')}</span>
        <Link className="vision-compare__link" href={tUrl('/showcases')}>
          <span>{t('visionShowcaseLink')}</span>
          <ArrowRight size={14} strokeWidth={1.6} aria-hidden="true" />
        </Link>
      </div>
    </div>
  );
}
