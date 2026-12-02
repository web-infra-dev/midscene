import { Link } from '@rspress/core/theme-original';
import {
  AlertTriangle,
  ArrowRight,
  Ban,
  Check,
  Code2,
  MousePointer2,
  Play,
  ShieldCheck,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { useI18n, useI18nUrl } from '../i18n';
import './AgentVisionComparison.css';

type Scenario = 'visual' | 'popup' | 'canvas';

function PointTarget({
  active,
  coord,
  tone = 'vision',
  offset = false,
}: {
  active: boolean;
  coord?: string;
  tone?: 'vision' | 'dom-warn';
  offset?: boolean;
}) {
  return (
    <>
      <span
        className={`vc-point vc-point--${tone}${offset ? ' vc-point--offset' : ''}`}
        data-active={active || undefined}
        aria-hidden="true"
      >
        <span className="vc-point__ripple" />
        <span className="vc-point__dot" />
        {coord && <span className="vc-point__coord">{coord}</span>}
      </span>
      <span
        className={`vc-point-cursor vc-point-cursor--${tone}${offset ? ' vc-point-cursor--offset' : ''}`}
        data-active={active || undefined}
        aria-hidden="true"
      >
        <MousePointer2 size={14} strokeWidth={2} />
      </span>
    </>
  );
}

function PixelShipIcon() {
  return (
    <svg
      className="vc-canvas-ship"
      viewBox="0 0 28 20"
      fill="none"
      aria-hidden="true"
    >
      <rect x="12" y="2" width="4" height="4" rx="1" fill="currentColor" />
      <rect x="8" y="6" width="12" height="4" rx="1" fill="currentColor" />
      <rect x="4" y="10" width="20" height="4" rx="1" fill="currentColor" />
      <rect
        x="8"
        y="14"
        width="4"
        height="4"
        rx="1"
        fill="currentColor"
        opacity="0.55"
      />
      <rect
        x="16"
        y="14"
        width="4"
        height="4"
        rx="1"
        fill="currentColor"
        opacity="0.55"
      />
    </svg>
  );
}

export function AgentVisionComparison() {
  const t = useI18n();
  const tUrl = useI18nUrl();
  const [scenario, setScenario] = useState<Scenario>('visual');
  const [settled, setSettled] = useState(true);

  useEffect(() => {
    if (scenario !== 'popup') {
      setSettled(true);
      return;
    }
    const reduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduced) {
      setSettled(true);
      return;
    }
    setSettled(false);
    const timer = window.setTimeout(() => {
      setSettled(true);
    }, 650);
    return () => window.clearTimeout(timer);
  }, [scenario]);

  const scenarioTabs: Array<{
    id: Scenario;
    index: string;
    label: string;
  }> = [
    {
      id: 'visual',
      index: '01',
      label: t('visionCompareTabVisual'),
    },
    {
      id: 'popup',
      index: '02',
      label: t('visionCompareTabPopup'),
    },
    {
      id: 'canvas',
      index: '03',
      label: t('visionCompareTabCanvas'),
    },
  ];

  const scenarioConfig = {
    visual: {
      domBadge: t('visionCompareDomPhase1'),
      visionBadge: t('visionCompareVisionPhase1'),
      domSummary: t('visionCompareVisualDomSummary'),
      visionSummary: t('visionCompareVisualVisionSummary'),
    },
    popup: {
      domBadge: t('visionComparePopupDomPhase1'),
      visionBadge: t('visionComparePopupVisionPhase1'),
      domSummary: t('visionComparePopupDomSummary'),
      visionSummary: t('visionComparePopupVisionSummary'),
    },
    canvas: {
      domBadge: t('visionCompareCanvasDomPhase1'),
      visionBadge: t('visionCompareCanvasVisionPhase1'),
      domSummary: t('visionCompareCanvasDomSummary'),
      visionSummary: t('visionCompareCanvasVisionSummary'),
    },
  }[scenario];

  return (
    <div
      className="vision-compare"
      data-scenario={scenario}
      aria-label="Vision-driven Midscene vs Selector-based E2E comparison"
    >
      {/* Top bar: scenario pills + showcase link */}
      <div className="vision-compare__topbar">
        <div className="vision-compare__tabs" role="tablist">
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
                onClick={() => setScenario(tab.id)}
              >
                <span className="vision-compare__tab-idx">{tab.index}</span>
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
        <Link className="vision-compare__link" href={tUrl('/showcases')}>
          <span>{t('visionShowcaseLink')}</span>
          <ArrowRight size={14} strokeWidth={1.6} aria-hidden="true" />
        </Link>
      </div>

      <div className="vision-compare__grid">
        {/* Left column: Midscene Vision-driven */}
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
              data-ok="true"
            >
              {scenario === 'visual' ? (
                <ShieldCheck size={11} strokeWidth={2} />
              ) : (
                <Check size={11} strokeWidth={2.2} />
              )}
              <span>{scenarioConfig.visionBadge}</span>
            </span>
          </div>

          <p className="vision-compare__explain">
            {scenarioConfig.visionSummary}
          </p>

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

                      <div className="vc-banner">
                        <span className="vc-banner__eyebrow">
                          SAME &lt;img&gt; NODE
                        </span>

                        <div
                          className="vc-banner__hero vc-vision-box"
                          data-caught="true"
                        >
                          <span className="vc-vision-tag">
                            <ShieldCheck size={10} strokeWidth={2.2} />
                            <span>aiAssert</span>
                          </span>

                          <div className="vc-hero-stack">
                            <span className="vc-soldout-badge">
                              <Ban size={11} strokeWidth={2.2} />
                              <span>{t('visionCompareSoldOut')}</span>
                            </span>
                            <span className="vc-caught-note">
                              {t('visionCompareCaughtLabel')}
                            </span>
                          </div>
                        </div>
                      </div>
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
                        <span
                          className="vc-checkout-btn"
                          data-confirmed={settled || undefined}
                        >
                          <span>{t('visionComparePopupCheckout')}</span>
                          <PointTarget
                            active={settled}
                            offset={true}
                            coord="284, 118"
                          />
                        </span>
                      </div>
                    </div>

                    <div
                      className="vc-modal-backdrop"
                      data-dismissed={settled || undefined}
                    >
                      <div className="vc-modal">
                        <div className="vc-modal__top">
                          <strong>{t('visionComparePopupModalTitle')}</strong>
                          <span
                            className="vc-modal__close vc-modal__close--target"
                            aria-hidden="true"
                          >
                            <X size={12} strokeWidth={2.2} />
                            <PointTarget active={!settled} coord="318, 38" />
                          </span>
                        </div>
                        <span className="vc-modal__sub">Apply at checkout</span>
                      </div>
                    </div>
                  </div>
                )}

                {scenario === 'canvas' && (
                  <div className="vc-scene vc-scene--canvas">
                    <div className="vc-canvas-board">
                      <div className="vc-canvas-hud">
                        <span className="vc-canvas-tag">&lt;canvas&gt;</span>
                        <span className="vc-canvas-score">
                          SCORE 00 · LVL 1
                        </span>
                      </div>
                      <div className="vc-canvas-body">
                        <PixelShipIcon />
                        <span className="vc-canvas-btn" data-confirmed="true">
                          <Play size={10} fill="currentColor" strokeWidth={2} />
                          <span>{t('visionCompareCanvasStartBtn')}</span>
                          <PointTarget
                            active={true}
                            offset={true}
                            coord="212, 98"
                          />
                        </span>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Right column: Selector-based E2E */}
        <div className="vision-compare__col vision-compare__col--dom">
          <div className="vision-compare__head">
            <div className="vision-compare__title">
              <Code2 size={15} strokeWidth={1.7} aria-hidden="true" />
              <strong>{t('visionCompareDomTitle')}</strong>
            </div>
            <span
              className="vc-window__phase vc-window__phase--dom"
              data-warn="true"
            >
              <AlertTriangle size={11} strokeWidth={2} />
              <span>{scenarioConfig.domBadge}</span>
            </span>
          </div>

          <p className="vision-compare__explain">{scenarioConfig.domSummary}</p>

          <div className="vision-compare__stage">
            <div className="vc-window">
              <div className="vc-viewport">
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

                      <div className="vc-banner">
                        <span className="vc-banner__eyebrow">
                          SAME &lt;img&gt; NODE
                        </span>

                        <div
                          className="vc-banner__hero vc-dom-box"
                          data-warn="true"
                        >
                          <span className="vc-dom-tag" data-picked="true">
                            .banner &gt; img
                          </span>
                          <span className="vc-dom-pass-pill">
                            <Check size={9} strokeWidth={2.6} />
                            <span>PASS</span>
                          </span>

                          <div className="vc-hero-stack">
                            <span className="vc-soldout-badge">
                              <Ban size={11} strokeWidth={2.2} />
                              <span>{t('visionCompareSoldOut')}</span>
                            </span>
                            <span className="vc-fp-note">
                              {t('visionCompareFalsePositiveLabel')}
                            </span>
                          </div>

                          <PointTarget
                            active={true}
                            offset={true}
                            tone="dom-warn"
                          />
                        </div>
                      </div>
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
                        <span className="vc-checkout-btn">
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
                        <span className="vc-modal__sub">
                          timeout · click blocked
                        </span>
                      </div>
                    </div>
                  </div>
                )}

                {scenario === 'canvas' && (
                  <div className="vc-scene vc-scene--canvas">
                    <div className="vc-canvas-board" data-warn="true">
                      <span className="vc-dom-tag" data-picked="true">
                        &lt;canvas id=&quot;game&quot;&gt;
                      </span>
                      <div className="vc-canvas-hud vc-canvas-hud--muted">
                        <span className="vc-canvas-score">
                          SCORE 00 · LVL 1
                        </span>
                      </div>
                      <div className="vc-canvas-body vc-canvas-body--muted">
                        <PixelShipIcon />
                        <span className="vc-canvas-btn vc-canvas-btn--muted">
                          <Play size={10} fill="currentColor" strokeWidth={2} />
                          <span>{t('visionCompareCanvasStartBtn')}</span>
                        </span>
                      </div>
                      <span className="vc-canvas-nodom">
                        <AlertTriangle size={10} strokeWidth={2.2} />
                        <span>{t('visionCompareCanvasNoDom')}</span>
                      </span>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
