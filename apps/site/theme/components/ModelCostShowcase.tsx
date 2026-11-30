import { useLang } from '@rspress/core/runtime';
import { Link } from '@rspress/core/theme-original';
import {
  ArrowRight,
  Check,
  ChevronDown,
  Monitor,
  Search,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useI18n, useI18nUrl } from '../i18n';
import {
  AUTO_PLAY_SEQUENCE,
  RESOLUTION_PRESETS,
  SHOWCASE_MODELS,
  estimateModelCost,
} from './model-cost-data';
import './ModelCostShowcase.css';

const AUTO_PLAY_INTERVAL_MS = 3200;
const PRIMARY_MODEL_COUNT = 11;

function useAnimatedNumber(target: number, durationMs = 280): number {
  const [display, setDisplay] = useState(target);
  const currentRef = useRef(target);

  useEffect(() => {
    if (
      typeof window === 'undefined' ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      currentRef.current = target;
      setDisplay(target);
      return;
    }

    const start = currentRef.current;
    const diff = target - start;
    if (diff === 0) return;

    let rafId = 0;
    const startTime = performance.now();

    const tick = (now: number) => {
      const elapsed = now - startTime;
      const t = Math.min(1, elapsed / durationMs);
      // Ease-out cubic
      const eased = 1 - (1 - t) ** 3;
      const next = Math.round(start + diff * eased);
      currentRef.current = next;
      setDisplay(next);
      if (t < 1) {
        rafId = requestAnimationFrame(tick);
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [target, durationMs]);

  return display;
}

function formatUsdPerStep(value: number): string {
  if (value < 0.0001) return `$${value.toFixed(6)}`;
  if (value < 0.01) return `$${value.toFixed(5)}`;
  return `$${value.toFixed(4)}`;
}

export function ModelCostShowcase() {
  const t = useI18n();
  const tUrl = useI18nUrl();
  const lang = useLang();
  const isZh = lang === 'zh';

  const containerRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLDivElement>(null);
  const [selectedModelId, setSelectedModelId] = useState(
    AUTO_PLAY_SEQUENCE[0].modelId,
  );
  const [selectedResolutionId, setSelectedResolutionId] = useState(
    AUTO_PLAY_SEQUENCE[0].resolutionId,
  );
  const [isAutoPlay, setIsAutoPlay] = useState(true);
  const [isHovered, setIsHovered] = useState(false);
  const [isInView, setIsInView] = useState(true);
  const [isMoreOpen, setIsMoreOpen] = useState(false);
  const [moreQuery, setMoreQuery] = useState('');
  const [autoStepIndex, setAutoStepIndex] = useState(0);

  const primaryModels = useMemo(
    () => SHOWCASE_MODELS.slice(0, PRIMARY_MODEL_COUNT),
    [],
  );
  const moreModels = useMemo(
    () => SHOWCASE_MODELS.slice(PRIMARY_MODEL_COUNT),
    [],
  );
  const filteredMoreModels = useMemo(() => {
    const q = moreQuery.trim().toLowerCase();
    if (!q) return moreModels;
    return SHOWCASE_MODELS.filter(
      (m) =>
        m.name.toLowerCase().includes(q) ||
        m.provider.toLowerCase().includes(q),
    );
  }, [moreModels, moreQuery]);
  const selectedInMore = useMemo(
    () => moreModels.find((m) => m.id === selectedModelId),
    [moreModels, selectedModelId],
  );

  const selectedModel = useMemo(
    () =>
      SHOWCASE_MODELS.find((m) => m.id === selectedModelId) ??
      SHOWCASE_MODELS[0],
    [selectedModelId],
  );
  const selectedResolution = useMemo(
    () =>
      RESOLUTION_PRESETS.find((r) => r.id === selectedResolutionId) ??
      RESOLUTION_PRESETS[0],
    [selectedResolutionId],
  );

  const estimate = useMemo(
    () => estimateModelCost(selectedModel, selectedResolution),
    [selectedModel, selectedResolution],
  );

  const animatedScreenshots = useAnimatedNumber(estimate.screenshotsPerDollar);
  const animatedTasks = useAnimatedNumber(estimate.tasksPerDollar);

  // Pause auto-play when off-screen or when user prefers reduced motion.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setIsAutoPlay(false);
      return;
    }

    const node = containerRef.current;
    if (!node || typeof IntersectionObserver === 'undefined') return;

    const observer = new IntersectionObserver(
      (entries) => {
        setIsInView(entries[0]?.isIntersecting ?? true);
      },
      { threshold: 0.2 },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  // Close "More" dropdown on outside click or Escape key.
  useEffect(() => {
    if (!isMoreOpen) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (
        moreRef.current &&
        event.target instanceof Node &&
        !moreRef.current.contains(event.target)
      ) {
        setIsMoreOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsMoreOpen(false);
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isMoreOpen]);

  const isRunningAuto = isAutoPlay && !isHovered && isInView && !isMoreOpen;

  useEffect(() => {
    if (!isRunningAuto) return;
    const timer = window.setInterval(() => {
      setAutoStepIndex((prev) => {
        const next = (prev + 1) % AUTO_PLAY_SEQUENCE.length;
        const item = AUTO_PLAY_SEQUENCE[next];
        setSelectedModelId(item.modelId);
        setSelectedResolutionId(item.resolutionId);
        return next;
      });
    }, AUTO_PLAY_INTERVAL_MS);

    return () => window.clearInterval(timer);
  }, [isRunningAuto]);

  if (import.meta.env.SSG_MD) {
    const mobilePreset = RESOLUTION_PRESETS[0];
    const webPreset = RESOLUTION_PRESETS[1];
    return (
      <div>
        <p>
          <strong>{t('modelSupportedName')}</strong> — {t('modelSupportedDesc')}
        </p>
        <ul>
          {SHOWCASE_MODELS.map((model) => {
            const estMobile = estimateModelCost(model, mobilePreset);
            const estWeb = estimateModelCost(model, webPreset);
            return (
              <li key={model.id}>
                <strong>{model.name}</strong> ({model.provider}): ~
                {estMobile.screenshotsPerDollar.toLocaleString()} screenshots /
                $1 at {mobilePreset.width}×{mobilePreset.height}, ~
                {estWeb.screenshotsPerDollar.toLocaleString()} screenshots / $1
                at {webPreset.width}×{webPreset.height}
              </li>
            );
          })}
        </ul>
      </div>
    );
  }

  const handleSelectModel = (modelId: string) => {
    setSelectedModelId(modelId);
    setIsAutoPlay(false);
    setIsMoreOpen(false);
    setMoreQuery('');
  };

  const handleSelectResolution = (resolutionId: string) => {
    setSelectedResolutionId(resolutionId);
    setIsAutoPlay(false);
  };

  const numberLocale = isZh ? 'zh-CN' : 'en-US';

  return (
    <div
      ref={containerRef}
      className="home-model-showcase"
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
    >
      {/* Left panel: Multiple Model — Bring your own models */}
      <div className="home-model-showcase__panel home-model-showcase__models">
        <div className="home-model-showcase__panel-head">
          <div>
            <span className="home-model-showcase__eyebrow">
              <Sparkles size={13} strokeWidth={1.75} aria-hidden="true" />
              <span>{t('modelShowcaseByomEyebrow')}</span>
            </span>
            <h3>{t('modelSupportedName')}</h3>
            <p>{t('modelSupportedDesc')}</p>
          </div>
        </div>

        <fieldset
          className="home-model-showcase__grid"
          aria-label={t('modelShowcaseSelectModel')}
        >
          {primaryModels.map((model) => {
            const active = model.id === selectedModel.id;
            return (
              <button
                key={model.id}
                type="button"
                aria-pressed={active}
                className={`home-model-chip${active ? ' is-active' : ''}`}
                onClick={() => handleSelectModel(model.id)}
              >
                <span className="home-model-chip__name">{model.name}</span>
                <span className="home-model-chip__meta">
                  <span>{model.provider}</span>
                  {model.tag === 'experimental' && (
                    <span className="home-model-chip__badge">
                      {t('modelShowcaseTagExp')}
                    </span>
                  )}
                  {model.tag === 'open-weights' && (
                    <span className="home-model-chip__badge">
                      {t('modelShowcaseTagOpen')}
                    </span>
                  )}
                </span>
              </button>
            );
          })}

          <div ref={moreRef} className="home-model-more">
            <button
              type="button"
              aria-expanded={isMoreOpen}
              className={`home-model-chip home-model-more__trigger${
                selectedInMore ? ' is-active' : ''
              }`}
              onClick={() => setIsMoreOpen((prev) => !prev)}
            >
              <span className="home-model-more__head">
                <span className="home-model-chip__name">
                  {selectedInMore
                    ? selectedInMore.name
                    : t('modelShowcaseMore')}
                </span>
                <ChevronDown
                  size={14}
                  strokeWidth={2}
                  className={`home-model-more__chevron${
                    isMoreOpen ? ' is-open' : ''
                  }`}
                  aria-hidden="true"
                />
              </span>
              <span className="home-model-chip__meta">
                <span>
                  {selectedInMore
                    ? selectedInMore.provider
                    : `+${moreModels.length} ${t('modelShowcaseMoreModels')}`}
                </span>
              </span>
            </button>

            {isMoreOpen && (
              <div
                className="home-model-more__menu"
                aria-label={t('modelShowcaseMore')}
              >
                <div className="home-model-more__search">
                  <Search size={13} strokeWidth={1.75} aria-hidden="true" />
                  <input
                    type="search"
                    value={moreQuery}
                    onChange={(e) => setMoreQuery(e.target.value)}
                    placeholder={t('modelShowcaseSearchPlaceholder')}
                    aria-label={t('modelShowcaseSearchPlaceholder')}
                  />
                </div>
                <div className="home-model-more__list">
                  {filteredMoreModels.length === 0 ? (
                    <div className="home-model-more__empty">
                      {t('modelShowcaseSearchEmpty')}
                    </div>
                  ) : (
                    filteredMoreModels.map((model) => {
                      const active = model.id === selectedModel.id;
                      return (
                        <button
                          key={model.id}
                          type="button"
                          aria-pressed={active}
                          className={`home-model-more__item${
                            active ? ' is-active' : ''
                          }`}
                          onClick={() => handleSelectModel(model.id)}
                        >
                          <span className="home-model-more__item-main">
                            <strong>{model.name}</strong>
                            <span>{model.provider}</span>
                          </span>
                          <span className="home-model-more__item-right">
                            {model.tag === 'experimental' && (
                              <span className="home-model-chip__badge">
                                {t('modelShowcaseTagExp')}
                              </span>
                            )}
                            {model.tag === 'open-weights' && (
                              <span className="home-model-chip__badge">
                                {t('modelShowcaseTagOpen')}
                              </span>
                            )}
                            {active && (
                              <Check
                                size={14}
                                strokeWidth={2.2}
                                aria-hidden="true"
                              />
                            )}
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            )}
          </div>
        </fieldset>

        <div className="home-model-showcase__panel-foot">
          <span className="home-model-showcase__protocol-note">
            {t('modelShowcaseByomNote')}
          </span>
          <div className="home-model-showcase__links">
            <Link
              href={tUrl(`/model-api-setup${selectedModel.docAnchor}`)}
              className="home-model-showcase__link"
            >
              <span>
                {selectedModel.provider} {t('modelShowcaseConfigLink')}
              </span>
              <ArrowRight size={13} strokeWidth={1.75} aria-hidden="true" />
            </Link>
            <Link
              href={tUrl('/model-selection')}
              className="home-model-showcase__link"
            >
              <span>{t('modelSupportedLink')}</span>
              <ArrowRight size={13} strokeWidth={1.75} aria-hidden="true" />
            </Link>
          </div>
        </div>
      </div>

      {/* Right panel: Interactive $1 Cost Calculator */}
      <div className="home-model-showcase__panel home-model-showcase__calc">
        <div className="home-model-showcase__calc-top">
          <span className="home-model-showcase__eyebrow">
            <SlidersHorizontal
              size={13}
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <span>{t('modelShowcaseCalcEyebrow')}</span>
          </span>
        </div>

        <div className="home-model-showcase__control-group">
          <span className="home-model-showcase__control-label">
            {t('modelShowcaseResolutionLabel')}
          </span>
          <fieldset
            className="home-model-showcase__resolutions"
            aria-label={t('modelShowcaseResolutionLabel')}
          >
            {RESOLUTION_PRESETS.map((preset) => {
              const active = preset.id === selectedResolution.id;
              const Icon =
                preset.orientation === 'portrait' ? Smartphone : Monitor;
              return (
                <button
                  key={preset.id}
                  type="button"
                  aria-pressed={active}
                  className={`home-resolution-btn${active ? ' is-active' : ''}`}
                  onClick={() => handleSelectResolution(preset.id)}
                >
                  <span className="home-resolution-btn__head">
                    <Icon size={13} strokeWidth={1.75} aria-hidden="true" />
                    <strong>{preset.label}</strong>
                  </span>
                  <span>
                    {preset.width} × {preset.height}
                  </span>
                </button>
              );
            })}
          </fieldset>
        </div>

        <div className="home-model-showcase__result" aria-live="polite">
          <div className="home-model-showcase__result-context">
            <span className="home-model-showcase__pill">
              {selectedModel.name}
            </span>
            <span className="home-model-showcase__pill">
              {selectedResolution.width} × {selectedResolution.height}
            </span>
          </div>

          <div className="home-model-showcase__hero-metric">
            <strong>~{animatedScreenshots.toLocaleString(numberLocale)}</strong>
            <span>{t('modelShowcasePerDollarUnit')}</span>
          </div>

          <div className="home-model-showcase__breakdown">
            <div className="home-model-showcase__stat">
              <span>{t('modelShowcaseTasksLabel')}</span>
              <strong>
                ≈ {animatedTasks.toLocaleString(numberLocale)}{' '}
                {t('modelShowcaseTasksUnit')}
              </strong>
            </div>
            <div className="home-model-showcase__stat">
              <span>{t('modelShowcaseStepCostLabel')}</span>
              <strong>{formatUsdPerStep(estimate.costPerScreenshotUsd)}</strong>
            </div>
            <div className="home-model-showcase__stat">
              <span>{t('modelShowcaseTokensLabel')}</span>
              <strong>
                ~{estimate.totalInputTokens.toLocaleString(numberLocale)} in /{' '}
                {estimate.outputTokens} out
              </strong>
            </div>
          </div>

          {isRunningAuto && (
            <div
              key={`${autoStepIndex}-${selectedModelId}-${selectedResolutionId}`}
              className="home-model-showcase__progress"
              aria-hidden="true"
            />
          )}
        </div>

        <div className="home-model-showcase__panel-foot">
          <span className="home-model-showcase__disclaimer">
            {t('modelShowcaseDisclaimer')}
          </span>
          <Link
            href={tUrl('/app-control-bench-report')}
            className="home-model-showcase__link"
          >
            <span>{t('modelCostReport')}</span>
            <ArrowRight size={13} strokeWidth={1.75} aria-hidden="true" />
          </Link>
        </div>
      </div>
    </div>
  );
}
