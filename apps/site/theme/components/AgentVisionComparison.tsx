import { Link } from '@rspress/core/theme-original';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  Code2,
  Hash,
  MousePointer2,
  ScanEye,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { useI18n, useI18nUrl } from '../i18n';
import './AgentVisionComparison.css';

type Phase = 0 | 1 | 2 | 3;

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

export function AgentVisionComparison() {
  const t = useI18n();
  const tUrl = useI18nUrl();
  const [phase, setPhase] = useState<Phase>(0);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (paused) return;
    const timer = window.setInterval(() => {
      setPhase((prev) => ((prev + 1) % 4) as Phase);
    }, 3200);
    return () => window.clearInterval(timer);
  }, [paused]);

  const selectPhase = (next: Phase) => {
    setPhase(next);
    setPaused(true);
  };

  const domPhaseLabels = [
    `01 · ${t('visionCompareDomPhase0')}`,
    `02 · ${t('visionCompareDomPhase1')}`,
    `03 · ${t('visionCompareDomPhase2')}`,
    `04 · ${t('visionCompareDomPhase3')}`,
  ] as const;

  const visionPhaseLabels = [
    `01 · ${t('visionCompareVisionPhase0')}`,
    `02 · ${t('visionCompareVisionPhase1')}`,
    `03 · ${t('visionCompareVisionPhase2')}`,
    `04 · ${t('visionCompareVisionPhase3')}`,
  ] as const;

  const domSteps = [
    t('visionCompareDomStep0'),
    t('visionCompareDomStep1'),
    t('visionCompareDomStep2'),
    t('visionCompareDomStep3'),
  ] as const;

  const visionSteps = [
    t('visionCompareVisionStep0'),
    t('visionCompareVisionStep1'),
    t('visionCompareVisionStep2'),
    t('visionCompareVisionStep3'),
  ] as const;

  const domCaptions = [
    t('visionCompareDomCaption0'),
    t('visionCompareDomCaption1'),
    t('visionCompareDomCaption2'),
    t('visionCompareDomCaption3'),
  ] as const;

  const visionCaptions = [
    t('visionCompareVisionCaption0'),
    t('visionCompareVisionCaption1'),
    t('visionCompareVisionCaption2'),
    t('visionCompareVisionCaption3'),
  ] as const;

  const isNextRelease = phase === 3;

  return (
    <div
      className="vision-compare"
      data-phase={phase}
      aria-label="DOM-based AI vs Vision-driven Midscene comparison"
    >
      {/* Shared natural-language intent bar */}
      <div className="vision-compare__prompt-bar">
        <span className="vision-compare__prompt-label">
          {t('visionComparePromptLabel')}
        </span>
        <code className="vision-compare__prompt-code">
          &quot;{t('visionComparePromptText')}&quot;
        </code>
        {isNextRelease && (
          <span className="vision-compare__changed-pill">
            {t('visionCompareUiChangedTag')}
          </span>
        )}
      </div>

      <div className="vision-compare__grid">
        {/* Left column: DOM-based AI */}
        <div className="vision-compare__col vision-compare__col--dom">
          <div className="vision-compare__head">
            <div className="vision-compare__title">
              <Code2 size={15} strokeWidth={1.7} aria-hidden="true" />
              <strong>{t('visionCompareDomTitle')}</strong>
            </div>
            <span className="vision-compare__badge vision-compare__badge--dom">
              {t('visionCompareDomBadge')}
            </span>
          </div>

          <div className="vision-compare__stage">
            <div className="vc-window">
              <div className="vc-window__bar">
                <span className="vc-window__dots" aria-hidden="true">
                  <span />
                  <span />
                  <span />
                </span>
                <span className="vc-window__url">your-shop.example</span>
                <span
                  className="vc-window__phase vc-window__phase--dom"
                  data-phase={phase}
                >
                  {phase === 0 && <Hash size={11} strokeWidth={2} />}
                  {phase === 1 && <Sparkles size={11} strokeWidth={1.8} />}
                  {phase === 2 && <Check size={11} strokeWidth={2.2} />}
                  {phase === 3 && <AlertTriangle size={11} strokeWidth={2} />}
                  <span>{domPhaseLabels[phase]}</span>
                </span>
              </div>

              <div className="vc-viewport">
                <div className="vc-toolbar">
                  <div
                    className="vc-search vc-dom-target"
                    data-dim={phase >= 1}
                  >
                    <span className="vc-search-text">headphones</span>
                    <span className="vc-dom-tag" data-dim={phase >= 1}>
                      #1
                    </span>
                  </div>
                  <div
                    className="vc-filter vc-dom-target"
                    data-dim={phase >= 1}
                  >
                    <span>Sale</span>
                    <span className="vc-dom-tag" data-dim={phase >= 1}>
                      #2
                    </span>
                  </div>
                </div>

                <div className="vc-content">
                  <div className="vc-item vc-dom-target" data-dim={phase >= 1}>
                    <div className="vc-thumb" />
                    <div className="vc-lines">
                      <span className="vc-line vc-line--lg" />
                      <span className="vc-line vc-line--sm" />
                    </div>
                    <span className="vc-price">$79</span>
                    <span className="vc-dom-tag" data-dim={phase >= 1}>
                      #4
                    </span>
                  </div>

                  {/* Same <img> banner across all 4 phases; in phase 3 its artwork swaps to green "SOLD OUT" */}
                  <div
                    className="vc-banner vc-dom-target"
                    data-picked={phase >= 1}
                  >
                    <span className="vc-dom-tag" data-picked={phase >= 1}>
                      {phase === 0 ? '#3 <img>' : '.banner img:first-child'}
                    </span>
                    <span className="vc-banner__eyebrow">
                      {isNextRelease ? 'V2 · SAME <img>' : 'NEW ARRIVAL'}
                    </span>

                    <div className="vc-banner__items">
                      <div className="vc-banner__product">
                        <HeadphonesIcon variant="neutral" />
                      </div>
                      <div className="vc-banner__product">
                        {isNextRelease ? (
                          <span className="vc-soldout-badge">
                            {t('visionCompareSoldOut')}
                          </span>
                        ) : (
                          <HeadphonesIcon variant="red" />
                        )}
                      </div>
                    </div>

                    {phase === 2 && (
                      <span className="vc-dom-verified" aria-hidden="true">
                        <Check size={10} strokeWidth={2.5} />
                        <span>&lt;img&gt; visible</span>
                      </span>
                    )}

                    {phase === 3 && (
                      <span className="vc-dom-fp" aria-hidden="true">
                        <Check size={10} strokeWidth={2.5} />
                        <span>matched · false positive</span>
                      </span>
                    )}
                  </div>
                </div>

                <div className="vc-caption vc-caption--dom" data-phase={phase}>
                  <code>{domCaptions[phase]}</code>
                </div>
              </div>
            </div>
          </div>

          <ol className="vision-compare__steps">
            {domSteps.map((step, idx) => {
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
              <ScanEye size={15} strokeWidth={1.7} aria-hidden="true" />
              <strong>{t('visionCompareVisionTitle')}</strong>
            </div>
            <span className="vision-compare__badge vision-compare__badge--vision">
              {t('visionCompareVisionBadge')}
            </span>
          </div>

          <div className="vision-compare__stage">
            <div className="vc-window">
              <div className="vc-window__bar">
                <span className="vc-window__dots" aria-hidden="true">
                  <span />
                  <span />
                  <span />
                </span>
                <span className="vc-window__url">your-shop.example</span>
                <span
                  className="vc-window__phase vc-window__phase--vision"
                  data-phase={phase}
                >
                  {phase === 0 && <ScanEye size={11} strokeWidth={1.8} />}
                  {phase === 1 && <MousePointer2 size={11} strokeWidth={1.8} />}
                  {phase === 2 && <Check size={11} strokeWidth={2.2} />}
                  {phase === 3 && <ShieldCheck size={11} strokeWidth={2} />}
                  <span>{visionPhaseLabels[phase]}</span>
                </span>
              </div>

              <div
                className="vc-viewport vc-viewport--vision"
                data-phase={phase}
              >
                {/* Phase 0: Vision scan overlay floating above all elements */}
                <div className="vc-scan" aria-hidden="true">
                  <span className="vc-corner vc-corner--tl" />
                  <span className="vc-corner vc-corner--tr" />
                  <span className="vc-corner vc-corner--bl" />
                  <span className="vc-corner vc-corner--br" />
                  <span className="vc-scanline" />
                </div>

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
                    data-verified={phase === 2 || undefined}
                    data-caught={phase === 3 || undefined}
                  >
                    <span className="vc-banner__eyebrow">
                      {isNextRelease ? 'V2 · SAME <img>' : 'NEW ARRIVAL'}
                    </span>

                    <div className="vc-banner__items">
                      <div className="vc-banner__product">
                        <HeadphonesIcon variant="neutral" />
                      </div>
                      <div
                        className="vc-banner__product vc-banner__product--red"
                        data-selected={phase === 2 || undefined}
                      >
                        {isNextRelease ? (
                          <span className="vc-soldout-badge">
                            {t('visionCompareSoldOut')}
                          </span>
                        ) : (
                          <HeadphonesIcon variant="red" />
                        )}

                        {/* Point-based locate target (dot + ripple + exact coordinate, no box) */}
                        <span
                          className="vc-point"
                          data-active={phase === 1 || undefined}
                          aria-hidden="true"
                        >
                          <span className="vc-point__ripple" />
                          <span className="vc-point__dot" />
                          <span className="vc-point__coord">328, 118</span>
                        </span>

                        <span
                          className="vc-point-cursor"
                          data-active={phase === 1 || undefined}
                          aria-hidden="true"
                        >
                          <MousePointer2 size={15} strokeWidth={1.9} />
                        </span>
                      </div>
                    </div>

                    {phase === 2 && (
                      <span className="vc-vision-caught" aria-hidden="true">
                        <Check size={10} strokeWidth={2.5} />
                        <span>aiAssert · passed</span>
                      </span>
                    )}

                    {phase === 3 && (
                      <span className="vc-vision-caught" aria-hidden="true">
                        <ShieldCheck size={10} strokeWidth={2.2} />
                        <span>mismatch caught</span>
                      </span>
                    )}
                  </div>
                </div>

                <div
                  className="vc-caption vc-caption--vision"
                  data-phase={phase}
                >
                  <code>{visionCaptions[phase]}</code>
                </div>
              </div>
            </div>
          </div>

          <ol className="vision-compare__steps">
            {visionSteps.map((step, idx) => {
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
